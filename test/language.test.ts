import { describe, expect, test } from 'bun:test'

import { renderSheet } from '../src/compiler.ts'
import { compile, run } from './oracle/program.ts'

const S = `import * as stylex from '@stylexjs/stylex'\n`
const css = async (code: string) =>
	(await compile(S + code)).rules.map((rule) => rule.css).join('\n')
const refuse = (code: string): Promise<string> =>
	compile(S + code).then(
		() => 'compiled',
		(error: unknown) =>
			error instanceof Error ? error.message : String(error),
	)
const style = (body: string) =>
	`export const s = stylex.create({ a: { ${body} } })`

// What cannot be placed for sure in the cascade is not compiled into a guess.
describe('refuses', () => {
	const cases: [what: string, code: string, says: string][] = [
		['an unknown property', style(`colour: 'red'`), 'Unknown CSS property'],
		['a kebab-case property', style(`'margin-top': 1`), 'camelCase'],
		[
			'a shorthand of unrelated parts',
			style(`border: '1px solid'`),
			'borderWidth',
		],
		['`all`', style(`all: 'unset'`), 'not supported'],
		['`!important`', style(`color: 'red !important'`), '!important'],
		[
			'a block of styles under a condition',
			style(`':hover': { color: 'red' }`),
			'inside each property',
		],
		[
			'an unknown at-rule',
			style(`color: { default: 'red', '@layer x': 'blue' }`),
			'can be conditions',
		],
		[
			'a key that is no condition',
			style(`color: { default: 'red', hover: 'blue' }`),
			'is not a condition',
		],
		[
			'a selector that styles other elements',
			style(`color: { default: 'red', ':hover > *': 'blue' }`),
			'Cannot read',
		],
		['`undefined`', style(`color: undefined`), 'use null'],
		['a boolean', style(`color: true`), 'use null'],
		['an array', style(`color: ['red', 'blue']`), 'firstThatWorks'],
		['an empty value', style(`color: ''`), 'use null'],
		['an unclosed bracket', style(`width: 'calc(1px + 2px'`), 'Unclosed'],
		[
			'a value that would close the rule',
			style(`color: 'red} body{color:blue'`),
			'Unexpected',
		],
		[
			'a second declaration in a value',
			style(`color: 'red; width: 1px'`),
			'Unexpected',
		],
		[
			'a number where none is meant',
			style(`color: 3`),
			'takes no plain number',
		],
		['an infinite number', style(`width: 1 / 0`), 'not a CSS number'],
		['a name nothing defines', style(`color: missing`), 'missing'],
		[
			'a member that is not there',
			`const c = { a: 'red' }\n${style('color: c.b')}`,
			'b',
		],
		[
			'a constant that changes',
			`let c = 'red'\nc = 'blue'\n${style('color: c')}`,
			'c',
		],
		[
			'an object that is mutated',
			`const c = { a: 'red' }\nc.a = 'blue'\n${style('color: c.a')}`,
			'c',
		],
		[
			'a value only the browser knows',
			style(`width: window.innerWidth`),
			'window',
		],
		[
			'styles made inside a function',
			`export const f = () => stylex.create({ a: { color: 'red' } })`,
			'top level',
		],
		[
			'a theme for a missing variable',
			`const v = stylex.defineVars({ a: '1px' })\nexport const t = stylex.createTheme(v, { b: '2px' })`,
			'do not define',
		],
		[
			'a conditional variable without a default',
			`export const v = stylex.defineVars({ a: { '@media print': '1px' } })`,
			'default',
		],
	]
	for (const [what, code, says] of cases)
		test(what, async () => expect(await refuse(code)).toContain(says))
})

test('an error points at the authored code', async () => {
	const error = await compile(
		`${S}${style(`color: 'red', colour: 'red'`)}`,
	).catch((e: unknown) => e)
	expect(error).toMatchObject({
		file: expect.stringContaining('generated.ts'),
		offset: expect.any(Number),
	})
})

