// The evaluator against JavaScript itself. Each program holds one expression twice: in a definition
// (`out`), fixed when compiling, and as code (`live`). Whatever the program does to its constants in
// between, the two agree in what was compiled, and with the engine's own run unless a write threw.
// It may refuse anything; it may not be wrong. The programs reuse few names on purpose, so
// parameters, locals and globals hide each other.
import { expect, test } from 'bun:test'

import { StylexError } from '../../src/compiler.ts'
import { __stylexFreeze } from '../../src/stylex.ts'
import { random } from './generate.ts'
import { compile } from './program.ts'

const NAMES = ['a', 'b', 'c', 'x', 'y', 'stylex', 'undefined', 'Array']
const KINDS = ['value', 'text', 'number', 'list', 'record', 'tree'] as const
/** `value` may be anything a style can hold, `null` and `undefined` too. */
type Kind = (typeof KINDS)[number]
type Names = ReadonlyMap<string, Kind>

type Next = () => number

/** Writes programs that mostly run: expressions of a kind, from names of known kinds. */
function writer(next: Next) {
	const pick = <T>(items: readonly T[]): T => {
		const item = items[Math.floor(next() * items.length)]
		if (item === undefined) throw new Error('nothing to pick from')
		return item
	}
	const times = (least: number, most: number, one: () => string): string[] =>
		Array.from({ length: least + Math.floor(next() * (most - least + 1)) }, one)
	const having = (names: Names, kind: Kind): string[] =>
		[...names].flatMap(([name, own]) =>
			own === kind || (kind === 'value' && (own === 'text' || own === 'number'))
				? [name]
				: [],
		)

	const plain: Record<Kind, readonly string[]> = {
		value: ['null', 'undefined', `'red'`, '0', `''`, 'false'],
		text: [`'red'`, `'7px'`, `''`, `'var(--v)'`],
		number: ['0', '1', '2.5', '-3'],
		list: [`['blue']`, `[null, 1]`],
		record: [`{ a: 'red', b: null }`],
		tree: [`{ a: { a: 'red' }, b: { b: 'teal' } }`],
	}

	/** A function of random parameters, and arguments that suit them. */
	const fn = (
		names: Names,
		depth: number,
		result: Kind,
		given: readonly Kind[] = [],
	): { text: string; args: string } => {
		const inner = new Map(names)
		const params: string[] = []
		const args: string[] = []
		const own = new Set<string>()
		for (let i = 0; i < 1 + Math.floor(next() * 3); i++) {
			const name = pick(NAMES)
			if (own.has(name)) continue
			own.add(name)
			const kind = given[i] ?? pick(KINDS)
			// What a missing argument leaves `undefined` is a value like any other.
			const standard = next() < 0.4
			params.push(standard ? `${name} = ${expression(inner, 1, kind)}` : name)
			inner.set(name, standard && next() < 0.3 ? 'value' : kind)
			args.push(
				standard && next() < 0.5
					? pick(['undefined', 'null'])
					: expression(names, depth - 1, kind),
			)
		}
		const list = `(${params.join(', ')}) =>`
		const local = pick(NAMES)
		if (next() < 0.7 || own.has(local))
			return {
				text: `(${list} (${expression(inner, depth - 1, result)}))`,
				args: args.join(', '),
			}
		const kind = pick(KINDS)
		const declared = expression(inner, depth - 1, kind)
		inner.set(local, kind)
		return {
			text: `(${list} { const ${local} = ${declared}; return ${expression(inner, depth - 1, result)} })`,
			args: args.join(', '),
		}
	}
	const record = (names: Names, depth: number): string => {
		const value = () => expression(names, depth - 1, 'value')
		return `({ ${[
			...(next() < 0.3 ? [`...${expression(names, depth - 1, 'record')}`] : []),
			`a: ${value()}`,
			`b: ${value()}`,
			...(next() < 0.2 ? [`'--v': ${value()}`] : []),
			...(next() < 0.2
				? [`[${expression(names, depth - 1, 'text')}]: ${value()}`]
				: []),
		].join(', ')} })`
	}
	const tree = (names: Names, depth: number): string =>
		next() < 0.3
			? `({ ...${expression(names, depth - 1, 'tree')}, b: ${expression(names, depth - 1, 'record')} })`
			: `({ a: ${expression(names, depth - 1, 'record')}, b: ${expression(names, depth - 1, 'record')} })`
	const list = (names: Names, depth: number): string => {
		const roll = next()
		const sub = () => expression(names, depth - 1, 'list')
		if (roll < 0.4)
			return `[${times(1, 3, () =>
				next() < 0.2 ? `...${sub()}` : expression(names, depth - 1, 'value'),
			).join(', ')}]`
		if (roll < 0.7)
			return `${sub()}.map(${fn(names, depth, 'value', ['value', 'number', pick(['list', 'value'])]).text})`
		if (roll < 0.85) return `${sub()}.slice(${pick(['', '0', '-1', '0, 1'])})`
		return `Array.from(${pick(['{ length: 2 }', '{ length: 2 }', `{ 0: 'blue', length: 1 }`])}, ${fn(names, depth, 'value', ['value', 'number']).text})`
	}
	const read = (names: Names, depth: number): string => {
		const from = next() < 0.5 ? 'record' : 'list'
		return from === 'record'
			? `${expression(names, depth - 1, from)}${pick(['.a', '.b', `['a']`, `['--v']`])}`
			: `${expression(names, depth - 1, from)}[${pick(['0', '0', `'0'`, `'00'`])}]`
	}
	const expression = (names: Names, depth: number, kind: Kind): string => {
		const known = having(names, kind)
		if (depth <= 0 || next() < 0.3)
			return known.length > 0 && next() < 0.8 ? pick(known) : pick(plain[kind])
		const sub = (own: Kind) => expression(names, depth - 1, own)
		const roll = next()
		if (roll < 0.3) {
			const called = fn(names, depth, kind)
			return `${called.text}(${called.args})`
		}
		if (roll < 0.4)
			return `(${sub('value')} ${pick(['===', '!=='])} ${sub('value')} ? ${sub(kind)} : ${sub(kind)})`
		if (kind === 'record')
			return next() < 0.3
				? `${sub('tree')}${pick(['.a', `['b']`])}`
				: record(names, depth)
		if (kind === 'tree') return tree(names, depth)
		if (kind === 'list') return list(names, depth)
		if (kind === 'number')
			return `(${sub(kind)} ${pick(['+', '-', '*', '%'])} ${sub(kind)})`
		if (kind === 'text')
			return pick([
				// A default sees what is around the function, not what its body declares.
				`((g = () => ${sub(kind)}) => { const ${pick(NAMES)} = ${pick(plain[kind])}; return g() })()`,
				`\`${pick(['', 'n'])}\${${sub(pick(['text', 'number']))}}\``,
				`(${sub(kind)} + ${sub(pick(['text', 'number']))})`,
				`(${sub('value')} || ${sub(kind)})`,
			])
		return next() < 0.5
			? read(names, depth)
			: `(${sub(kind)} ${pick(['??', '||', '&&'])} ${sub(kind)})`
	}
	/** Something that writes into a constant, directly or by a way round, or only seems to. */
	const change = (names: Names): string => {
		const inTree = having(names, 'tree')
		const flat = [...having(names, 'record'), ...having(names, 'list')]
		const at = pick([`'a'`, `'b'`, '0'])
		const write = (to: string) => `${to}[${at}] = 'changed'`
		if (inTree.length > 0 && (flat.length === 0 || next() < 0.4)) {
			const name = pick(inTree)
			return pick([
				write(`${name}.a`),
				`{ const y = { ...${name} }; ${write('y.a')} }`,
				`{ const y = { ...${name} }; y.a = {}; ${write('y.a')} }`,
				`{ const { b, ...y } = ${name}; ${write(pick(['b', 'y.a', 'y']))} }`,
				`{ const { a: x } = ${name}; ${write('x')} }`,
				`{ const y = Object.values(${name}); ${write(pick(['y[0]', 'y']))} }`,
				`{ const [[, x]] = Object.entries(${name}); ${write('x')} }`,
				`{ const x = Object.fromEntries(Object.entries(${name})); ${write(pick(['x.a', 'x']))} }`,
				`for (const y in ${name}) ${write(`${name}[y]`)}`,
				`Object.keys(${name}).forEach((y) => { ${write(`${name}[y]`)} })`,
				`for (const [, x] of Object.entries(${name})) ${write('x')}`,
				`{ const x = Object.assign({}, ${name}); ${write(pick(['x', 'x.a']))} }`,
				`{ const x = Object.values(${name}).slice(); x.reverse(); ${write(pick(['x', 'x[0]', 'x.pop()']))} }`,
				`{ const x = structuredClone(${name}); ${write('x.a')} }`,
				`{ const x = [...Object.values(${name})].at(-1); ${write('x')} }`,
				`{ const x = Object.values(${name}).find(Boolean); ${write('x')} }`,
				`((x) => (y) => { ${write('y.a')} })(1)(${name})`,
			])
		}
		const name = pick(flat)
		const other = pick([...names.keys()])
		return pick([
			write(name),
			`delete ${name}[${at}]`,
			`Object.assign(${name}, { a: 'changed' })`,
			`Object.defineProperty(${name}, ${at}, { value: 'changed', enumerable: true })`,
			`${name}.reverse()`,
			`${name}.push('changed')`,
			`{ const x = ${name}; ${write('x')} }`,
			`{ const y = [${name}, ${other}]; ${write('y[0]')} }`,
			`{ const y = { x: ${name} }; const { x: c } = y; ${write('c')} }`,
			`((y) => { ${write('y')} })(${name})`,
			`{ const y = (x) => x; ${write(`y(${name})`)} }`,
			`for (const y of [${name}]) ${write('y')}`,
			`[${name}].forEach((y) => { ${write('y')} })`,
			`{ const y = { set(x) { ${write('x')} } }; y.set(${name}) }`,
			`{ const y = { ${name} }; y.set = (x) => { ${write('x')} }; y.set(y.${name}) }`,
			`{ const y = (x) => { ${write('x')} }; const g = y; g(${name}) }`,
			`{ const y = Object.assign; y(${name}, { a: 'changed' }) }`,
			`{ function y(x) { ${write('x')} } y(${name}) }`,
			`{ function y() { ${write('arguments[0]')} } y(${name}) }`,
			`{ const y = (z = ${name}) => { ${write('z')} }; y() }`,
			`{ const y = ({ z = ${name} }) => { ${write('z')} }; y({}) }`,
			`{ const { z = ${name} } = {}; ${write('z')} }`,
			`{ const y = []; y.push(${name}); ${write('y[0]')} }`,
			`{ const y = {}; y.z = ${name}; ${write('y.z')} }`,
			write(`Array(2).fill(${name})[0]`),
			`[${name}].reduce((z, y) => { ${write('y')}; return z }, 0)`,
			`[1].reduce((z) => { ${write('z')}; return z }, ${name})`,
			`{ let z; for (z of [${name}]) ${write('z')} }`,
			`{ let z; z = ${name}; ${write('z')} }`,
			`((...y) => { ${write('y[1]')} })({}, ${name})`,
			`((...y) => { ${write('y[0]')} })(...[${name}])`,
			`((y) => { ${write('y')} }).call(null, ${name})`,
			`new (class { constructor(x) { ${write('x')} } })(${name})`,
			`{ const y = () => ${name}; const z = y; ${write('z()')} }`,
			`{ const y = { get z() { return ${name} } }; ${write('y.z')} }`,
			`{ const y = new Map([[1, ${name}]]); ${write('y.get(1)')} }`,
			`{ const y = () => { try { return ${name} } finally {} }; ${write('y()')} }`,
			`{ const y = (0, ${name}); ${write('y')} }`,
			`{ const y = 0 || ${name}; ${write('y')} }`,
			`{ const y = [[${name}]].flat(); ${write('y[0]')} }`,
			`{ const y = [${name}].concat([{}]); ${write('y[0]')} }`,
			`[${name}, {}].sort(() => 0).map((x) => { ${write('x')} })`,
			// These leave it alone.
			`Object.values(${name}).sort()`,
			`{ const y = { ...${name} }; ${write('y')} }`,
			`{ const { a, ...y } = ${name}; ${write('y')} }`,
			`{ const y = { p: ${name}, q: {} }; ${write('y.q')} }`,
			`{ const y = [...${name}]; y.reverse() }`,
			`{ const y = [${name}, {}]; y.reverse(); ${write('y[1]')} }`,
			`{ const y = Object.assign({}, ${name}); ${write('y')} }`,
			`{ const y = Object.assign({ x: ${name} }, {}); ${write('y.x')} }`,
			`{ const ${name} = {}; ${write(name)} }`,
			`((${name}) => { ${write(name)} })({})`,
		])
	}
	return (): string => {
		const names = new Map<string, Kind>()
		const lines: string[] = []
		for (let i = 0; i < 4; i++) {
			const name = pick(NAMES)
			if (names.has(name) || name === 'stylex') continue
			const kind = pick(KINDS)
			lines.push(`const ${name} = ${expression(names, 2, kind)}`)
			names.set(name, kind)
		}
		const isObject = (kind: Kind) => /^(?:record|list|tree)$/.test(kind)
		if ([...names.values()].some(isObject) && next() < 0.4)
			lines.push(
				`try { ${change(names)} } catch { stylex.defineConsts.threw = true }`,
			)
		const read = expression(names, 4, pick(KINDS))
		lines.push(
			`export const out = stylex.defineConsts({ out: ${read} })`,
			`export const live = ${read}`,
		)
		return lines.join('\n')
	}
}

