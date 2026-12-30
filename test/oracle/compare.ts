import type { Browser, CDPSession, Page } from 'playwright'

import type { Case } from './generate.ts'
import type { Program, Rendered } from './program.ts'

import { expected, PLACES, type State, type Vars } from './model.ts'

export type Difference = { index: number; state: State; lines: string[] }
export type Result = {
	differences: Difference[]
	leaks: string[]
	comparisons: number
}

const kebab = (key: string): string =>
	key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)

// Both pages share this and nothing else: the reference never sees the compiled sheet.
const BASE =
	'<!doctype html><style>div{position:absolute}i{position:absolute}</style>'

function page(
	program: Program | undefined,
	count: number,
	rendered: readonly Rendered[],
	themed: boolean,
): string {
	const cases = Array.from({ length: count }, (_, i) => {
		const own = rendered[i]
		const style = Object.entries(own?.style ?? {})
			.map(([k, v]) => `${k}:${v}`)
			.join(';')
		const parent = [program?.marker, themed ? program?.theme : '']
			.filter(Boolean)
			.join(' ')
		const near = `class="${program?.near ?? ''}"`
		return `<section id=parent${i} class="${parent}"><i id=before${i} ${near}></i><div id=self${i} class="${own?.class ?? ''}" style="${style.replaceAll('"', '&quot;')}">x<em id=child${i} ${near}></em></div><b id=after${i} ${near}></b></section>`
	})
	return `${BASE}${program ? `<style>${program.css}</style>` : ''}<style id=reference></style><span id=plain>x</span>${cases.join('')}`
}

/** Every computed longhand of each case and its pseudo-elements, and of what no style targets. */
function snapshot(count: number): {
	names: string[]
	boxes: string[]
	around: string[]
} {
	// A state change starts the transitions a case declares; what is compared is where they end.
	// Where one ends, what inherits from it can start another.
	for (
		let running = document.getAnimations();
		running.length > 0;
		running = document.getAnimations()
	)
		for (const animation of running) animation.finish()
	// The variables themselves are how, not what: the reference has none.
	const names = [...getComputedStyle(document.body)].filter(
		(name) => !name.startsWith('--'),
	)
	const read = (element: Element, pseudo?: string): string => {
		const style = getComputedStyle(element, pseudo)
		let text = ''
		for (const name of names) text += `${style.getPropertyValue(name)}\u0001`
		return text
	}
	const at = (id: string): Element => {
		const found = document.querySelector(`#${id}`)
		if (!found) throw new Error(`#${id} is missing`)
		return found
	}
	const boxes: string[] = []
	for (let i = 0; i < count; i++) {
		const element = at(`self${i}`)
		boxes.push(
			read(element),
			read(element, '::before'),
			read(element, '::after'),
		)
	}
	// Sizes of the page follow its content; everything else must not move.
	const size = /height|width|size|origin|inset|top|bottom|left|right/
	const around = [
		document.documentElement,
		document.body,
		at('plain'),
		at('parent0'),
		at('before0'),
	].map((element) => {
		const style = getComputedStyle(element)
		return names
			.filter((name) => !size.test(name))
			.map((name) => `${name}: ${style.getPropertyValue(name)}`)
			.join('\u0001')
	})
	return { names, boxes, around }
}

type Driver = { session: CDPSession; ids: number[] }

/** Only Chrome can be told what is hovered or focused; elsewhere a state is its attributes. */
const canForce = (browser: Browser): boolean =>
	browser.browserType().name() === 'chromium'

async function drive(page: Page): Promise<Driver> {
	const session = await page.context().newCDPSession(page)
	await session.send('DOM.enable')
	await session.send('CSS.enable')
	const { root } = await session.send('DOM.getDocument', { depth: -1 })
	const { nodeIds } = await session.send('DOM.querySelectorAll', {
		nodeId: root.nodeId,
		// In document order, which is that of `PLACES`.
		selector: 'section, section *',
	})
	return { session, ids: nodeIds }
}

/** The browser draws some states itself (the focus ring), so both pages are put in them. */
async function force({ ids, session }: Driver, state: State): Promise<void> {
	const real = (on: ReadonlySet<string>) =>
		[...on].filter((name) => name.length > 1)
	await Promise.all(
		ids.map((nodeId, i) => {
			const place = PLACES[i % PLACES.length] ?? 'self'
			return session.send('CSS.forcePseudoState', {
				nodeId,
				forcedPseudoClasses: real(state[place]),
			})
		}),
	)
}

