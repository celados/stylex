import { describe, expect, test } from 'bun:test'

import { Compiler, renderSheet } from '../src/compiler.ts'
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
			'an object changed through another name',
			`const c = { a: 'red' }, d = c\nd.a = 'blue'\n${style('...c, color: c.a')}`,
			'may be changed',
		],
		[
			'a function that is replaced',
			`function f() { return 'red' }\nf = () => 'blue'\n${style('color: f()')}`,
			'may be changed',
		],
		[
			'a constant read before it is declared, inside a function',
			`const f = () => { const a = b; const b = 'red'; return a }\n${style('color: f()')}`,
			'before it is declared',
		],
		[
			'an argument no function reads',
			`export const s = stylex.create({ a: {} }, console.log(1))`,
			'takes 1 argument',
		],
		[
			'styles made in a block',
			`let s\nif (true) { s = stylex.create({ a: { color: 'red' } }) }`,
			'top level',
		],
		[
			'a style that is not there',
			`const s = stylex.create({ a: {} })\nexport const p = stylex.props(s.b)`,
			'do not define `b`',
		],
		[
			'a style that is not there, under a condition',
			`const s = stylex.create({ a: {} })\nexport const p = (on) => stylex.props(on && s.b)`,
			'do not define `b`',
		],
		[
			'`!important` without a space',
			style(`padding: '8px!important'`),
			'!important',
		],
		[
			'`!important` in a variable',
			`export const v = stylex.defineVars({ a: 'red !important' })`,
			'!important',
		],
		['a misspelt state', style(`color: { ':hoover': 'red' }`), ':hoover'],
		[
			'a misspelt pseudo-element',
			style(`'::befor': { color: 'red' }`),
			'::befor',
		],
		[
			'a pseudo-element in a pseudo-class',
			style(`color: { ':not(::before)': 'red' }`),
			'cannot be inside',
		],
		[
			'`:has()` in `:has()`',
			style(`color: { [stylex.when.descendant(':has(em)')]: 'red' }`),
			':has()',
		],
		[
			'an old name whose keywords differ',
			style(`pageBreakAfter: 'always'`),
			'breakAfter',
		],
		[
			'a fallback a variable hides',
			style(
				`color: stylex.firstThatWorks('var(--a)', 'no-such-color', 'blue')`,
			),
			'never used',
		],
		[
			'a fallback behind a computed variable',
			style(`width: stylex.firstThatWorks('calc(var(--a) * 2)', '20px')`),
			'Put the fallback inside',
		],
		[
			'a number its type cannot be',
			`export const v = stylex.defineVars({ a: stylex.types.angle(3) })`,
			'needs its unit',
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
		[
			'a misspelt property that is only unset',
			style(`colour: null`),
			'Unknown CSS property',
		],
		[
			'a refused shorthand that is only unset',
			style(`border: null`),
			'borderWidth',
		],
		[
			'`!important` in two parts',
			style(`padding: '8px! important'`),
			'!important',
		],
		['a comment', style(`color: 'red /* later'`), 'comment'],
		['a value that escapes its end', style(`color: 'red\\\\'`), 'backslash'],
		[
			'no fallback at all',
			style(`color: stylex.firstThatWorks()`),
			'at least one',
		],
		...[
			':not(:hovre)',
			':has(:hovre)',
			':is(main > :hovre)',
			':nth-child(1 of :hovre)',
			':hover(a)',
			':nth-child',
			':is(a,)',
		].map((at): [string, string, string] => [
			`\`${at}\``,
			style(`color: { default: 'red', '${at}': 'blue' }`),
			'`',
		]),
		[
			'an at-rule that ends early',
			style(`color: { default: 'red', '@media (width > 1px){}': 'blue' }`),
			'Unexpected',
		],
		[
			'a theme of another type',
			`const v = stylex.defineVars({ a: stylex.types.length(5) })\nexport const t = stylex.createTheme(v, { a: stylex.types.number(20) })`,
			'<length>',
		],
		[
			'a fraction for a whole number',
			`const v = stylex.defineVars({ n: stylex.types.integer(7) })\n${style('[v.n]: 1.5')}`,
			'not an integer',
		],
		...[
			`const key = 'missing'\nexport const p = stylex.props(s[key])`,
			`export const p = stylex.props(s['miss' + 'ing'])`,
			`const last = s.missing\nexport const p = stylex.props(last)`,
			`const last = s.missing\nexport const p = (on) => stylex.props(on && last)`,
		].map((code): [string, string, string] => [
			`a missing style: ${code}`,
			`const s = stylex.create({ a: {} })\n${code}`,
			'do not define `missing`',
		]),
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

// Proved, not searched for: evaluate.test.ts tries every way round it.
describe('a constant', () => {
	const read = (code: string) =>
		refuse(`const p = { color: 'red' }\n${code}\n${style('color: p.color')}`)
	test('that may be changed is refused, wherever it goes', async () => {
		for (const code of [
			`const theme = { paint(x) { x.color = 'blue' } }\ntheme.paint(p)`,
			`const paint = (x) => { x.color = 'blue' }\nconst apply = paint\napply(p)`,
			`const items = []\nitems.push(p)\nitems[0].color = 'blue'`,
			`import { paint } from './paint.ts'\npaint(p)`,
		])
			expect(await read(code)).toContain('stylex.defineConsts()')
	})
	test('that is only read is followed', async () => {
		for (const code of [
			`const values = Object.values(p)\nvalues.sort()`,
			`const { unused, ...copy } = p\ncopy.color = 'blue'`,
			`const other = {}\nconst both = { p, other }\nboth.other.color = 'blue'`,
			`export const show = (x) => { x.color = 'blue'; return x === p }`,
		])
			expect(await read(code)).toBe('compiled')
	})
	test('that is declared one is a frozen copy', async () => {
		const { code } =
			await compile(`${S}const q = { x: [1] }\nconst c = stylex.defineConsts({ q })
			export const result = [c.q === q, c.q.x, () => { ((all) => { all.q.x[0] = 2 })(c) }]
		`)
		const [same, x, change] = Object.values(Object(run(code)['result']))
		expect([same, x]).toEqual([false, [1]])
		expect(change).toThrow()
	})
	test('that goes where nobody can follow can be declared one', async () => {
		expect(
			await refuse(
				`import { paint } from './paint.ts'\nconst p = stylex.defineConsts({ color: 'red' })\npaint(p)\n${style('color: p.color')}`,
			),
		).toBe('compiled')
	})
})

// Astra 5: splitting a call into its classes and its variables evaluated its arguments twice.
describe('a dynamic style', () => {
	test('may have the name of an array method', async () => {
		const { rules } = await compile(
			`${S}const s = stylex.create({ fill: (c) => ({ color: c }), a: { margin: 3 } })\nexport const p = stylex.props(s.a, s.fill('red'))`,
		)
		expect(rules).toHaveLength(3)
	})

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

	test('is not confused by a parameter with the helper’s name', async () => {
		const { code } =
			await compile(`${S}const s = stylex.create({ a: (__stylexDynamic) => ({ width: __stylexDynamic(12) }) })
			export const result = stylex.props(s.a((n) => n + 1)).style
		`)
		expect(run(code)['result']).toEqual({ '--x-width': '13px' })
	})

	test('refuses at run time what a variable cannot carry', async () => {
		const { code } =
			await compile(`${S}const s = stylex.create({ a: (c) => ({ color: c }) })
			export const paint = (c) => stylex.props(s.a(c))
		`)
		const { paint } = run(code)
		const call = (value: unknown) => () =>
			typeof paint === 'function' ? paint(value) : undefined
		expect(call('blue')).not.toThrow()
		expect(call('inherit')).toThrow('run-time value')
		expect(call(3)).toThrow('not CSS')
		expect(call(Number.NaN)).toThrow('not CSS')
	})

	test('gives a number the unit of the variable it sets', async () => {
		const { code } =
			await compile(`${S}const v = stylex.defineVars({ w: stylex.types.length(5), n: 1 })
			const s = stylex.create({ a: (x) => ({ [v.w]: x, [v.n]: x }) })
			export const result = Object.values(stylex.props(s.a(20)).style)
		`)
		expect(run(code)['result']).toEqual(['20px', '20'])
	})

	test('takes back a property for null and undefined, as a static null does', async () => {
		const { code } =
			await compile(`${S}const s = stylex.create({ blue: { color: 'blue' }, none: { color: null }, given: (c) => ({ color: c }) })
			export const result = [s.none, s.given(null), s.given(undefined)].map((last) => stylex.props(s.blue, last))
		`)
		expect(run(code)['result']).toEqual([{}, {}, {}])
	})

	test('declares nothing for null and undefined', async () => {
		const { code } = await compile(`${S}${RUN}
			export const result = [stylex.props(s.sized(null, 1)).style, stylex.props(s.sized(undefined, 1)).style]
		`)
		expect(run(code)['result']).toEqual([
			{ '--x-height': '2px' },
			{ '--x-height': '2px' },
		])
	})
})

// A constant compiled into a style leaves its import unused, and TypeScript drops those.
test('keeps the import whose constant it compiled in, in its place', async () => {
	const { code } = await compile(
		`import { a } from './nothing.ts'\n${S}const f = (a) => a\nexport const s = stylex.create({ x: { color: 'red' } })`,
	)
	expect(code).not.toContain('import "./nothing.ts"')
	const compiler = new Compiler()
	const directory = import.meta.dirname
	const out = await compiler.transform(
		`${directory}/main.ts`,
		`import './first.ts'\nimport { KEYS, NAMES } from './constants.ts'\nimport './last.ts'\n${S}export const s = stylex.create({ x: { color: KEYS.ink } })`,
		(specifier) => Promise.resolve(`${directory}/fixtures/${specifier}`),
	)
	expect(out?.code).toMatch(
		/first\.ts'\nimport \{ KEYS, NAMES \} from '\.\/constants\.ts';import "\.\/constants\.ts";\nimport '\.\/last/,
	)
	expect(out?.rules[0]?.css).toContain('color:teal')
})

describe('an import', () => {
	const from = (files: Record<string, string>, main: string) => {
		const compiler = new Compiler()
		return compiler
			.transform(
				`${import.meta.dirname}/fixtures/main.ts`,
				`${S}${main}\nexport const s = stylex.create({ x: { color: tone } })`,
				(specifier) =>
					Promise.resolve(
						`${import.meta.dirname}/fixtures/${files[specifier] ?? specifier}`,
					),
			)
			.then(
				(out) => out?.rules.map((rule) => rule.css).join('') ?? '',
				(error: unknown) => String(error),
			)
	}
	test('of text is not the module of that name', async () => {
		expect(await from({}, `import tone from './constants.ts?raw'`)).toContain(
			'not a module',
		)
		expect(
			await from({ dep: 'red.ts?v=12ab' }, `import { tone } from 'dep'`),
		).toContain('color:red')
	})
	test('of a name two modules export is refused, one through two ways is not', async () => {
		expect(await from({}, `import { tone } from './clash.ts'`)).toContain(
			'two different exports',
		)
		expect(await from({}, `import { tone } from './twice.ts'`)).toContain(
			'color:red',
		)
	})
	test('that the importer changes is refused', async () => {
		expect(
			await from(
				{},
				`import { KEYS } from './constants.ts'\nKEYS.ink = 'blue'\nconst tone = KEYS.ink`,
			),
		).toContain('may be changed')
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

test('the last fallback of a variable is written as its property takes it', async () => {
	const text = await css(`export const s = stylex.create({
		a: { '::before': { content: stylex.firstThatWorks('var(--label)', 'hello') } },
		b: { transitionProperty: stylex.firstThatWorks('var(--p)', 'backgroundColor') },
		c: { width: stylex.firstThatWorks('min-content', 'var(--w)', 8) },
	})`)
	expect(text).toContain('content:var(--label, "hello")')
	expect(text).toContain('transition-property:var(--p, background-color)')
	expect(text).toContain('width:var(--w, 8px);width:min-content')
})

describe('a condition', () => {
	const winner = async (first: string, second: string) => {
		const { rules } = await compile(
			`${S}${style(`color: { ${first}: 'red', ${second}: 'blue' }`)}`,
		)
		const last = rules.toSorted((a, b) => a.priority - b.priority).at(-1)
		return last?.css.includes('blue') ? 'second' : 'first'
	}
	test('of the surroundings weighs the same however it is spaced', async () => {
		for (const state of [':is([data-a], [data-b])', ':is([data-a],  [data-b])'])
			expect(
				await winner(
					`[stylex.when.ancestor('${state}')]`,
					`'@supports (display: grid)'`,
				),
			).toBe('second')
	})
	test('of an attribute loses to a later one that can hold with it', async () => {
		for (const [a, b] of [
			[`'[data-state=open]'`, `'[data-state=open i]'`],
			[`'[data-state=open ]'`, `'[data-state=open]'`],
			[`'[data-state="open"]'`, `'[data-state=open]'`],
		] as const)
			expect(await winner(a, b)).toBe('second')
	})
	test('may name a class after a state inside `:is()`', async () => {
		expect(
			await css(style(`color: { ':is(div:hover.card)': 'red' }`)),
		).toContain(':where(:is(div:hover.card))')
	})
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