const body = (code: string): string =>
	`'use strict';${code
		.replace("import * as stylex from '@stylexjs/stylex'", '')
		.replace('export const out', 'const $out')
		.replace(
			'export const live',
			'const $live',
		)}\nreturn { out: $out.out, live: $live, threw: stylex.defineConsts.threw === true }`

/**
 * What the other engine says. Bun's gets a closure in a default parameter wrong when the function
 * declares the name it reads, so a difference counts only when Node sees it too.
 */
function inNode(pairs: readonly Pair[]): string[] {
	const { stdout } = Bun.spawnSync(
		[
			'node',
			'-e',
			`const { isDeepStrictEqual } = require('node:util')
			const __stylexFreeze = ${__stylexFreeze.toString()}
			const judge = ${judge.toString()}
			const run = (text) => { try { return new Function('stylex', text)({ defineConsts: (value) => value, __stylexFreeze }) } catch {} }
			const pairs = JSON.parse(require('node:fs').readFileSync(0, 'utf8'))
			console.log(JSON.stringify(pairs.map(([want, got]) => judge(run(want), run(got), isDeepStrictEqual))))`,
		],
		{
			stdin: Buffer.from(
				JSON.stringify(
					pairs.map((pair) => [body(pair.code), body(pair.compiled)]),
				),
			),
		},
	)
	const verdicts: unknown = JSON.parse(stdout.toString())
	return Array.isArray(verdicts) ? verdicts.map(String) : []
}

