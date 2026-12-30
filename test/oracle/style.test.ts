import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { transform as esbuild } from 'esbuild'
import { transform as lightningcss } from 'lightningcss'
import { type Browser, chromium, firefox, webkit } from 'playwright'

import { compare, type Result } from './compare.ts'
import { type Case, generate, random, VARS } from './generate.ts'
import { PLACES, type State } from './model.ts'
import { build, type Program } from './program.ts'

const CASES = 150
const SEEDS = (process.env['STYLEX_SEEDS'] ?? '1,2').split(',').map(Number)

let browser: Browser
beforeAll(async () => {
	browser = await chromium.launch({ channel: 'chromium' })
})
afterAll(() => browser.close())

const SELF = [
	'hover',
	'focus',
	'focus-within',
	'focus-visible',
	'active',
	'a',
	'b',
]

function states(seed: number, count: number): State[] {
	const next = random(seed ^ 0x5f_37_59)
	const some = (names: readonly string[]) =>
		new Set(names.filter(() => next() < 0.4))
	const none = new Set<string>()
	return [
		{
			self: none,
			parent: none,
			before: none,
			after: none,
			child: none,
			wide: false,
			themed: false,
		},
		...Array.from({ length: count }, (_, i) => ({
			self: some(SELF),
			parent: some(['hover', 'focus', 'a']),
			before: some(['hover', 'a']),
			after: some(['hover', 'a']),
			child: some(['hover', 'a']),
			wide: i % 2 === 0,
			themed: i % 3 === 0,
		})),
	]
}

/** The smallest case that still differs, for the failure message. */
async function shrink(failing: Case, state: State): Promise<Case> {
	let best = failing
	const fails = async (candidate: Case): Promise<boolean> => {
		const program = await build([candidate], VARS)
		const result = await compare({
			browser,
			program,
			cases: [candidate],
			vars: VARS,
			states: [state],
			path: 'merged',
		})
		return result.differences.length > 0
	}
	for (let again = true; again;) {
		again = false
		const smaller: Case[] = [
			...best.styles.map((_, i) => ({
				styles: best.styles.filter((__, j) => i !== j),
				dynamic: best.dynamic.filter((__, j) => i !== j),
			})),
			...best.styles.flatMap((style, i) =>
				Object.keys(style).map((key) => ({
					styles: best.styles.map((s, j) =>
						i === j
							? Object.fromEntries(Object.entries(s).filter(([k]) => k !== key))
							: s,
					),
					dynamic: best.dynamic.map((d, j) =>
						i === j ? d.filter((k) => k !== key) : d,
					),
				})),
			),
			...(best.dynamic.some((d) => d.length > 0)
				? [{ styles: best.styles, dynamic: best.styles.map(() => []) }]
				: []),
		]
		for (const candidate of smaller)
			if (await fails(candidate)) {
				best = candidate
				again = true
				break
			}
	}
	return best
}

async function check(seed: number, path: 'folded' | 'merged'): Promise<void> {
	const cases = generate(seed, CASES)
	const program = await build(cases, VARS)
	const result = await compare({
		browser,
		program,
		cases,
		vars: VARS,
		states: states(seed, 7),
		path,
	})
	const [first] = result.differences
	const failing = first && cases[first.index]
	if (first && failing) {
		const small = await shrink(failing, first.state)
		throw new Error(
			`${result.differences.length} of ${CASES} cases differ (seed ${seed}, ${path}).\n${JSON.stringify(small)}\n${PLACES.map((place) => `${place} ${[...first.state[place]].join(' ')}`).join('; ')}; wide ${first.state.wide}; themed ${first.state.themed}\n${first.lines.slice(0, 6).join('\n')}`,
		)
	}
	expect(result.leaks).toEqual([])
	expect(result.comparisons).toBe(CASES * 3 * 8)
}

describe('compiled styles compute to what the law says', () => {
	for (const seed of SEEDS) {
		test.concurrent(
			`seed ${seed}, folded when compiling`,
			() => check(seed, 'folded'),
			60_000,
		)
		test.concurrent(
			`seed ${seed}, merged at run time`,
			() => check(seed + 1000, 'merged'),
			60_000,
		)
	}
})

