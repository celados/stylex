// The law, as an interpreter. It says which declarations an element ends up with in one state of
// the page, from the authored styles alone. It must not import anything from src/: a mistake
// shared with the compiler is a mistake no comparison can show. The law in prose is
// docs/language.md.

export type Value = string | number | null | { [condition: string]: Value }
export type Styles = { [key: string]: Value | { [key: string]: Value } }

/** The element, and the marked ones around it: siblings before and after it, and one inside. */
export const PLACES = ['parent', 'before', 'self', 'child', 'after'] as const
/** Which conditions hold where. */
export type State = Record<(typeof PLACES)[number], ReadonlySet<string>> & {
	wide: boolean
	/** Whether the variables' theme class is on the parent. */
	themed: boolean
}

export type Var = {
	default: string
	wide?: string
	theme?: string
	themeWide?: string
	/** Written after `wide`, under a condition that always holds. */
	last?: string
}
export type Vars = Readonly<Record<string, Var>>

export const WIDE = '@media (min-width: 900px)'
export const WIDER = '@media (min-width: 640px)'
/** The same kind of condition as `WIDER`, without the space most write. */
export const TIGHT = '@media(min-width: 320px)'
export const SUPPORTED = '@supports (display: grid)'

const WEIGHTS: Record<string, number> = {
	':is([data-a])': 40,
	':is([data-b])': 40,
	':not([data-a])': 40,
	':first-of-type': 53,
	':hover': 130,
	':focus-within': 140,
	':focus': 150,
	':focus-visible': 160,
	':active': 170,
	':hover:not([data-a])': 134,
	':is(:active, [data-b])': 170,
	':is(div:hover)': 130,
	':where([data-a])[data-b]': 44,
	':FOCUS': 150,
	[SUPPORTED]: 30,
	[WIDER]: 200,
	[TIGHT]: 200,
	[WIDE]: 200,
}

const AROUND: Record<string, number> = {
	parent: 10,
	child: 15,
	beside: 20,
	before: 30,
	after: 40,
}

function weight(condition: string): number {
	const known = WEIGHTS[condition]
	if (known !== undefined) return known
	const [, place = '', state = ''] = /^([a-z]+)(:.+)$/.exec(condition) ?? []
	const own = AROUND[place]
	if (own !== undefined) return own + (WEIGHTS[state] ?? Number.NaN) / 100
	throw new Error(`the model has no weight for ${condition}`)
}

function matches(condition: string, on: ReadonlySet<string>): boolean {
	switch (condition) {
		case ':is([data-a])':
			return on.has('a')
		case ':is([data-b])':
			return on.has('b')
		case ':not([data-a])':
			return !on.has('a')
		case ':first-of-type':
			return true
		case ':is(:active, [data-b])':
			return on.has('active') || on.has('b')
		case ':is(div:hover)':
			return on.has('hover')
		case ':where([data-a])[data-b]':
			return on.has('a') && on.has('b')
		case ':FOCUS':
			return on.has('focus')
		case ':hover:not([data-a])':
			return on.has('hover') && !on.has('a')
		default:
			return on.has(condition.slice(1))
	}
}

function holds(condition: string, state: State): boolean {
	if (condition === WIDE) return state.wide
	if (condition === WIDER || condition === TIGHT || condition === SUPPORTED)
		return true
	const [, place = '', of = ''] = /^([a-z]+)(:.+)$/.exec(condition) ?? []
	if (place === 'beside')
		return matches(of, state.before) || matches(of, state.after)
	const at = PLACES.find((one) => one === place)
	return at ? matches(of, state[at]) : matches(condition, state.self)
}

type Branch = { on: string[]; weight: number; value: string | number }

/**
 * Every branch with what it weighs: its conditions added up. A `@media` branch written after
 * another in the same object weighs no less than anything in that one.
 */
function branches(value: Value): Branch[] {
	if (value === null) return []
	if (typeof value !== 'object') return [{ on: [], weight: 0, value }]
	const all: Branch[] = []
	const media: Branch[] = []
	for (const [at, inner] of Object.entries(value)) {
		const own = branches(inner)
		if (at !== 'default')
			for (const branch of own) {
				branch.on.push(at)
				branch.weight += weight(at)
			}
		if (at.startsWith('@media')) {
			const least = Math.max(0, ...media.map((branch) => branch.weight))
			const lightest = Math.min(...own.map((branch) => branch.weight))
			if (lightest < least)
				for (const branch of own) branch.weight += least - lightest
			media.push(...own)
		}
		all.push(...own)
	}
	return all
}