type Pair = { code: string; compiled: string }
type Outcome = { out: unknown; live: unknown; threw: boolean }

function judge(
	want: Outcome | undefined,
	got: Outcome | undefined,
	same: (a: unknown, b: unknown) => boolean,
): string {
	// The module does not run at all, and says so itself.
	if (!want) return 'broken'
	if (!got) return 'the compiled module does not run'
	if (!same(got.out, got.live)) return 'a style has what the program does not'
	if (same(got.out, want.live)) return 'same'
	return got.threw ? 'stopped' : 'the result is another one'
}

function attempt(code: string): Outcome | undefined {
	try {
		// oxlint-disable-next-line typescript/no-implied-eval, typescript/no-unsafe-type-assertion -- the generated program is the test's own
		const program = new Function('stylex', body(code)) as (
			stylex: object,
		) => Outcome
		return program({
			defineConsts: (value: unknown) => value,
			__stylexFreeze,
		})
	} catch {
		return undefined
	}
}

const shown = (value: unknown): string =>
	Bun.inspect(value, { depth: 20, compact: true })

test('gives what JavaScript gives, or refuses', async () => {
	const seed = Number(process.env['SEED'] ?? 1)
	const count = Number(process.env['COUNT'] ?? 20_000)
	const write = writer(random(seed))
	const doubtful: Pair[] = []
	let same = 0
	let stopped = 0
	for (let i = 0; i < count; i++) {
		const code = write()
		let compiled: string
		try {
			compiled = (
				await compile(`import * as stylex from '@stylexjs/stylex'\n${code}`)
			).code.replace(
				/^import \{ (\w+)(?: as (\w+))? \} from "@stylexjs\/stylex";/,
				(_, name: string, local = name) =>
					`const { ${name}: ${local} } = stylex;`,
			)
		} catch (error) {
			if (!(error instanceof StylexError)) throw error
			continue
		}
		const verdict = judge(
			attempt(code),
			attempt(compiled),
			(a, b) => shown(a) === shown(b),
		)
		if (verdict === 'same') same++
		else if (verdict === 'stopped') stopped++
		else if (verdict !== 'broken') doubtful.push({ code, compiled })
	}
	const verdicts = inNode(doubtful)
	expect(verdicts).toHaveLength(doubtful.length)
	const wrong = doubtful.flatMap(({ code }, i) =>
		/^(?:broken|same|stopped)$/.test(verdicts[i] ?? '')
			? []
			: [`${verdicts[i]}\n${code}`],
	)
	expect(wrong.slice(0, 5).join('\n\n')).toBe('')
	// Refusing everything would pass too, and so would never changing anything.
	expect(same / count).toBeGreaterThan(0.4)
	expect(stopped / count).toBeGreaterThan(0.008)
}, 60_000)
