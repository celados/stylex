import type { Rule } from './rule.ts'

import { branches, type Leaf } from './condition.ts'
import { StylexError } from './error.ts'
import { hash } from './hash.ts'
import { kebab, mergeKey, property } from './properties.ts'
import { Fallbacks } from './style.ts'
import { cssValue } from './value.ts'

/** A `stylex.types.*` value: the variable is registered, so it can be animated and is checked. */
export class Typed {
	readonly syntax: string
	readonly value: unknown
	constructor(syntax: string, value: unknown) {
		this.syntax = syntax
		this.value = value
	}
}

const SYNTAX: Record<string, string> = {
	angle: '<angle>',
	color: '<color>',
	image: '<image>',
	integer: '<integer>',
	length: '<length>',
	lengthPercentage: '<length-percentage>',
	number: '<number>',
	percentage: '<percentage>',
	resolution: '<resolution>',
	time: '<time>',
	transformFunction: '<transform-function>',
	transformList: '<transform-list>',
	url: '<url>',
}

export function typed(name: string, value: unknown): Typed {
	const syntax = Object.hasOwn(SYNTAX, name) ? SYNTAX[name] : undefined
	if (!syntax) throw new StylexError(`stylex.types.${name} does not exist.`)
	const complete = (v: unknown): unknown => {
		if (typeof v === 'number')
			return name === 'length' || name === 'lengthPercentage'
				? `${v}px`
				: name === 'percentage'
					? `${v * 100}%`
					: String(v)
		if (typeof v !== 'object' || v === null) return v
		return Object.fromEntries(
			Object.entries(v).map(([k, inner]) => [k, complete(inner)]),
		)
	}
	return new Typed(syntax, complete(value))
}

/** What `stylex.defineVars` returns: names to use in styles, and the class themes attach to. */
export class VarGroup {
	readonly className: string
	readonly vars: ReadonlyMap<string, string>
	readonly rules: readonly Rule[]
	constructor(
		className: string,
		vars: ReadonlyMap<string, string>,
		rules: readonly Rule[],
	) {
		this.className = className
		this.vars = vars
		this.rules = rules
	}
}

type Declarations = Map<
	string,
	{ order: number; atRules: string[]; css: string[] }
>

/**
 * Files each value of a variable under the at-rules it holds in and its place among the values of
 * that variable: which one wins must not depend on what another variable of the group says.
 */
function declare(name: string, value: unknown, into: Declarations): void {
	const leaves = values(name, value instanceof Typed ? value.value : value, [])
	// `sort` is stable: of equal weights the one written later stays last.
	for (const [order, leaf] of leaves
		.sort((a, b) => a.weight - b.weight)
		.entries()) {
		const atRules = leaf.path.toSorted()
		const key = [order, ...atRules].join('\0')
		const group = into.get(key) ?? { order, atRules, css: [] }
		group.css.push(`${name}:${leaf.value};`)
		into.set(key, group)
	}
}

function values(name: string, value: unknown, path: string[]): Leaf<string>[] {
	if (typeof value === 'string' || typeof value === 'number') {
		const text = String(value).trim()
		if (text === '') throw new StylexError(`${name} is empty.`)
		return [{ value: text, path, weight: 0 }]
	}
	if (
		value === null ||
		typeof value !== 'object' ||
		Array.isArray(value) ||
		value instanceof Fallbacks
	)
		throw new StylexError(
			`A variable's value must be a string, a number or { default, '@media …': … }, got ${describe(value)}.`,
		)
	if (!('default' in value))
		throw new StylexError('A conditional variable needs a `default`.')
	const branch = Object.fromEntries(Object.entries(value))
	for (const at of Object.keys(branch))
		if (at !== 'default' && !/^@(?:media|supports)\b/.test(at))
			throw new StylexError(
				`\`${at}\`: a variable can only vary by @media or @supports.`,
			)
	return branches(branch, path, (next, at) => values(name, next, at))
}

function describe(value: unknown): string {
	return value === null
		? 'null'
		: Array.isArray(value)
			? 'an array'
			: typeof value
}

const wrap = (css: string, atRules: readonly string[]): string =>
	atRules.reduce((inner, at) => `${at}{${inner}}`, css)

function valueRules(
	key: string,
	selector: string,
	declarations: Declarations,
	base: number,
): Rule[] {
	return [...declarations.values()].map(({ atRules, css, order }) => ({
		key: order ? `${key} ${order} ${atRules.join(' ')}` : key,
		css: wrap(`${selector}{${css.join('')}}`, atRules),
		priority: base + order / 1000,
		property: key,
	}))
}

const entries = (value: unknown, what: string): [string, unknown][] => {
	if (value === null || typeof value !== 'object' || Array.isArray(value))
		throw new StylexError(`${what} takes an object.`)
	return Object.entries(value)
}