/** Of the branches that hold, the heaviest; of equals, the one written last. */
function winner(value: Value, state: State): string | number | undefined {
	let best: Branch | undefined
	for (const branch of branches(value))
		if (
			branch.on.every((at) => holds(at, state)) &&
			(!best || branch.weight > best.weight - 1e-9)
		)
			best = branch
	return best?.value
}

/** One key under two names: the block axis is vertical. */
const SAME: Record<string, string> = {
	marginBlockStart: 'marginTop',
	marginBlockEnd: 'marginBottom',
	paddingBlockStart: 'paddingTop',
	paddingBlockEnd: 'paddingBottom',
	insetBlockStart: 'top',
	insetBlockEnd: 'bottom',
	blockSize: 'height',
	inlineSize: 'width',
	borderBlockStartWidth: 'borderTopWidth',
	borderBlockEndColor: 'borderBottomColor',
}

/** How much of the box a key covers: a narrower key beats a wider one, whichever came later. */
function breadth(key: string): number {
	if (
		/^(?:margin|padding|inset|borderColor|borderWidth|borderStyle)$/.test(key)
	)
		return 1
	if (
		/^(?:margin|padding|inset)(?:Block|Inline)$/.test(key) ||
		/^border(?:Block|Inline)(?:Color|Width|Style)$/.test(key) ||
		/^(?:gap|overflow|borderRadius|flex)$/.test(key)
	)
		return 2
	if (
		/^(?:margin|padding)(?:Top|Right|Bottom|Left)$/.test(key) ||
		/^(?:top|right|bottom|left|width|height|overflowX|overflowY)$/.test(key) ||
		/^border(?:Top|Right|Bottom|Left)(?:Color|Width|Style)$/.test(key) ||
		/^border(?:Top|Bottom)(?:Left|Right)Radius$/.test(key)
	)
		return 4
	return 3
}

const PX =
	/^(?:margin|padding|inset|gap|rowGap|columnGap|top|right|bottom|left|width|height|border.*(?:Width|Radius)|fontSize|flexBasis)/

function css(
	value: string | number,
	key: string,
	vars: Vars,
	state: State,
): string {
	if (typeof value === 'number')
		return PX.test(key)
			? `${value}px`
			: key.endsWith('Duration')
				? `${value}ms`
				: String(value)
	// The reference page has no variables: it gets what they stand for.
	return value.replace(/\$(\w+)/g, (_, name: string) => {
		const found = vars[name]
		if (!found) throw new Error(`the model has no variable ${name}`)
		if (state.themed && found.theme !== undefined)
			return state.wide && found.themeWide !== undefined
				? found.themeWide
				: found.theme
		if (found.last !== undefined) return found.last
		return state.wide && found.wide !== undefined ? found.wide : found.default
	})
}

/** The declarations of `props(...styles)`, narrowest last, for the element and each pseudo-element. */
export function expected(
	styles: readonly Styles[],
	vars: Vars,
	state: State,
): Record<string, [key: string, value: string][]> {
	const boxes = new Map<string, Map<string, Value>>([['', new Map()]])
	for (const style of styles)
		for (const [key, value] of Object.entries(style)) {
			const isBlock = key.startsWith('::')
			const box = isBlock ? key : ''
			const block = boxes.get(box) ?? new Map<string, Value>()
			boxes.set(box, block)
			const inner =
				isBlock && typeof value === 'object' && value !== null
					? value
					: { [key]: value }
			for (const [name, own] of Object.entries(inner)) {
				const same = SAME[name] ?? name
				block.delete(same)
				block.set(same, own)
			}
		}
	return Object.fromEntries(
		[...boxes].map(([box, block]) => [
			box,
			[...block]
				.sort(([a], [b]) => breadth(a) - breadth(b))
				.flatMap(([key, value]) => {
					const won = winner(value, state)
					return won === undefined
						? []
						: [[key, css(won, key, vars, state)] satisfies [string, string]]
				}),
		]),
	)
}
