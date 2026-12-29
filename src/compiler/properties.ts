import { StylexError } from './error.ts'
import { type NumberUnit, PROPERTY_TABLE } from './property-table.ts'

export type Property = { name: string; rank: number; unit: NumberUnit }

const table = new Map<string, Property>()
for (const [rank, unit, names] of PROPERTY_TABLE)
	for (const name of names.split(' ')) table.set(name, { name, rank, unit })

// The block axis is vertical here, so each pair is one merge key: a later `marginBlockStart`
// replaces an earlier `marginTop`. Inline properties keep their direction-dependent meaning.
const ONE_KEY: Record<string, string> = {
	blockSize: 'height',
	inlineSize: 'width',
	minBlockSize: 'minHeight',
	minInlineSize: 'minWidth',
	maxBlockSize: 'maxHeight',
	maxInlineSize: 'maxWidth',
	borderBlockStartColor: 'borderTopColor',
	borderBlockEndColor: 'borderBottomColor',
	borderBlockStartStyle: 'borderTopStyle',
	borderBlockEndStyle: 'borderBottomStyle',
	borderBlockStartWidth: 'borderTopWidth',
	borderBlockEndWidth: 'borderBottomWidth',
	containIntrinsicBlockSize: 'containIntrinsicHeight',
	containIntrinsicInlineSize: 'containIntrinsicWidth',
	marginBlockStart: 'marginTop',
	marginBlockEnd: 'marginBottom',
	overflowBlock: 'overflowY',
	overflowInline: 'overflowX',
	overscrollBehaviorBlock: 'overscrollBehaviorY',
	overscrollBehaviorInline: 'overscrollBehaviorX',
	paddingBlockStart: 'paddingTop',
	paddingBlockEnd: 'paddingBottom',
	scrollMarginBlockStart: 'scrollMarginTop',
	scrollMarginBlockEnd: 'scrollMarginBottom',
	scrollPaddingBlockStart: 'scrollPaddingTop',
	scrollPaddingBlockEnd: 'scrollPaddingBottom',
	insetBlockStart: 'top',
	insetBlockEnd: 'bottom',
	// Older names of the same property.
	gridGap: 'gap',
	gridRowGap: 'rowGap',
	gridColumnGap: 'columnGap',
	wordWrap: 'overflowWrap',
}

// These set several unrelated longhands at once, so which style wins would depend on more than the
// property's own key.
const BANNED: Record<string, string> = {
	all: 'reset the properties you mean',
	pageBreakAfter: "use breakAfter, whose `'page'` is what `'always'` was",
	pageBreakBefore: "use breakBefore, whose `'page'` is what `'always'` was",
	pageBreakInside: 'use breakInside',
	animation: 'use animationName, animationDuration, …',
	background: 'use backgroundColor, backgroundImage, …',
	border: 'use borderWidth, borderStyle and borderColor',
	borderBlock: 'use borderBlockWidth, borderBlockStyle and borderBlockColor',
	borderInline:
		'use borderInlineWidth, borderInlineStyle and borderInlineColor',
	borderTop: 'use borderTopWidth, borderTopStyle and borderTopColor',
	borderRight: 'use borderRightWidth, borderRightStyle and borderRightColor',
	borderBottom:
		'use borderBottomWidth, borderBottomStyle and borderBottomColor',
	borderLeft: 'use borderLeftWidth, borderLeftStyle and borderLeftColor',
	borderBlockStart: 'use borderTopWidth, borderTopStyle and borderTopColor',
	borderBlockEnd:
		'use borderBottomWidth, borderBottomStyle and borderBottomColor',
	borderInlineStart: 'use borderInlineStartWidth, …Style and …Color',
	borderInlineEnd: 'use borderInlineEndWidth, …Style and …Color',
}

/** `marginTop` → `margin-top`, `WebkitLineClamp` → `-webkit-line-clamp`; custom properties as is. */
export function kebab(key: string): string {
	return key.startsWith('--')
		? key
		: key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)
}

/** The key two styles share when the later one replaces the earlier one. */
export function mergeKey(key: string): string {
	return ONE_KEY[key] ?? key
}

/** `[vars.accent]: value` sets the variable itself. */
export function styleKey(key: string): string {
	return /^var\((--[^,()]+)\)$/.exec(key)?.[1] ?? key
}

const variableUnits = new Map<string, NumberUnit>()

/** What a bare number means for a variable whose type is registered. */
export function variableUnit(name: string, unit: NumberUnit | undefined): void {
	if (unit) variableUnits.set(name, unit)
	else variableUnits.delete(name)
}

const cache = new Map<string, Property>()

/** The property a style key names, or an error for one the compiler cannot place in the cascade. */
export function property(key: string): Property {
	if (key.startsWith('--'))
		return { name: key, rank: 3, unit: variableUnits.get(key) ?? 'none' }
	const known = cache.get(key)
	if (known) return known
	const found = lookup(key)
	cache.set(key, found)
	return found
}

function lookup(key: string): Property {
	const hint = Object.hasOwn(BANNED, key) ? BANNED[key] : undefined
	if (hint) throw new StylexError(`\`${key}\` is not supported: ${hint}.`)
	if (key.includes('-'))
		throw new StylexError(`\`${key}\`: write CSS properties in camelCase.`)
	const name = kebab(key)
	const prefixed = /^-(?:webkit|moz|ms)-(.+)$/.exec(name)
	if (prefixed) {
		const standard = table.get(prefixed[1] ?? '')
		return { name, rank: standard?.rank ?? 3, unit: standard?.unit ?? 'none' }
	}
	const found = table.get(name)
	if (!found)
		throw new StylexError(
			`Unknown CSS property \`${key}\`: its place among shorthands is unknown, so what it overrides would be a guess. If it is a real property, add it with scripts/generate-properties.ts.`,
		)
	return found
}

/** Every ranked property, for the test that compares the ranks with the browser's shorthands. */
export function rankedProperties(): ReadonlyMap<string, Property> {
	return table
}