const attributesOf = (on: ReadonlySet<string>): ReadonlySet<string> =>
	new Set([...on].filter((name) => name.length === 1))
const withoutForced = (state: State): State => ({
	...state,
	self: attributesOf(state.self),
	parent: attributesOf(state.parent),
	before: attributesOf(state.before),
	after: attributesOf(state.after),
	child: attributesOf(state.child),
})

function attributes(state: Record<string, string[]>): void {
	for (const [place, on] of Object.entries(state))
		for (const element of document.querySelectorAll(`[id^=${place}]`))
			for (const name of ['a', 'b'])
				element.toggleAttribute(`data-${name}`, on.includes(name))
}

/**
 * Renders the compiled program in one document and the model's declarations in another, and
 * compares what the browser computes in every state.
 */
export async function compare(options: {
	browser: Browser
	program: Program
	cases: readonly Case[]
	vars: Vars
	states: readonly State[]
	/** Which compiled calls to render: folded at build time, or merged at run time. */
	path: 'folded' | 'merged'
}): Promise<Result> {
	const { browser, cases, path, program, vars } = options
	const states = canForce(browser)
		? options.states
		: options.states.map(withoutForced)
	const context = await browser.newContext()
	const [actual, reference] = await Promise.all([
		context.newPage(),
		context.newPage(),
	])
	const differences = new Map<number, Difference>()
	const leaks = new Set<string>()
	let comparisons = 0
	try {
		for (const themed of new Set(states.map((s) => s.themed))) {
			await Promise.all([
				actual.setContent(page(program, cases.length, program[path], themed)),
				reference.setContent(page(undefined, cases.length, [], themed)),
			])
			const drivers = canForce(browser)
				? await Promise.all([actual, reference].map(drive))
				: []
			for (const state of states.filter((s) => s.themed === themed)) {
				const on = Object.fromEntries(
					PLACES.map((place) => [place, [...state[place]]]),
				)
				const css = cases
					.map((c, i) =>
						Object.entries(expected(c.styles, vars, state))
							.map(
								([box, own]) =>
									`#self${i}${box}{${own.map(([k, v]) => `${kebab(k)}:${/^transitionProperty$/.test(k) ? kebab(v) : v}`).join(';')}}`,
							)
							.join(''),
					)
					.join('\n')
				await Promise.all([
					...[actual, reference].map((p) =>
						p.setViewportSize({ width: state.wide ? 1000 : 700, height: 600 }),
					),
					...[actual, reference].map((p) => p.evaluate(attributes, on)),
					...drivers.map((driver) => force(driver, state)),
					reference.evaluate((text) => {
						const style = document.querySelector('#reference')
						if (style) style.textContent = text
					}, css),
				])
				const [got, want] = await Promise.all([
					actual.evaluate(snapshot, cases.length),
					reference.evaluate(snapshot, cases.length),
				])
				comparisons += got.boxes.length
				for (const [i, text] of got.boxes.entries()) {
					if (text === want.boxes[i]) continue
					const index = Math.floor(i / 3)
					const theirs = want.boxes[i]?.split('\u0001') ?? []
					const lines = text
						.split('\u0001')
						.flatMap((value, n) =>
							value === theirs[n]
								? []
								: [
										`${['', '::before', '::after'][i % 3]} ${got.names[n]}: got ${value}, want ${theirs[n]}`.trim(),
									],
						)
					if (!differences.has(index))
						differences.set(index, { index, state, lines })
				}
				for (const [i, text] of got.around.entries()) {
					if (text === want.around[i]) continue
					const theirs = want.around[i]?.split('\u0001') ?? []
					const first = text
						.split('\u0001')
						.find((line, n) => line !== theirs[n])
					leaks.add(
						`${['html', 'body', 'plain span', 'parent', 'sibling'][i]}: ${first}`,
					)
				}
			}
		}
	} finally {
		await context.close()
	}
	return {
		differences: [...differences.values()],
		leaks: [...leaks],
		comparisons,
	}
}
