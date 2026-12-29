import type { Type, VariableTypes } from './globals.ts'
import type { Rule } from './rule.ts'

import {
	branches,
	type Condition,
	condition,
	exclusive,
	isCondition,
	isWhere,
	type Leaf,
	PSEUDO_ELEMENT,
	RANK,
} from './condition.ts'
import { StylexError } from './error.ts'
import { hash } from './hash.ts'
import { mergeKey, property, styleKey } from './properties.ts'
import {
	type Chain,
	cssValue,
	NAMES_PROPERTIES,
	valuesOf,
	QUOTED,
} from './value.ts'

/** Declarations in ascending preference, from `stylex.firstThatWorks`. */
export class Fallbacks {
	readonly values: readonly (string | number | Chain)[]
	constructor(values: readonly (string | number | Chain)[]) {
		this.values = values
	}
}

/** A value only the running program knows; `index` finds its expression. */
export class Dynamic {
	readonly index: number
	constructor(index: number) {
		this.index = index
	}
}

export type StyleValue =
	| string
	| number
	| null
	| Fallbacks
	| Dynamic
	| { readonly [condition: string]: StyleValue }
export type RawStyle = { readonly [key: string]: StyleValue }

/** One class. `dynamic` names the runtime value whose absence drops it. */
export type Atom = {
	className: string
	dynamic?: { index: number; variable: string; unit: string }
}
/** Merge key → its classes; an empty list unsets what earlier styles set. */
export type Style = Map<string, Atom[]>

type Leaves = Leaf<string | number | Fallbacks | Dynamic>[]
type Placed = {
	css: string
	weight: number
	conditions: Condition[]
	order: number
	/** Written by a dynamic style that does not know the variable's type. */
	isUntyped: boolean
}

/** The unit slot of a value that names properties; the runtime writes them as CSS does. */
const PROPERTY_NAMES = '-'
/** Before the unit of a registered variable, whose value the browser checks. */
const TYPED = '='
/** The unit slot of what takes no number. */
const NO_NUMBER = '!'

function slotUnit(key: string, type: Type | undefined): string {
	if (type) return `${TYPED}${type.unit ?? NO_NUMBER}`
	if (NAMES_PROPERTIES.has(key)) return PROPERTY_NAMES
	const { unit } = property(key)
	return unit === 'invalid' ? NO_NUMBER : unit === 'none' ? '' : unit
}

/** Compiles one namespace of `stylex.create`, handing each rule it needs to `emit`. */
export function compileStyle(
	raw: RawStyle,
	types: VariableTypes,
	emit: (rule: Rule) => void,
): Style {
	const style: Style = new Map()
	block(raw, [], '', style, types, emit)
	return style
}

function block(
	raw: RawStyle,
	path: string[],
	prefix: string,
	style: Style,
	types: VariableTypes,
	emit: (rule: Rule) => void,
): void {
	for (const [authored, value] of Object.entries(raw)) {
		const key = styleKey(authored)
		if (isCondition(key)) {
			if (condition(key).kind !== 'pseudo-element')
				throw new StylexError(
					`\`${key}\` holds a block of styles; write the condition inside each property: { color: { default: …, '${key}': … } }.`,
				)
			if (
				value === null ||
				typeof value !== 'object' ||
				value instanceof Fallbacks ||
				value instanceof Dynamic
			)
				throw new StylexError(`\`${key}\` must be an object of styles.`)
			block(value, [...path, key], `${prefix}${key}_`, style, types, emit)
			continue
		}
		// Before its value is looked at: a misspelt or refused property is no better unset.
		property(key)
		const name = mergeKey(key)
		// Named through its group, `[vars.size]`, a variable takes values of its type.
		const type = key === authored ? undefined : types.get(key)
		const leaves = collect(key, value, path)
		const outer = path.reduce((sum, at) => sum + condition(at).weight, 0)
		const mergedKey = prefix + name
		// The later spelling of one key wins, in its place, as in an object literal.
		style.delete(mergedKey)
		style.set(mergedKey, atoms(name, leaves, outer, type, emit))
	}
}