// Astra 5: splitting a call into its classes and its variables evaluated its arguments twice.
describe('a dynamic style', () => {
	const RUN = `const s = stylex.create({
		sized: (w, h) => ({ width: w, minWidth: w, height: h * 2 }),
		plain: { color: 'red' },
	})
	`
	test('evaluates every argument once, in order', async () => {
		const { code } = await compile(`${S}${RUN}
			const log = []
			const read = (name, value) => { log.push(name); return value }
			const first = stylex.props(s.sized(read('w', 1), read('h', 2)), read('skip', false) && s.sized(read('never', 1), 2), s.plain)
			export const result = { log, style: first.style }
		`)
		expect(run(code)['result']).toEqual({
			log: ['w', 'h', 'skip'],
			style: { '--x-width': '1px', '--x-minWidth': '1px', '--x-height': '4px' },
		})
	})

	test('evaluates its body as a function would', async () => {
		const { code } = await compile(`${S}
			let reads = 0
			const box = { get size() { reads++; return 5 } }
			const s = stylex.create({ sized: (o) => ({ width: o.size, height: 3 }) })
			const out = stylex.props(s.sized(box))
			export const result = { reads, style: out.style }
		`)
		expect(run(code)['result']).toEqual({
			reads: 1,
			style: { '--x-width': '5px' },
		})
	})

	test('keeps a variable and the property of the same name apart', async () => {
		const { code } =
			await compile(`${S}const s = stylex.create({ a: (n) => ({ '--width': n, width: n + 1 }) })
			export const result = stylex.props(s.a(1)).style
		`)
		expect(run(code)['result']).toEqual({
			'--x---width': '1',
			'--x-width': '2px',
		})
	})

	test('leaves a property unset for null and undefined', async () => {
		const { code } = await compile(`${S}${RUN}
			export const result = [stylex.props(s.sized(null, 1)).style, stylex.props(s.sized(undefined, 1)).style]
		`)
		expect(run(code)['result']).toEqual([
			{ '--x-height': '2px' },
			{ '--x-height': '2px' },
		])
	})
})

describe('props()', () => {
	test('returns `class`, and nothing for nothing', async () => {
		const { code } =
			await compile(`${S}const s = stylex.create({ a: { color: 'red' }, none: {} })
			const pick = (x) => x
			export const result = [stylex.props(pick(s.a)), stylex.props(), stylex.props(pick(s.none)), stylex.props(s.a)]
		`)
		const result = run(code)['result']
		expect(result).toEqual([
			{ class: expect.any(String) },
			{},
			{},
			{ class: expect.any(String) },
		])
	})

	test('gives the same class folded and merged', async () => {
		const { code } =
			await compile(`${S}const s = stylex.create({ a: { color: 'red', margin: 3 }, b: { color: 'blue' } })
			export const result = [stylex.props(s.a, s.b), stylex.props(...[s.a, s.b])]
		`)
		const [folded, merged] = Object.values(Object(run(code)['result']))
		expect(folded).toEqual(merged)
	})
})

test('a class name depends on what the rule says and on nothing else', async () => {
	const [one, two] = await Promise.all([
		css(
			`export const a = stylex.create({ x: { color: 'red' }, y: { margin: 3 } })`,
		),
		css(
			`export const other = stylex.create({ q: { margin: 3 } })\nexport const b = stylex.create({ z: { color: 'red' } })`,
		),
	])
	expect(one.split('\n').sort()).toEqual(two.split('\n').sort())
})

describe('a conditional variable', () => {
	test('has its last branch last, whatever the other variables of the group say', async () => {
		const small = `'@media (min-width: 640px)'`
		const large = `'@media (min-width: 1024px)'`
		const { rules } = await compile(`${S}export const v = stylex.defineVars({
			'--a': { default: '0', ${small}: 'first', ${large}: 'second' },
			'--b': { default: '0', ${large}: 'first', ${small}: 'second' },
		})`)
		const sheet = renderSheet(rules)
		for (const name of ['--a', '--b'])
			expect(sheet.indexOf(`${name}:first`)).toBeLessThan(
				sheet.indexOf(`${name}:second`),
			)
	})
})
