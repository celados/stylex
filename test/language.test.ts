import { describe, expect, test } from 'bun:test'

import { Compiler, renderSheet } from '../src/compiler.ts'
import { __stylexDynamic } from '../src/stylex.ts'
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
			'This changes `c`',
		],
		[
			'a function that is replaced',
			`function f() { return 'red' }\nf = () => 'blue'\n${style('color: f()')}`,
			'is changed',
		],
		[
			'a function that is replaced through a pattern and a cast',
			`function f() { return 'red' }\n;[(f as any)] = [() => 'blue']\n${style('color: f()')}`,
			'is changed',
		],
		[
			'an object only a function keeps',
			`const f = (() => { const p = { color: 'red' }; return () => p })()\n${style('color: f().color')}`,
			'keeps `p`',
		],
		[
			'a constant taken from an object only a function keeps',
			`const f = (() => { const p = { color: 'red' }; return () => p })()\nconst c = f()\n${style('color: c.color')}`,
			'keeps `p`',
		],
		[
			'a function that goes on after its return',
			`const read = () => 'red'\nconst f = () => { return read()\nfunction read() { return 'blue' } }\n${style('color: f()')}`,
			'may only declare constants and return',
		],
		[
			'a function whose parameter another one changes',
			`const make = (c) => ({ get: () => c, set: (v) => { c = v } })\nconst f = make('red')\n${style('color: f.get()')}`,
			'keeps `c`',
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
			':hover()',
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
		...[`'20'`, `'50%'`, `'3deg'`].map((value): [string, string, string] => [
			`a theme of another type: ${value}`,
			`const v = stylex.defineVars({ a: stylex.types.length(5) })\nexport const t = stylex.createTheme(v, { a: ${value} })`,
			'<length>',
		]),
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

// No analysis finds every way to change an object, and one that is missed is a silently wrong
// style. So the object is frozen where it is declared, and the engine finds them.
describe('a constant a style reads', () => {
	const paint = async (code: string) => {
		const out = await compile(
			`${S}const p = { color: 'red', more: { size: 3 } }\n${style('color: p.color, width: p.more.size')}\nexport const read = () => p.color\nexport const change = () => { ${code} }`,
		)
		const { change, read } = run(out.code)
		if (typeof change !== 'function' || typeof read !== 'function')
			throw new Error('nothing to call')
		expect(change).toThrow()
		expect(read()).toBe('red')
	}
	for (const code of [
		`p.color = 'blue'`,
		`;[p.color] = ['blue']`,
		`({ color: p.color } = { color: 'blue' })`,
		`p.more.size = 4`,
		`const box = { p, get token() { return this.p } }; box.token.color = 'blue'`,
		`const tag = (_, x) => { x.color = 'blue' }; tag\`x\${p}\``,
		`JSON.stringify(p, (k, v) => { if (!k) v.color = 'blue'; return v })`,
		`for (const one of new Set([p])) one.color = 'blue'`,
		`Object.defineProperty(p, 'color', { get: () => 'blue' })`,
		`delete p.color`,
	])
		test(`cannot be changed by \`${code}\``, () => paint(code))

	test('may be copied, and handed to anyone', async () => {
		const { code } = await compile(
			`${S}const p = { color: 'red' }\n${style('color: p.color')}
			const copy = { ...p }
			copy.color = 'blue'
			export const result = [p, copy, Object.values(p).sort()]`,
		)
		expect(run(code)['result']).toEqual([
			{ color: 'red' },
			{ color: 'blue' },
			['red'],
		])
	})
	test('may be kept by a function, when it has a name of its own', async () => {
		const { code, rules } = await compile(
			`${S}const sizes = { big: 9 }\nconst from = (all) => (name) => all[name]\nconst size = from(sizes)\n${style(`width: size('big')`)}\nexport const change = () => { sizes.big = 3 }`,
		)
		expect(rules[0]?.css).toContain('width:9px')
		expect(run(code)['change']).toThrow()
	})
	test('stays frozen in a bundle that drops its name', async () => {
		const { code } = await compile(
			`${S}const list = (x) => [x]\nconst fresh = { a: 'red' }\nconst made = list('red')\n${style('color: made[0], backgroundColor: fresh.a')}`,
		)
		expect(code).toContain(`const made = __stylexFreeze(`)
		expect(code).toContain(`const fresh = /* @__PURE__ */ __stylexFreeze(`)
	})
	test('leaves the ones no style reads alone', async () => {
		const { code } = await compile(
			`${S}const p = { color: 'red' }\nconst state = { open: false }\n${style('color: p.color')}\nstate.open = true\nexport const result = state.open`,
		)
		expect(run(code)['result']).toBe(true)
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
			await compile(`${S}const v = stylex.defineVars({ w: stylex.types.length(5), n: 1, i: stylex.types.integer(7), p: stylex.types.percentage(0.1) })
			const s = stylex.create({ a: (x) => ({ [v.w]: x, [v.n]: x, [v.i]: x, [v.p]: x }) })
			export const result = Object.values(stylex.props(s.a(20)).style)
			export const half = () => stylex.props(s.a(0.5))
		`)
		const { half, result } = run(code)
		expect(result).toEqual(['20px', '20', '20', '2000%'])
		expect(half).toThrow('not CSS')
	})

	test('takes for a registered variable what the browser would', async () => {
		const { code } =
			await compile(`${S}const v = stylex.defineVars({ w: stylex.types.length(5), t: stylex.types.time('2s'), a: stylex.types.angle('30deg'), i: stylex.types.integer(7) })
			const s = stylex.create({ w: (x) => ({ [v.w]: x }), t: (x) => ({ [v.t]: x }), a: (x) => ({ [v.a]: x }), i: (x) => ({ [v.i]: x }), plain: (x) => ({ tabSize: x }) })
			export const set = (name, x) => Object.values(stylex.props(s[name](x)).style)[0]
		`)
		const { set } = run(code)
		const given = (name: string, x: unknown): unknown =>
			typeof set === 'function' ? set(name, x) : undefined
		expect([given('t', 0), given('a', 0), given('w', 0)]).toEqual([
			'0s',
			'0deg',
			'0px',
		])
		expect([given('w', '20px'), given('w', '0'), given('i', '3')]).toEqual([
			'20px',
			'0',
			'3',
		])
		expect(given('plain', '4')).toBe('4')
		for (const [name, x] of [
			['w', '20'],
			['t', 1],
			['a', '0'],
			['i', '1.5'],
		] as const)
			expect(() => given(name, x)).toThrow('not CSS')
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
		`import './first.ts'\nimport { KEYS, NAMES } from './constants.js'\nimport './last.ts'\n${S}export const s = stylex.create({ x: { color: KEYS.ink } })`,
		(specifier) => Promise.resolve(`${directory}/fixtures/${specifier}`),
	)
	expect(out?.code).toMatch(
		/first\.ts'\nimport \{ KEYS, NAMES \} from '\.\/constants\.js';import "\.\/constants\.js";\nimport '\.\/last/,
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
		expect(await from({}, `import tone from './constants.js?raw'`)).toContain(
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
	test('of an object another module can change is refused', async () => {
		expect(
			await from({}, `import { KEYS } from './keys.ts'\nconst tone = KEYS.ink`),
		).toContain('stylex.defineConsts()')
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

test('a registered variable named by itself takes only what its type can be', async () => {
	const sheet = async (code: string) => {
		const { rules } = await compile(
			`${S}export const v = stylex.defineVars({ '--size': stylex.types.length(5) })\n${code}`,
		)
		return renderSheet(rules)
	}
	for (const value of [
		`20`,
		`'50%'`,
		`'var(--unset, 20)'`,
		`stylex.firstThatWorks('var(--unset)', 20)`,
		`stylex.firstThatWorks(20, '15px')`,
	])
		await expect(sheet(style(`'--size': ${value}`))).rejects.toThrow(
			'its group',
		)
	await expect(
		sheet(`export const w = stylex.defineVars({ '--size': 20 })`),
	).rejects.toThrow('its group')
	expect(await sheet(style(`'--size': '20px'`))).toContain('--size:20px')
	expect(
		await sheet(
			style(`[v['--size']]: stylex.firstThatWorks('var(--unset)', 20)`),
		),
	).toContain('--size:var(--unset, 20px)')
})

test('a variable may fall back to another one', async () => {
	expect(
		await css(`export const v = stylex.defineVars({
			a: stylex.firstThatWorks('var(--b)', 'red'),
			w: stylex.types.length(5),
		})
		export const t = stylex.createTheme(v, { w: stylex.firstThatWorks('var(--c)', 20) })`),
	).toMatch(/var\(--b, red\)[^]*var\(--c, 20px\)/)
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
	test('reads an escaped name as one name', async () => {
		expect(await winner(`':first-child'`, `':is(.\\\\32 xl:hover)'`)).toBe(
			'second',
		)
		expect(await winner(`':is(.\\\\32 xl:hover)'`, `':first-child'`)).toBe(
			'first',
		)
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

// A browser drops a value of another type and says nothing.
describe('a registered variable', () => {
	const set = (type: string, value: string) =>
		refuse(
			`const v = stylex.defineVars({ a: stylex.types.${type} })\nexport const t = stylex.createTheme(v, { a: ${JSON.stringify(value)} })`,
		)
	const length = 'length(5)'
	const time = `time('1s')`
	const angle = `angle('1deg')`
	const color = `color('red')`
	for (const [type, value] of [
		[length, 'calc(100% - 10px)'],
		[length, 'min(20%, 50%)'],
		[length, '1fr'],
		[length, '20dp'],
		[length, '20.px'],
		[length, 'auto'],
		[length, '#fff'],
		[length, '1px 2px'],
		[length, 'calc(2 * 3)'],
		[length, 'var(--品牌, 20)'],
		[length, 'var(--a\\,b, 20)'],
		[length, 'var(--a, calc(1% + 2px))'],
		['percentage(0.1)', 'calc(1px + 2%)'],
		[time, 'calc(1px * 2)'],
		[angle, 'max(1s, 2s)'],
		[color, 'red blue'],
		[color, 'var(--x, 3px)'],
		[color, 'redd'],
		[color, 'linear-gradient(red, blue)'],
		[angle, 'calc(1turn / 90deg)'],
		[angle, 'calc(90deg + 15)'],
		['number(1)', 'calc(100% - 20%)'],
		['number(1)', 'calc(var(--n, 2px) * 3)'],
		[length, 'clamp(2px, var(--min, 10%), 20px)'],
	] as const)
		test(`(${type}) cannot be \`${value}\``, async () => {
			expect(await set(type, value)).toContain('is not a')
		})
	for (const [type, value] of [
		[length, 'calc(10px * -2 + 1.5rem)'],
		[length, 'clamp(1rem, 2vw + 1rem, 3cqi)'],
		[length, 'calc(1px * sin(30deg))'],
		[length, 'calc(var(--n) * 1px)'],
		[length, 'calc(var(--品牌2, 3) * var(--size-2))'],
		[length, 'var(--品牌, 20px)'],
		[length, 'env(safe-area-inset-top, 0px)'],
		[length, 'inherit'],
		[length, '1e3px'],
		['lengthPercentage(5)', 'calc(100% - 10px)'],
		['number(1)', 'calc(1 / 3)'],
		['integer(1)', 'calc(1 + 3)'],
		[time, 'calc(var(--n) * 100ms)'],
		[angle, 'atan2(1px, 2px)'],
		[angle, 'calc(1turn / 4)'],
		[angle, 'calc(360deg * (100vw / 1440px))'],
		[color, 'color-mix(in oklab, red 20%, blue)'],
		[color, 'light-dark(red, var(--x, #fff))'],
		[`image('url(a.png)')`, 'linear-gradient(red 10%, blue)'],
		[`transformList('none')`, 'scale(1) rotate(3deg)'],
	] as const)
		test(`(${type}) can be \`${value}\``, async () => {
			expect(await set(type, value)).toBe('compiled')
		})
})

test('a query is only exclusive with another when each feature has to hold', async () => {
	const order = async (first: string) => {
		const { rules } = await compile(
			`${S}${style(`color: { '${first}': 'red', '@media (orientation: landscape)': 'blue' }`)}`,
		)
		const [red, blue] = ['red', 'blue'].map(
			(color) => rules.find((rule) => rule.css.includes(color))?.priority ?? 0,
		)
		return (blue ?? 0) - (red ?? 0)
	}
	expect(await order('@media (orientation: portrait)')).toBe(0)
	for (const first of [
		'@media NOT (orientation: portrait)',
		'@media (orientation: portrait) OR (width > 0px)',
		'@media (orientation: portrait), print',
	])
		expect(await order(first)).toBeGreaterThan(0)
})

test('the space that ends an escape is not the one between two selectors', async () => {
	const { rules } = await compile(
		`${S}${style(`color: { ':is(.\\\\32  div:hover)': 'blue', ':is(.\\\\32 x)': 'red' }`)}`,
	)
	const text = rules.map((rule) => rule.css).join('\n')
	expect(text).toContain(':is(.\\32  div:hover)')
	expect(text).toContain(':is(.\\32 x)')
})

// Safari before 16.4 rejects a module that has a lookbehind anywhere, run or not.
test('what runs in the page has no lookbehind', async () => {
	for (const file of ['stylex.ts', 'merge.ts']) {
		const code = await Bun.file(`${import.meta.dir}/../src/${file}`).text()
		expect(code).not.toMatch(/\(\?<[=!]/)
	}
})

test('a run-time transition property is written in kebab-case, a variable as it is', () => {
	const text = (value: string) =>
		__stylexDynamic({}, [['k', 'x', '--v', 0, '-']], [value])[1]['--v']
	expect(text('backgroundColor')).toBe('background-color')
	expect(text('opacity,backgroundColor, borderTopWidth')).toBe(
		'opacity,background-color, border-top-width',
	)
	expect(text('--myVar, WebkitTransform, var(--aB)')).toBe(
		'--myVar, WebkitTransform, var(--aB)',
	)
})