function collect(key: string, value: unknown, path: string[]): Leaves {
	if (value === null) return []
	if (
		typeof value === 'string' ||
		typeof value === 'number' ||
		value instanceof Fallbacks ||
		value instanceof Dynamic
	)
		return [{ value, path, weight: 0 }]
	if (typeof value !== 'object')
		throw new StylexError(
			`\`${key}\` is ${String(value)}; use null to unset it.`,
		)
	if (Array.isArray(value))
		throw new StylexError(
			`\`${key}\` is an array; use stylex.firstThatWorks() for fallbacks.`,
		)
	const branch = Object.fromEntries(Object.entries(value))
	for (const at of Object.keys(branch))
		if (at !== 'default' && !isCondition(at))
			throw new StylexError(
				`\`${at}\` inside \`${key}\` is not a condition (default, a :pseudo-class, @media, @container or @supports).`,
			)
	return branches(branch, path, (next, at) => collect(key, next, at))
}

function atoms(
	key: string,
	leaves: Leaves,
	outer: number,
	type: Type | undefined,
	emit: (rule: Rule) => void,
): Atom[] {
	const out: Atom[] = []
	const placed: Placed[] = []
	for (const { path, value, weight: own } of leaves) {
		let css: string
		let dynamic: Atom['dynamic']
		if (value instanceof Dynamic) {
			if (QUOTED.has(key))
				throw new StylexError(
					`\`${key}\` cannot depend on a parameter; read it from an attribute with attr().`,
				)
			const variable = `--x-${path.length || type ? hash([type?.syntax, ...path, key].join('_')) : key}`
			css = `var(${variable})`
			dynamic = { index: value.index, variable, unit: slotUnit(key, type) }
			// A pseudo-element reads the variable off its element, so there it has to inherit.
			const inherits = path.some(
				(at) => condition(at).kind === 'pseudo-element',
			)
			emit({
				key: variable,
				css: `@property ${variable}{syntax:"*";inherits:${inherits}}`,
				priority: -1,
				property: '',
			})
		} else if (value instanceof Fallbacks)
			css = value.values
				.map((v) => cssValue(key, v, type))
				.join(`;${property(key).name}:`)
		else css = cssValue(key, value, type)
		const conditions = path.map(condition)
		const weight = outer + own
		const isUntyped = dynamic !== undefined && !type && key.startsWith('--')
		const place: Placed = { css, weight, conditions, order: 0, isUntyped }
		for (const earlier of placed)
			if (ties(earlier, place))
				place.order = Math.max(place.order, earlier.order + 1)
		placed.push(place)
		const className = atom(key, place, emit)
		if (out.some((a) => a.className === className)) continue
		out.push(dynamic ? { className, dynamic } : { className })
	}
	return out
}

/**
 * Two branches that rank the same, can hold together and set different values. The one written
 * later has to win, so its rule goes after the other's.
 */
function ties(a: Placed, b: Placed): boolean {
	return (
		Math.abs(a.weight - b.weight) < 1e-6 &&
		a.css !== b.css &&
		!a.conditions.some((c) =>
			b.conditions.some((d) => exclusive(c.text, d.text)),
		)
	)
}

const byText = (a: Condition, b: Condition): number =>
	a.text < b.text ? -1 : a.text > b.text ? 1 : 0

const compiled = new Map<string, Rule>()

function atom(key: string, place: Placed, emit: (rule: Rule) => void): string {
	const { conditions, css, isUntyped, order, weight } = place
	const { name, rank } = property(key)
	const classes = conditions
		.filter((c) => c.kind === 'pseudo-class')
		.sort(byText)
	const elements = conditions.filter((c) => c.kind === 'pseudo-element')
	const atRules = conditions.filter((c) => c.kind === 'at-rule').sort(byText)
	const id = [
		`${name}:${css}`,
		weight,
		order,
		...[...elements, ...classes, ...atRules].map((c) => c.text),
	].join('|')
	let rule = compiled.get(id)
	if (!rule) {
		const className = `x${hash(id)}`
		// `:where()` keeps every rule at one class of specificity: order alone decides.
		const state = classes.map((c) =>
			isWhere(c.text) ? c.text : `:where(${c.text})`,
		)
		const selector = `.${className}${state.join('')}${elements.map((c) => c.text).join('')}`
		if (weight >= elements.length * PSEUDO_ELEMENT + RANK || order >= 90)
			throw new StylexError(`\`${key}\`: too many conditions at once.`)
		rule = {
			key: className,
			css: atRules.reduce(
				(inner, at) => `${at.text}{${inner}}`,
				`${selector}{${name}:${css}}`,
			),
			priority: rank * RANK + weight + order / 10_000,
			property: name,
			values: isUntyped ? [[name, undefined]] : valuesOf(name, css),
		}
		compiled.set(id, rule)
	}
	emit(rule)
	return rule.key
}
