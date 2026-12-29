import type { Rule, VariableValue } from './rule.ts'

import { branches, type Leaf } from './condition.ts'
import { StylexError } from './error.ts'
import { hash } from './hash.ts'
import { kebab, mergeKey, property, styleKey } from './properties.ts'
import { Fallbacks } from './style.ts'
import {
	Chain,
	checked,
	cssValue,
	fits,
	valuesOf,
	typedNumber,
} from './value.ts'

/** A `stylex.types.*` value: the variable is registered, so it can be animated and is checked. */
export class Typed {
	readonly type: Type
	readonly value: unknown
	constructor(type: Type, value: unknown) {
		this.type = type
		this.value = value
	}
}

export type Type = {
	syntax: string
	/** What the registration needs and no element sees: the group's rule sets the variable. */
	initial: string
	/** A number as this type writes it. */
	number?: (value: number) => string
	/** What a run-time number gets, or `INTEGER`; without one it is refused. */
	unit?: string
}
/** What the variables a definition reads are registered as, by their CSS name. */
export type VariableTypes = ReadonlyMap<string, Type>

/** The unit of a run-time number that has to be whole. */
const INTEGER = '#'

const zero = (unit: string) => (value: number) => {
	if (value !== 0)
		throw new StylexError(`${value} needs its unit (\`${unit}\`).`)
	return `0${unit}`
}
const px: Pick<Type, 'number' | 'unit'> = {
	number: (value) => `${value}px`,
	unit: 'px',
}
const TYPES: Record<string, Type> = {
	angle: {
		syntax: '<angle>',
		initial: '0deg',
		number: zero('deg'),
		unit: '0deg',
	},
	color: { syntax: '<color>', initial: '#0000' },
	image: { syntax: '<image>', initial: 'linear-gradient(#0000,#0000)' },
	integer: {
		syntax: '<integer>',
		initial: '0',
		number: (value) => {
			if (!Number.isInteger(value))
				throw new StylexError(`${value} is not an integer.`)
			return String(value)
		},
		unit: INTEGER,
	},
	length: { syntax: '<length>', initial: '0px', ...px },
	lengthPercentage: { syntax: '<length-percentage>', initial: '0px', ...px },
	number: { syntax: '<number>', initial: '0', number: String, unit: '' },
	percentage: {
		syntax: '<percentage>',
		initial: '0%',
		number: (value) => `${value * 100}%`,
		unit: '%',
	},
	resolution: { syntax: '<resolution>', initial: '1dppx' },
	time: { syntax: '<time>', initial: '0s', number: zero('s'), unit: '0s' },
	transformFunction: { syntax: '<transform-function>', initial: 'scale(1)' },
	transformList: { syntax: '<transform-list>', initial: 'scale(1)' },
	url: { syntax: '<url>', initial: 'url("")' },
}

export function typed(name: string, value: unknown): Typed {
	const type = Object.hasOwn(TYPES, name) ? TYPES[name] : undefined
	if (!type) throw new StylexError(`stylex.types.${name} does not exist.`)
	return complete(type, value)
}

function complete(type: Type, value: unknown): Typed {
	const text = (v: unknown): unknown => {
		if (typeof v === 'number') return typedNumber(type, v)
		if (typeof v === 'string' && !fits(type.syntax, v.trim()))
			throw new StylexError(`\`${v}\` is not a ${type.syntax}.`)
		const chain = chainOf(v)
		if (chain) return chain.text((last) => String(text(last)))
		if (typeof v !== 'object' || v === null || Array.isArray(v)) return v
		return Object.fromEntries(
			Object.entries(v).map(([k, inner]) => [k, text(inner)]),
		)
	}
	return new Typed(type, text(value))
}

/** What `stylex.defineVars` returns: names to use in styles, and the class themes attach to. */
export class VarGroup {
	readonly className: string
	readonly vars: ReadonlyMap<string, string>
	/** The registered types among them, which a theme's values take too. */
	readonly types: ReadonlyMap<string, Type>
	readonly rules: readonly Rule[]
	constructor(
		className: string,
		vars: ReadonlyMap<string, string>,
		types: ReadonlyMap<string, Type>,
		rules: readonly Rule[],
	) {
		this.className = className
		this.vars = vars
		this.types = types
		this.rules = rules
	}
}

type Declarations = Map<
	string,
	{
		order: number
		atRules: string[]
		css: string[]
		values: VariableValue[]
	}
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
		const group = into.get(key) ?? { order, atRules, css: [], values: [] }
		group.css.push(`${name}:${leaf.value};`)
		group.values.push(...valuesOf(name, leaf.value))
		into.set(key, group)
	}
}

/** `firstThatWorks('var(--a)', …)`, one value; real fallbacks would each need a declaration. */
const chainOf = (value: unknown): Chain | undefined => {
	const [only, ...more] = value instanceof Fallbacks ? value.values : []
	return only instanceof Chain && more.length === 0 ? only : undefined
}

