import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type Browser, chromium } from 'playwright'

import { fits } from '../../src/compiler/value.ts'

let browser: Browser
beforeAll(async () => {
	browser = await chromium.launch({ channel: 'chromium' })
})
afterAll(() => browser.close())

const TYPES = {
	'<angle>': '7123deg',
	'<color>': 'rgb(1, 2, 3)',
	'<image>': 'linear-gradient(red, red)',
	'<integer>': '7123',
	'<length>': '7123px',
	'<length-percentage>': '7123px',
	'<number>': '7123',
	'<percentage>': '7123%',
	'<resolution>': '7123dppx',
	'<time>': '7123s',
	'<transform-function>': 'scale(7)',
	'<transform-list>': 'scale(7)',
	'<url>': 'url("http://a/7")',
}

const SEED = Number(process.env['SEED'] ?? 1)
const COUNT = Number(process.env['COUNT'] ?? 3000)

function generator(seed: number): () => string {
	let state = seed * 2_654_435_761
	const below = (n: number): number => {
		state = (Math.imul(state ^ (state >>> 15), 2_246_822_519) + 0x9e3779b9) | 0
		return ((state ^ (state >>> 13)) >>> 0) % n
	}
	const pick = <T>(all: readonly [T, ...T[]]): T =>
		all[below(all.length)] ?? all[0]
	const number = () => pick(['0', '1', '2.5', '.5', '-3', '1e1', '20'])
	const unit = () =>
		pick([
			'',
			'',
			'',
			'px',
			'px',
			'rem',
			'cqi',
			'dvh',
			'%',
			'%',
			'deg',
			'turn',
			's',
			'ms',
			'dppx',
			'dp',
			'fr',
			'Q',
			'X',
		])
	const space = () => pick(['', ' '])
	const operand = (depth: number): string => {
		const kind = depth > 2 ? 0 : below(12)
		if (kind < 7) return number() + unit()
		if (kind === 7) return `(${sum(depth + 1)})`
		if (kind === 8) return pick(['pi', 'e', 'infinity', '-infinity'])
		return call(depth + 1)
	}
	const product = (depth: number): string =>
		Array.from({ length: pick([1, 1, 2, 3]) }, () => operand(depth)).reduce(
			(a, b) => `${a}${space()}${pick(['*', '/'])}${space()}${b}`,
		)
	const sum = (depth: number): string =>
		Array.from({ length: pick([1, 1, 2]) }, () => product(depth)).reduce(
			(a, b) => `${a} ${pick(['+', '-'])} ${b}`,
		)
	const call = (depth: number): string => {
		const args = (n: number) =>
			Array.from({ length: n }, () => sum(depth)).join(`,${space()}`)
		const name = pick([
			'calc',
			'calc',
			'CALC',
			'min',
			'max',
			'clamp',
			'round',
			'mod',
			'abs',
			'hypot',
			'sin',
			'atan2',
			'atan',
			'sign',
			'sqrt',
			'pow',
		])
		if (name === 'clamp')
			return `clamp(${pick(['', '', 'none, '])}${args(2)}${''})`
		if (name === 'round')
			return `round(${pick(['', 'up, ', 'to-zero, '])}${args(2)})`
		if (/^(?:min|max|hypot)$/.test(name))
			return `${name}(${args(pick([1, 2, 3]))})`
		return `${name}(${args(/^(?:mod|atan2|pow)$/.test(name) ? 2 : 1)})`
	}
	const other = () =>
		pick([
			'auto',
			'none',
			'red',
			'#fff',
			'#12',
			'currentColor',
			'inherit',
			'"text"',
			'red blue',
			'1px 2px',
			'1px, 2px',
			'1px/2px',
			'url(a.png)',
			'url("a.png")',
			'linear-gradient(red, blue)',
			'conic-gradient(red, blue)',
			'image-set("a.png" 1x)',
			'color-mix(in oklab, red 20%, blue)',
			'light-dark(red, blue)',
			'oklch(0.5 0.1 20)',
			'rgb(1 2 3 / 50%)',
			'color(srgb 1 0 0)',
			'scale(2)',
			'scale(1) rotate(3deg)',
			'translate(1px, 2px)',
			'translate3d(1px, 2px, 3px)',
			'rotateX(3deg)',
			'skewX(2deg)',
			'perspective(20px)',
			'fit-content(10px)',
			'counter(x)',
			'transparent',
			'CanvasText',
			'1.5',
			'-0',
			'+3',
			'1.',
			'1.px',
			'3p',
		])
	return () =>
		pick([
			() => number() + unit(),
			() => call(0),
			() => call(0),
			() => call(0),
			other,
		])()
}

type Verdicts = Record<string, boolean[]>

async function ask(values: readonly string[]): Promise<Verdicts | undefined> {
	const page = await browser.newPage()
	try {
		await page.goto('data:text/html,<p>')
		return await page.evaluate(
			({ all, types }) =>
				Object.fromEntries(
					Object.entries(types).map(([syntax, initialValue], i) => {
						const name = `--t${i}`
						CSS.registerProperty({
							name,
							syntax,
							inherits: false,
							initialValue,
						})
						const { style } = document.body
						const computed = () =>
							getComputedStyle(document.body).getPropertyValue(name)
						const unset = computed()
						const taken = all.map((value) => {
							style.setProperty(name, value)
							const isTaken = computed() !== unset
							style.removeProperty(name)
							return isTaken
						})
						return [syntax, taken]
					}),
				),
			{ types: TYPES, all: values },
		)
	} catch (error) {
		// Some of these sums crash the tab, whoever wrote them.
		if (String(error).includes('crashed')) return undefined
		throw error
	} finally {
		await page.close()
	}
}

const BATCH = 250

// A browser drops a value of another type without a word, so it is the one to ask.
test('a registered variable takes what the browser takes', async () => {
	const next = generator(SEED)
	const values = [...new Set(Array.from({ length: COUNT }, next))]
	const batches = Array.from(
		{ length: Math.ceil(values.length / BATCH) },
		(_, i) => values.slice(i * BATCH, (i + 1) * BATCH),
	)
	const wrong: string[] = []
	const taken = new Map<string, number>()
	let asked = 0
	for (const batch of batches) {
		const verdicts = await ask(batch)
		if (!verdicts) continue
		asked++
		for (const [syntax, accepted] of Object.entries(verdicts))
			for (const [k, value] of batch.entries()) {
				if (value === 'inherit') continue
				const isTaken = accepted[k] ?? false
				if (isTaken) taken.set(syntax, (taken.get(syntax) ?? 0) + 1)
				// Refusing at least says so. Chromium goes beyond the specification with some
				// functions, and takes a product of units inside another function now and then.
				if (isTaken && /sqrt|pow|hypot|atan2|%|\(.*\(.*[*/]/.test(value))
					continue
				if (fits(syntax, value) !== isTaken)
					wrong.push(
						`${syntax} ${value}: the browser ${isTaken ? 'takes' : 'drops'} it`,
					)
			}
	}
	expect(wrong).toEqual([])
	expect(asked).toBeGreaterThan(batches.length / 2)
	// Each type had values it takes, or nothing was compared.
	expect([...taken.keys()].sort()).toEqual(Object.keys(TYPES).sort())
}, 60_000)
