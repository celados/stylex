import type { Case } from './generate.ts'
import type { Value, Vars } from './model.ts'

import { Compiler, renderSheet, type Rule } from '../../src/compiler.ts'
import * as runtime from '../../src/stylex.ts'

/** What the page gets for one case: the class and inline variables of the compiled `props()`. */
export type Rendered = { class: string; style: Record<string, string> }
export type Program = {
	css: string
	rules: Rule[]
	folded: Rendered[]
	merged: Rendered[]
	/** Classes for the page around the cases. */
	marker: string
	near: string
	theme: string
}

const RELATIONS: Record<string, string> = {
	parent: 'ancestor',
	before: 'siblingBefore',
	after: 'siblingAfter',
	beside: 'anySibling',
	child: 'descendant',
}

/** Writes the cases as the module an author would write. */
function source(cases: readonly Case[], vars: Vars): string {
	const condition = (at: string): string => {
		const [, place = '', state] = /^([a-z]+)(:.+)$/.exec(at) ?? []
		const relation = RELATIONS[place]
		return relation
			? `[stylex.when.${relation}(${JSON.stringify(state)}${place === 'parent' ? '' : ', near'})]`
			: JSON.stringify(at)
	}
	const leaf = (value: string | number): string =>
		typeof value === 'number' || !value.includes('$')
			? JSON.stringify(value)
			: /^\$\w+$/.test(value)
				? `vars.${value.slice(1)}`
				: `\`${value.replace(/\$(\w+)/g, '${vars.$1}')}\``
	const print = (value: Value): string =>
		value === null
			? 'null'
			: typeof value === 'object'
				? `{ ${Object.entries(value)
						.map(([k, v]) => `${condition(k)}: ${print(v)}`)
						.join(', ')} }`
				: leaf(value)
	const lines = [
		`import * as stylex from '@stylexjs/stylex'`,
		`const near = stylex.defineMarker()`,
		`export const vars = stylex.defineVars({`,
		...Object.entries(vars).map(([name, v]) => {
			const text = v.last
				? `{ default: ${JSON.stringify(v.default)}, '@media (min-width: 900px)': ${JSON.stringify(v.wide)}, '@media (min-width: 640px)': ${JSON.stringify(v.last)} }`
				: v.wide
					? `{ default: ${JSON.stringify(v.default)}, '@media (min-width: 900px)': ${JSON.stringify(v.wide)} }`
					: JSON.stringify(v.default)
			return `  ${name}: ${name === 'turn' ? `stylex.types.angle(${text})` : text},`
		}),
		`})`,
		`const theme = stylex.createTheme(vars, {`,
		...Object.entries(vars).flatMap(([name, v]) =>
			v.theme === undefined
				? []
				: [
						`  ${name}: ${v.themeWide ? `{ default: ${JSON.stringify(v.theme)}, '@media (min-width: 900px)': ${JSON.stringify(v.themeWide)} }` : JSON.stringify(v.theme)},`,
					],
		),
		`})`,
	]
	const folded: string[] = []
	const merged: string[] = []
	for (const [i, { dynamic, styles }] of cases.entries()) {
		const refs: string[] = []
		lines.push(`const s${i} = stylex.create({`)
		for (const [j, style] of styles.entries()) {
			const args: string[] = []
			const member = (key: string, value: Value, block = ''): string => {
				if (key.startsWith('::') && typeof value === 'object' && value)
					return `${JSON.stringify(key)}: { ${Object.entries(value)
						.map(([k, v]) => member(k, v, `${key} `))
						.join(', ')} }`
				if (!dynamic[j]?.includes(block + key))
					return `${JSON.stringify(key)}: ${print(value)}`
				// Every leaf of a dynamic key arrives as an argument.
				const lift = (inner: Value): string => {
					if (inner !== null && typeof inner === 'object')
						return `{ ${Object.entries(inner)
							.map(([k, v]) => `${condition(k)}: ${lift(v)}`)
							.join(', ')} }`
					args.push(inner === null ? 'null' : leaf(inner))
					return `a${args.length - 1}`
				}
				return `${JSON.stringify(key)}: ${lift(value)}`
			}
			const body = Object.entries(style).map(([k, v]) => member(k, v))
			const params = args.map((_, n) => `a${n}`).join(', ')
			lines.push(
				`  k${j}: ${args.length ? `(${params}) => ` : ''}(${`{ ${body.join(', ')} }`}),`,
			)
			refs.push(`s${i}.k${j}${args.length ? `(${args.join(', ')})` : ''}`)
		}
		lines.push(`})`)
		folded.push(`stylex.props(${refs.join(', ')})`)
		merged.push(`stylex.props(...[${refs.join(', ')}, null, false])`)
	}
	lines.push(
		`export const folded = [${folded.join(', ')}]`,
		`export const merged = [${merged.join(', ')}]`,
		`export const marker = stylex.props(stylex.defaultMarker())`,
		`export const nearby = stylex.props(near)`,
		`export const themed = stylex.props(theme)`,
	)
	return lines.join('\n')
}

export async function compile(
	code: string,
	compiler: Compiler = new Compiler(),
): Promise<{ code: string; rules: Rule[] }> {
	const out = await compiler.transform(
		`${import.meta.dirname}/generated.ts`,
		code,
		() => Promise.resolve(null),
	)
	if (!out) throw new Error('nothing was compiled')
	return out
}

/** Runs compiled module text against the real runtime and returns what it exports. */
export function run(code: string): Record<string, unknown> {
	const names = [...code.matchAll(/^\s*export const (\w+)/gm)].map((m) => m[1])
	const body = code
		.replace(
			/import \{ (\w+)(?: as (\w+))? \} from "@stylexjs\/stylex";/,
			(_, name: string, local = name) =>
				`const { ${name}: ${local} } = stylex;`,
		)
		.replace(/import \* as stylex from '@stylexjs\/stylex'/, '')
		.replace(/^\s*export /gm, '')
	// oxlint-disable-next-line typescript/no-implied-eval, typescript/no-unsafe-type-assertion -- the test runs the module it just compiled
	const module = new Function(
		'stylex',
		`'use strict';${body}\nreturn { ${names.join(', ')} }`,
	) as (stylex: typeof runtime) => Record<string, unknown>
	return module(runtime)
}

function rendered(value: unknown): Rendered {
	const own = typeof value === 'object' && value !== null ? value : {}
	return {
		class: 'class' in own ? String(own.class) : '',
		style:
			'style' in own && typeof own.style === 'object' ? { ...own.style } : {},
	}
}
const list = (value: unknown): Rendered[] =>
	Array.isArray(value) ? value.map(rendered) : []

export async function build(
	cases: readonly Case[],
	vars: Vars,
): Promise<Program> {
	const { code, rules } = await compile(source(cases, vars))
	const out = run(code)
	return {
		css: renderSheet(rules),
		rules,
		folded: list(out['folded']),
		merged: list(out['merged']),
		marker: rendered(out['marker']).class,
		near: rendered(out['nearby']).class,
		theme: rendered(out['themed']).class,
	}
}
