// The evaluator against JavaScript itself: whatever it gives for an expression, the engine gives
// too. It may refuse anything; it may not be wrong. The programs reuse few names on purpose, so
// parameters, locals and globals hide each other, and a constant is often changed or aliased.
import { expect, test } from 'bun:test'

import { StylexError } from '../../src/compiler.ts'
import { random } from './generate.ts'
import { compile, run } from './program.ts'

const NAMES = ['a', 'b', 'c', 'x', 'y', 'stylex', 'undefined', 'Array']
const KINDS = ['value', 'text', 'number', 'list', 'record'] as const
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
		if (kind === 'record') return record(names, depth)
		if (kind === 'list') return list(names, depth)
		if (kind === 'number')
			return `(${sub(kind)} ${pick(['+', '-', '*', '%'])} ${sub(kind)})`
		if (kind === 'text')
			return pick([
				`\`${pick(['', 'n'])}\${${sub(pick(['text', 'number']))}}\``,
				`(${sub(kind)} + ${sub(pick(['text', 'number']))})`,
				`(${sub('value')} || ${sub(kind)})`,
			])
		return next() < 0.5
			? read(names, depth)
			: `(${sub(kind)} ${pick(['??', '||', '&&'])} ${sub(kind)})`
	}
	/** Something that writes into a constant, directly or by a way round. */
	const change = (names: Names): string => {
		const name = pick([...having(names, 'record'), ...having(names, 'list')])
		const other = pick([...names.keys()])
		const at = pick([`'a'`, '0'])
		return pick([
			`${name}[${at}] = 'changed'`,
			`delete ${name}[${at}]`,
			`Object.assign(${name}, { a: 'changed' })`,
			`Object.defineProperty(${name}, ${at}, { value: 'changed', enumerable: true })`,
			`${name}.reverse()`,
			`${name}.push('changed')`,
			`{ const x = ${name}; x[${at}] = 'changed' }`,
			`{ const y = [${name}, ${other}]; y[0][${at}] = 'changed' }`,
			`{ const y = { x: ${name} }; const { x: c } = y; c[${at}] = 'changed' }`,
			`((y) => { y[${at}] = 'changed' })(${name})`,
			`{ const y = (x) => x; y(${name})[${at}] = 'changed' }`,
			`for (const y of [${name}]) y[${at}] = 'changed'`,
			`[${name}].forEach((y) => { y[${at}] = 'changed' })`,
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
		const objects =
			having(names, 'record').length + having(names, 'list').length
		if (objects > 0 && next() < 0.2)
			lines.push(`try { ${change(names)} } catch {}`)
		lines.push(
			`export const out = stylex.defineConsts({ out: ${expression(names, 4, pick(KINDS))} })`,
		)
		return lines.join('\n')
	}
}

/** What the engine makes of the program, or `undefined` when it throws. */
function native(code: string): { out: unknown } | undefined {
	const body = `'use strict';${code.replace('export const out', 'const $out')}\nreturn $out`
	try {
		// oxlint-disable-next-line typescript/no-implied-eval -- the generated program is the test's own
		const program: unknown = new Function('stylex', body)({
			defineConsts: (value: unknown) => value,
		})
		return { out: Object(program).out }
	} catch {
		return undefined
	}
}

const shown = (value: unknown): string =>
	Bun.inspect(value, { depth: 20, compact: true })

test('gives what JavaScript gives, or refuses', async () => {
	const seed = Number(process.env['SEED'] ?? 1)
	const count = Number(process.env['COUNT'] ?? 20_000)
	const next = random(seed)
	const write = writer(next)
	const wrong: string[] = []
	let same = 0
	for (let i = 0; i < count && wrong.length < 5; i++) {
		const code = write()
		let compiled: string
		try {
			compiled = (
				await compile(`import * as stylex from '@stylexjs/stylex'\n${code}`)
			).code
		} catch (error) {
			if (!(error instanceof StylexError)) throw error
			continue
		}
		const want = native(code)
		// The module does not run at all, and says so itself.
		if (!want) continue
		const line =
			compiled.split('\n').find((l) => l.startsWith('export const out')) ?? ''
		const got = Object(run(line)['out']).out
		if (shown(want.out) === shown(got)) same++
		else
			wrong.push(
				`${code}\n  JavaScript: ${shown(want.out)}\n  compiled: ${shown(got)}`,
			)
	}
	expect(wrong.join('\n\n')).toBe('')
	// Refusing everything would pass too.
	expect(same / count).toBeGreaterThan(0.4)
}, 60_000)