// What a page loads went through a minifier, and is not only read by Chrome.
describe('and still does as it ships', () => {
	const minifiers: Record<string, (css: string) => Promise<string>> = {
		"Vite's minifier": (css) =>
			Promise.resolve(
				lightningcss({
					filename: 'sheet.css',
					code: Buffer.from(css),
					minify: true,
					exclude: 1 << 20,
				}).code.toString(),
			),
		esbuild: async (css) =>
			(await esbuild(css, { loader: 'css', minify: true })).code,
	}
	const check = async (
		own: Browser,
		css: (from: string) => Promise<string>,
	) => {
		const cases = generate(5, CASES)
		const program = await build(cases, VARS)
		return compare({
			browser: own,
			program: { ...program, css: await css(program.css) },
			cases,
			vars: VARS,
			states: states(5, 7),
			path: 'merged',
		})
	}
	const same = { differences: [], leaks: [], comparisons: CASES * 3 * 8 }

	for (const [name, minify] of Object.entries(minifiers))
		test.concurrent(
			name,
			async () => expect(await check(browser, minify)).toEqual(same),
			60_000,
		)

	for (const engine of [webkit, firefox])
		// WebKit needs system libraries CI's Linux runners do not have.
		test.skipIf(engine === webkit && process.platform === 'linux').concurrent(
			`in ${engine.name()}`,
			async () => {
				const own = await engine.launch()
				try {
					const plain = (css: string) => Promise.resolve(css)
					expect(await check(own, plain)).toEqual(same)
					for (const minify of Object.values(minifiers))
						expect(await check(own, minify)).toEqual(same)
					const wrong = await check(own, (css) =>
						Promise.resolve(
							css.replace('stylex.p1, stylex.p2,', 'stylex.p2, stylex.p1,'),
						),
					)
					expect(wrong.differences.length).toBeGreaterThan(0)
				} finally {
					await own.close()
				}
			},
			120_000,
		)
})

// A checker that never fails proves nothing: each of these is a wrong compiler it has to catch.
describe('the check notices', () => {
	const faults: Record<string, (program: Program) => string> = {
		'rules out of order': (p) =>
			p.css.replace(
				/(@layer stylex\.p3\{\n)([\s\S]*?)(\n\}\n)/,
				(_, open: string, body: string, close: string) =>
					open + body.split('\n').reverse().join('\n') + close,
			),
		'a layer out of order': (p) =>
			p.css.replace('stylex.p1, stylex.p2,', 'stylex.p2, stylex.p1,'),
		'a wrong value': (p) =>
			p.css.replace(/(\{margin-inline-start:)[^}]*/g, '$14.5px'),
		'a missing rule': (p) =>
			p.css.replace(/^\.x\w+:where\(:hover\)\{[^}]*\}$/gm, ''),
		'a rule that reaches the page': (p) =>
			p.css
				.replace('{color:red}', ',:root{color:red}')
				.replace(/(\.x\w+),:root/, '$1,:root'),
		'a missing theme': (p) =>
			p.css.replace(/^\.x\w+,\.x\w+:root\{[^}]*\}$/m, ''),
		'a pseudo-element on its element': (p) => p.css.replaceAll('::before', ''),
		'a sibling taken for a parent': (p) => p.css.replaceAll(' ~ *)', ' *)'),
		'a later sibling taken for an earlier one': (p) =>
			p.css.replace(/:where\(:has\(~ (\S+)\)\)/g, ':where($1 ~ *)'),
		'only the siblings before': (p) =>
			p.css.replaceAll(/, :has\(~ [^)]*\)+/g, ')'),
		'a child nobody looks for': (p) => p.css.replaceAll(':has(.', ':has(> .no'),
	}
	for (const [name, fault] of Object.entries(faults))
		test.concurrent(
			name,
			async () => {
				const cases = generate(1, CASES)
				const program = await build(cases, VARS)
				const css = fault(program)
				expect(css).not.toBe(program.css)
				const result: Result = await compare({
					browser,
					program: { ...program, css },
					cases,
					vars: VARS,
					states: states(1, 7),
					path: 'merged',
				})
				expect(result.differences.length + result.leaks.length).toBeGreaterThan(
					0,
				)
			},
			60_000,
		)

	// Not one fault but many: a rule only one case uses is dropped, for every case that has one.
	// The rest are rules that never decide anything: shadowed, or saying what is already so.
	test.concurrent('most rules, when any one of them is dropped', async () => {
		const cases = generate(3, CASES)
		const program = await build(cases, VARS)
		const users = new Map<string, number[]>()
		for (const [i, { class: names }] of program.merged.entries())
			for (const name of names.split(' '))
				users.set(name, [...(users.get(name) ?? []), i])
		const dropped = new Map<number, string>()
		for (const [name, [only, ...more]] of users)
			if (only !== undefined && more.length === 0 && name.startsWith('x'))
				dropped.set(only, name)
		const gone = new Set(dropped.values())
		const css = program.css
			.split('\n')
			.filter(
				(line) => !gone.has(/^(?:@[^{]*\{)*\.(x\w+)/.exec(line)?.[1] ?? ''),
			)
			.join('\n')
		const result = await compare({
			browser,
			program: { ...program, css },
			cases,
			vars: VARS,
			states: states(3, 7),
			path: 'merged',
		})
		const seen = result.differences.filter(({ index }) =>
			dropped.has(index),
		).length
		expect(dropped.size).toBeGreaterThan(50)
		expect(seen / dropped.size).toBeGreaterThan(0.5)
	}, 60_000)
})
