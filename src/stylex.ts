import type {
	CompiledStyles,
	InlineStyles,
	Keyframes,
	MapNamespace,
	PositionTry,
	StyleX$Create,
	StyleX$CreateTheme,
	StyleX$DefineConsts,
	StyleX$DefineMarker,
	StyleX$DefineVars,
	StyleX$When,
	StyleXArray,
	ViewTransitionClass,
} from './types/stylex.ts'
import type { ValueWithDefault } from './types/values.ts'
import type * as Types from './types/vars.ts'

import { merge, type Merged } from './merge.ts'

export type {
	CompiledStyles,
	CSSProperties,
	InlineStyles,
	Keyframes,
	MapNamespace,
	MapNamespaces,
	PositionTry,
	StaticStyles,
	StaticStylesWithout,
	StyleXArray,
	StyleXClassNameFor,
	StyleXStyles,
	StyleXStylesWithout,
	StyleXVar,
	Theme,
	VarGroup,
	ViewTransitionClass,
} from './types/stylex.ts'
export type { Types }

const compiled = (name: string): never => {
	throw new Error(
		`stylex.${name}() reached the browser uncompiled. Add the plugin from \`@stylexjs/stylex/vite\` before the framework's.`,
	)
}

export const create: StyleX$Create = () => compiled('create')
export const createTheme: StyleX$CreateTheme = () => compiled('createTheme')
export const defineConsts: StyleX$DefineConsts = () => compiled('defineConsts')
export const defineVars: StyleX$DefineVars = () => compiled('defineVars')
export const defineMarker: StyleX$DefineMarker = () => compiled('defineMarker')
export const defaultMarker: () => MapNamespace<
	Readonly<{ marker: 'default-marker' }>
> = () => compiled('defaultMarker')
/** The first value the browser understands; a `var()` counts as understood once it is defined. */
export const firstThatWorks: <T extends string | number>(
	...values: readonly T[]
) => readonly T[] = () => compiled('firstThatWorks')
/** Defines an animation and returns its name. */
export const keyframes: (frames: Keyframes) => string = () =>
	compiled('keyframes')
export const positionTry: (styles: PositionTry) => string = () =>
	compiled('positionTry')
export const viewTransitionClass: (
	styles: ViewTransitionClass,
) => string = () => compiled('viewTransitionClass')

export const when: StyleX$When = {
	ancestor: () => compiled('when.ancestor'),
	descendant: () => compiled('when.descendant'),
	anySibling: () => compiled('when.anySibling'),
	siblingBefore: () => compiled('when.siblingBefore'),
	siblingAfter: () => compiled('when.siblingAfter'),
}

type Typed<Input extends string | number, Output> = (
	value: ValueWithDefault<Input>,
) => Output

/** Registers a variable's type, so the browser can animate it and rejects anything else. */
export const types: {
	angle: Typed<string | 0, Types.Angle<string | 0>>
	color: Typed<string, Types.Color<string>>
	image: Typed<string, Types.Image<string>>
	integer: Typed<number, Types.Integer<number>>
	length: Typed<number | string, Types.Length<number | string>>
	lengthPercentage: Typed<
		number | string,
		Types.LengthPercentage<number | string>
	>
	number: Typed<number, Types.Num<number>>
	percentage: Typed<number | string, Types.Percentage<number | string>>
	resolution: Typed<string, Types.Resolution<string>>
	time: Typed<string | 0, Types.Time<string | 0>>
	transformFunction: Typed<string, Types.TransformFunction<string>>
	transformList: Typed<string, Types.TransformList<string>>
	url: Typed<string, Types.Url<string>>
} = {
	angle: () => compiled('types.angle'),
	color: () => compiled('types.color'),
	image: () => compiled('types.image'),
	integer: () => compiled('types.integer'),
	length: () => compiled('types.length'),
	lengthPercentage: () => compiled('types.lengthPercentage'),
	number: () => compiled('types.number'),
	percentage: () => compiled('types.percentage'),
	resolution: () => compiled('types.resolution'),
	time: () => compiled('types.time'),
	transformFunction: () => compiled('types.transformFunction'),
	transformList: () => compiled('types.transformList'),
	url: () => compiled('types.url'),
}

/** What to spread on an element. A part that is empty is left out, so a spread never clears one. */
export type Props = Merged

type StyleArgument = StyleXArray<
	| CompiledStyles
	| boolean
	| null
	| undefined
	| readonly [CompiledStyles, InlineStyles]
>

/** Merges styles, property by property: the last one that sets a property decides it. */
export function props(...styles: readonly StyleArgument[]): Props {
	return merge(styles)
}

const kebab = (name: string): string =>
	name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)

type Slot = readonly [
	key: string,
	className: string,
	variable: string,
	index: number,
	unit: string,
]

/**
 * What the compiler puts around a constant that styles read: a write that would make the running
 * program differ from its styles throws where it happens.
 */
export function __stylexFreeze<T>(value: T): T {
	if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
		Object.freeze(value)
		for (const inner of Object.values(value)) __stylexFreeze(inner)
	}
	return value
}

/** A number the way its property takes it, if it takes one like it. */
function numberText(value: number, unit: string): string | undefined {
	if (!Number.isFinite(value) || unit === '!') return undefined
	if (unit === '%') return `${value * 100}%`
	if (unit === '#') return Number.isInteger(value) ? `${value}` : undefined
	// Only zero is the same in every unit.
	if (unit.startsWith('0')) return value === 0 ? unit : undefined
	return unit === '-' ? `${value}` : `${value}${unit}`
}

/** A registered variable drops a string of digits that lacks its unit. */
function isTypedText(text: string, unit: string): boolean {
	if (!/^\s*[+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?\s*$/i.test(text)) return true
	if (unit === '#') return /^\s*[+-]?\d+\s*$/.test(text)
	return unit === '' || (unit === 'px' && Number(text) === 0)
}

/**
 * What a compiled dynamic style calls. `values` holds each authored expression, already evaluated
 * once; an absent one declares nothing, like a `null` written in a style.
 */
export function __stylexDynamic(
	base: Readonly<Record<string, string | null | true>>,
	slots: readonly Slot[],
	values: readonly unknown[],
): readonly [Record<string, string | null | true>, Record<string, string>] {
	const styles = { ...base }
	const variables: Record<string, string> = {}
	for (const [key, className, variable, index, slot] of slots) {
		const value = values[index]
		if (value === null || value === undefined || value === false) continue
		const known = styles[key]
		styles[key] =
			typeof known === 'string' ? `${known} ${className}` : className
		const isTyped = slot.startsWith('=')
		const unit = isTyped ? slot.slice(1) : slot
		const text =
			typeof value === 'number' ? numberText(value, unit) : String(value)
		if (text === undefined || (isTyped && !isTypedText(text, unit)))
			throw new Error(`stylex: \`${key}: ${text ?? value}\` is not CSS.`)
		// It would act on the variable that carries the value, not on the property.
		if (/^\s*(?:inherit|initial|revert(?:-layer)?|unset)\s*$/i.test(text))
			throw new Error(
				`stylex: \`${key}: ${text}\` cannot be a run-time value; write it in a static style and choose between the two.`,
			)
		variables[variable] =
			unit === '-'
				? // A lookbehind would keep Safari before 16.4 from reading the module at all.
					text.replace(
						/(^|[^\w-])([a-z]\w*)/g,
						(_, before: string, word: string) => before + kebab(word),
					)
				: text
	}
	return [styles, variables]
}