function values(name: string, value: unknown, path: string[]): Leaf<string>[] {
	const chain = chainOf(value)
	if (chain) return values(name, chain.text(String), path)
	if (typeof value === 'string' || typeof value === 'number') {
		const text = String(value).trim()
		if (text === '') throw new StylexError(`${name} is empty.`)
		checked(name, text)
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
		if (at !== 'default' && !/^@(?:media|supports)\b/i.test(at))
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
	return [...declarations.values()].map(({ atRules, css, values, order }) => ({
		key: order ? `${key} ${order} ${atRules.join(' ')}` : key,
		css: wrap(`${selector}{${css.join('')}}`, atRules),
		priority: base + order / 1000,
		property: key,
		values,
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
	const types = new Map<string, Type>()
	const rules: Rule[] = []
	const declarations: Declarations = new Map()
	for (const [key, value] of entries(raw, 'stylex.defineVars')) {
		const name = key.startsWith('--') ? key : `--x${hash(`${id}.${key}`)}`
		vars.set(key, name)
		if (value instanceof Typed) {
			const { initial, syntax } = value.type
			types.set(key, value.type)
			rules.push({
				key: `@${name}`,
				css: `@property ${name}{syntax:"${syntax}";inherits:true;initial-value:${initial}}`,
				priority: -1,
				property: '',
				registers: syntax,
			})
		}
		declare(name, value, declarations)
	}
	const selector = `${options.shadowRoot ? ':root,:host' : ':root'},.${className}`
	return new VarGroup(className, vars, types, [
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
		const type = group.types.get(key)
		if (type && value instanceof Typed && value.type !== type)
			throw new StylexError(
				`The theme gives \`${key}\` a ${value.type.syntax}; the variable is a ${type.syntax}.`,
			)
		const own = value instanceof Typed ? value.value : value
		declare(name, type ? complete(type, own) : own, declarations)
	}
	const text = JSON.stringify([
		group.className,
		[...declarations.values()].map(({ values: _, ...rest }) => rest),
	])
	const className = `x${hash(text)}`
	const selector = `.${className},.${className}:root`
	for (const rule of valueRules(className, selector, declarations, 0.5))
		emit(rule)
	return className
}

function plainDeclarations(
	raw: unknown,
	what: string,
	types: VariableTypes,
	given: VariableValue[],
): string {
	return entries(raw, what)
		.map(([authored, value]) => {
			const own = styleKey(authored)
			// Looked up under its own name first: a misspelt or refused one is no better unset.
			property(own)
			if (value === null) return ''
			const key = mergeKey(own)
			const { name } = property(key)
			const type = own === authored ? undefined : types.get(own)
			const values = value instanceof Fallbacks ? value.values : [value]
			return values
				.map((v) => {
					if (
						typeof v !== 'string' &&
						typeof v !== 'number' &&
						!(v instanceof Chain)
					)
						throw new StylexError(
							`\`${authored}\` in ${what} must be a string or a number, got ${describe(v)}.`,
						)
					const css = cssValue(key, v, type)
					given.push(...valuesOf(name, css))
					return `${name}:${css};`
				})
				.join('')
		})
		.join('')
}

export function keyframes(
	raw: unknown,
	types: VariableTypes,
	emit: (rule: Rule) => void,
): string {
	const values: VariableValue[] = []
	const frames = entries(raw, 'stylex.keyframes')
		.map(([at, frame]) => {
			if (!/^(?:from|to|[\d.]+%)(?:\s*,\s*(?:from|to|[\d.]+%))*$/.test(at))
				throw new StylexError(
					`\`${at}\` is not a keyframe (from, to or a percentage).`,
				)
			return `${at}{${plainDeclarations(frame, 'stylex.keyframes', types, values)}}`
		})
		.join('')
	const name = `x${hash(`@keyframes${frames}`)}`
	emit({ ...outside(name, `@keyframes ${name}{${frames}}`), values })
	return name
}

export function positionTry(
	raw: unknown,
	types: VariableTypes,
	emit: (rule: Rule) => void,
): string {
	const values: VariableValue[] = []
	const css = plainDeclarations(raw, 'stylex.positionTry', types, values)
	const name = `--x${hash(`@position-try${css}`)}`
	emit({ ...outside(name, `@position-try ${name}{${css}}`), values })
	return name
}

const PARTS = new Set(['group', 'imagePair', 'old', 'new'])

export function viewTransitionClass(
	raw: unknown,
	types: VariableTypes,
	emit: (rule: Rule) => void,
): string {
	const values: VariableValue[] = []
	const parts = entries(raw, 'stylex.viewTransitionClass').map(
		([part, styles]) => {
			if (!PARTS.has(part))
				throw new StylexError(
					`\`${part}\` is not a part of a view transition (${[...PARTS].join(', ')}).`,
				)
			return [
				kebab(part),
				plainDeclarations(styles, 'stylex.viewTransitionClass', types, values),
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
		values,
	})
	return className
}

function outside(key: string, css: string): Rule {
	return { key, css, priority: -1, property: '' }
}