export type VarOptions = {
	/** Also declare defaults on `:host`, for a sheet mounted inside shadow roots. */
	shadowRoot?: boolean
}

/** `id` names the export (package, file, name), so both builds of an app agree on the names. */
export function defineVars(
	id: string,
	raw: unknown,
	options: VarOptions,
): VarGroup {
	const className = `x${hash(id)}`
	const vars = new Map<string, string>()
	const rules: Rule[] = []
	const declarations: Declarations = new Map()
	for (const [key, value] of entries(raw, 'stylex.defineVars')) {
		const name = key.startsWith('--') ? key : `--x${hash(`${id}.${key}`)}`
		vars.set(key, name)
		if (value instanceof Typed) {
			let initial = value.value
			while (
				typeof initial === 'object' &&
				initial !== null &&
				'default' in initial
			)
				initial = initial.default
			rules.push({
				key: `@${name}`,
				css: `@property ${name}{syntax:"${value.syntax}";inherits:true;initial-value:${String(initial)}}`,
				priority: -1,
				property: '',
			})
		}
		declare(name, value, declarations)
	}
	const selector = `${options.shadowRoot ? ':root,:host' : ':root'},.${className}`
	return new VarGroup(className, vars, [
		...rules,
		...valueRules(className, selector, declarations, 0.1),
	])
}

/** A theme: its own class, plus the group's so nested default values apply again below it. */
export function createTheme(
	group: unknown,
	raw: unknown,
	emit: (rule: Rule) => void,
): string {
	if (!(group instanceof VarGroup))
		throw new StylexError(
			'stylex.createTheme takes the variables of a stylex.defineVars() first.',
		)
	const declarations: Declarations = new Map()
	const sorted = entries(raw, 'stylex.createTheme').sort(([a], [b]) =>
		a < b ? -1 : 1,
	)
	for (const [key, value] of sorted) {
		const name = group.vars.get(key)
		if (!name)
			throw new StylexError(
				`The theme sets \`${key}\`, which the variables do not define.`,
			)
		declare(name, value, declarations)
	}
	const text = JSON.stringify([group.className, [...declarations.values()]])
	const className = `x${hash(text)}`
	const selector = `.${className},.${className}:root`
	for (const rule of valueRules(className, selector, declarations, 0.5))
		emit(rule)
	return className
}

function plainDeclarations(raw: unknown, what: string): string {
	return entries(raw, what)
		.filter(([, value]) => value !== null)
		.map(([authored, value]) => {
			const key = mergeKey(authored)
			const { name } = property(key)
			const values = value instanceof Fallbacks ? value.values : [value]
			return values
				.map((v) => {
					if (typeof v !== 'string' && typeof v !== 'number')
						throw new StylexError(
							`\`${authored}\` in ${what} must be a string or a number, got ${describe(v)}.`,
						)
					return `${name}:${cssValue(key, v)};`
				})
				.join('')
		})
		.join('')
}

export function keyframes(raw: unknown, emit: (rule: Rule) => void): string {
	const frames = entries(raw, 'stylex.keyframes')
		.map(([at, frame]) => {
			if (!/^(?:from|to|[\d.]+%)(?:\s*,\s*(?:from|to|[\d.]+%))*$/.test(at))
				throw new StylexError(
					`\`${at}\` is not a keyframe (from, to or a percentage).`,
				)
			return `${at}{${plainDeclarations(frame, 'stylex.keyframes')}}`
		})
		.join('')
	const name = `x${hash(`@keyframes${frames}`)}`
	emit(outside(name, `@keyframes ${name}{${frames}}`))
	return name
}

export function positionTry(raw: unknown, emit: (rule: Rule) => void): string {
	const css = plainDeclarations(raw, 'stylex.positionTry')
	const name = `--x${hash(`@position-try${css}`)}`
	emit(outside(name, `@position-try ${name}{${css}}`))
	return name
}

const PARTS = new Set(['group', 'imagePair', 'old', 'new'])

export function viewTransitionClass(
	raw: unknown,
	emit: (rule: Rule) => void,
): string {
	const parts = entries(raw, 'stylex.viewTransitionClass').map(
		([part, styles]) => {
			if (!PARTS.has(part))
				throw new StylexError(
					`\`${part}\` is not a part of a view transition (${[...PARTS].join(', ')}).`,
				)
			return [
				kebab(part),
				plainDeclarations(styles, 'stylex.viewTransitionClass'),
			] as const
		},
	)
	const className = `x${hash(`::view-transition${JSON.stringify(parts)}`)}`
	emit({
		key: className,
		css: parts
			.map(([part, css]) => `::view-transition-${part}(*.${className}){${css}}`)
			.join(''),
		priority: 0,
		property: 'view-transition',
	})
	return className
}

function outside(key: string, css: string): Rule {
	return { key, css, priority: -1, property: '' }
}
