import { StylexError } from './error.ts'

// A larger weight wins: states a person causes beat structural ones, and `:active` beats
// `:hover`, whatever order the author wrote them in.
const PSEUDO_CLASSES: Record<string, number> = {
	':is': 40,
	':where': 40,
	':not': 40,
	':has': 45,
	':dir': 50,
	':lang': 51,
	':first-child': 52,
	':first-of-type': 53,
	':last-child': 54,
	':last-of-type': 55,
	':only-child': 56,
	':only-of-type': 57,
	':nth-child': 60,
	':nth-last-child': 61,
	':nth-of-type': 62,
	':nth-last-of-type': 63,
	':empty': 70,
	':link': 80,
	':any-link': 81,
	':local-link': 82,
	':target-within': 83,
	':target': 84,
	':visited': 85,
	':enabled': 91,
	':disabled': 92,
	':required': 93,
	':optional': 94,
	':read-only': 95,
	':read-write': 96,
	':placeholder-shown': 97,
	':in-range': 98,
	':out-of-range': 99,
	':default': 100,
	':checked': 101,
	':indeterminate': 101,
	':blank': 102,
	':valid': 103,
	':invalid': 104,
	':user-invalid': 105,
	':autofill': 110,
	':picture-in-picture': 120,
	':modal': 121,
	':fullscreen': 122,
	':paused': 123,
	':playing': 124,
	':current': 125,
	':past': 126,
	':future': 127,
	':hover': 130,
	':focus-within': 140,
	':focus': 150,
	':focus-visible': 160,
	':active': 170,
}
const AT_RULES: Record<string, number> = {
	'@supports': 30,
	'@media': 200,
	'@container': 300,
	// Where a transition starts from: it only shows when it beats the style it leads to.
	'@starting-style': 400,
}
/** Valid states without a place of their own: they weigh what an attribute does. */
const PLAIN_STATES = new Set(
	`active-view-transition active-view-transition-type buffering defined has-slotted heading host
	host-context interest-source interest-target muted open popover-open root scope seeking stalled
	state target-after target-before target-current user-valid volume-locked`
		.split(/\s+/)
		.map((name) => `:${name}`),
)
const ELEMENTS = new Set(
	`after backdrop before checkmark column cue cue-region details-content file-selector-button
	first-letter first-line grammar-error highlight marker part picker picker-icon placeholder
	scroll-button scroll-marker scroll-marker-group search-text selection slotted spelling-error
	target-text view-transition view-transition-group view-transition-image-pair
	view-transition-new view-transition-old`
		.split(/\s+/)
		.map((name) => `::${name}`),
)
/** Wider than any sum of conditions, so a property's rank decides before they do. */
export const RANK = 10_000
/** Past every rank a property has. */
export const PSEUDO_ELEMENT = 5 * RANK

const PLAIN = 40

export type Relation =
	| 'ancestor'
	| 'descendant'
	| 'anySibling'
	| 'siblingBefore'
	| 'siblingAfter'

// Weaker than any state of the element itself; the state looked for breaks ties between them.
const RELATIONS: Record<
	Relation,
	{ weight: number; selector: (state: string) => string }
> = {
	ancestor: { weight: 10, selector: (s) => `:where(${s} *)` },
	descendant: { weight: 15, selector: (s) => `:where(:has(${s}))` },
	anySibling: { weight: 20, selector: (s) => `:where(${s} ~ *, :has(~ ${s}))` },
	siblingBefore: { weight: 30, selector: (s) => `:where(${s} ~ *)` },
	siblingAfter: { weight: 40, selector: (s) => `:where(:has(~ ${s}))` },
}

export function isRelation(name: string): name is Relation {
	return Object.hasOwn(RELATIONS, name)
}

/** The condition key `stylex.when.<relation>(state, marker)` stands for. */
export function when(
	relation: Relation,
	state: string,
	marker: string,
): string {
	if (!/^(?::(?!:)|\[.*\]$)/.test(state))
		throw new StylexError(
			`stylex.when.${relation}: expected a pseudo-class or an attribute selector, got \`${state}\`.`,
		)
	if (
		RELATIONS[relation].selector('').includes(':has(') &&
		/:has\(/i.test(state)
	)
		throw new StylexError(
			`stylex.when.${relation}: \`${state}\` would put one \`:has()\` in another, which matches nothing.`,
		)
	split(state)
	return `:when(${relation} .${marker} ${state})`
}

/** What `when()` wrote: the marker's place, its class and the state, read back. */
const WHEN = /^:when\((\w+) (\.[\w-]+) (.*)\)$/s

/** One simple selector. A class or an id is its own name; a type (`div`) is no part at all. */
type Part = { name: string; element: boolean; argument: string }

const BRACKETS: Record<string, string> = { '(': ')', '[': ']' }

/** Where the bracket, string or single character at `from` ends. */
function skip(text: string, from: number): number {
	const c = text[from] ?? ''
	// A code point takes the space after it along: `\\32 xl` is `2xl`.
	if (c === '\\')
		return (
			from +
			(/^\\(?:[\da-f]{1,6}\s?|[\s\S])/i.exec(text.slice(from))?.[0].length ?? 1)
		)
	const close = c === '"' || c === "'" ? c : BRACKETS[c]
	if (!close) return from + 1
	let at = from + 1
	while (at < text.length && text[at] !== close)
		at = close === c ? at + (text[at] === '\\' ? 2 : 1) : skip(text, at)
	if (at >= text.length)
		throw new StylexError(`Unclosed \`${c}\` in the selector \`${text}\`.`)
	return at + 1
}

const TYPE = /^(?:(?:\*|[a-z][\w-]*)?\|)?(?:\*|[a-z][\w-]*)/i
const NAMED = /^[.#](?:[\w-]|[^\0-\x7f]|\\(?:[\da-f]{1,6}\s?|.))+/i

/** The simple selectors of a compound one: `:hover:not(.a)` → `:hover`, `:not`. */
function split(selector: string, inside = false): Part[] {
	const parts: Part[] = []
	let i = inside ? (TYPE.exec(selector)?.[0].length ?? 0) : 0
	while (i < selector.length) {
		const rest = selector.slice(i)
		const named = inside && NAMED.exec(rest)?.[0]
		if (named) {
			parts.push({ name: named, element: false, argument: '' })
			i += named.length
			continue
		}
		const name = /^(?:::?-?[a-z][\w-]*|\[)/i.exec(rest)?.[0]
		if (!name)
			throw new StylexError(`Cannot read the selector \`${selector}\`.`)
		let end = i + name.length
		const open = name === '[' ? end : end + 1
		if (name === '[') end = skip(selector, i)
		else if (selector[end] === '(') {
			end = skip(selector, end)
			if (selector.slice(open, end - 1).trim() === '')
				throw new StylexError(`\`${name}()\` has nothing in its parentheses.`)
		}
		parts.push(
			part(name.toLowerCase(), selector.slice(open, Math.max(open, end - 1))),
		)
		i = end
	}
	return parts
}

/** States whose argument is a list of selectors. */
const TAKES_SELECTORS =
	/^:(?:is|where|not|has|host|host-context|current|:slotted|:cue)$/

const NEEDS_ARGUMENT =
	/^:(?:is|where|not|has|dir|lang|state|host-context|active-view-transition-type|nth-.*|:part|:slotted|:highlight|:picker)$/

function part(name: string, argument: string): Part {
	const element = name.startsWith('::')
	if (!known(name, element))
		throw new StylexError(
			`\`${name}\` is not a pseudo-${element ? 'element' : 'class'} this compiler knows; a browser drops what it cannot read without a word.`,
		)
	const isKnown =
		name !== '[' && !/^:(?:-|:|host$|current$|heading$)/.test(name)
	const isBare = argument.trim() === ''
	if (
		isBare ? NEEDS_ARGUMENT.test(name) : isKnown && !NEEDS_ARGUMENT.test(name)
	)
		throw new StylexError(
			argument
				? `\`${name}\` takes no argument.`
				: `\`${name}()\` needs an argument.`,
		)
	const selectors = TAKES_SELECTORS.test(name)
		? argument
		: /^:nth-(?:last-)?child$/.test(name)
			? /\sof\s+(.*)$/is.exec(argument)?.[1]
			: undefined
	if (selectors) {
		const text = selectors.replace(/(["'])(?:\\.|(?!\1).)*\1/g, '""')
		if (text.includes('::'))
			throw new StylexError(
				`\`${name}(${argument})\`: a pseudo-element cannot be inside a pseudo-class.`,
			)
		if (name === ':has' && /:has\(/i.test(text))
			throw new StylexError(
				`\`${name}(${argument})\`: one \`:has()\` inside another matches nothing.`,
			)
		// Read for its mistakes: a browser drops the rule, or in `:is()` the argument.
		for (const one of list(selectors)) compounds(one, name === ':has')
	}
	return { name, element, argument }
}

/** The compound selectors of `main > div.card:hover`, each as its parts. */
function compounds(selector: string, relative = false): Part[][] {
	const out: Part[][] = []
	let rest = selector.trim()
	if (relative) rest = rest.replace(/^[>+~]\s*/, '')
	for (;;) {
		let end = 0
		while (end < rest.length && !/[\s>+~]/.test(rest[end] ?? ''))
			end = skip(rest, end)
		if (end === 0)
			throw new StylexError(`Cannot read the selector \`${selector}\`.`)
		out.push(split(rest.slice(0, end), true))
		if (end >= rest.length) return out
		rest = rest.slice(end).replace(/^\s*[>+~]?\s*/, '')
	}
}

function known(name: string, element: boolean): boolean {
	if (name === '[' || /^::?-(?:webkit|moz|ms)-/.test(name)) return true
	return element
		? ELEMENTS.has(name)
		: Object.hasOwn(PSEUDO_CLASSES, name) || PLAIN_STATES.has(name)
}

/**
 * The heaviest state decides and the rest only refine it: `:hover:not([disabled])` is a hover, so
 * it beats `:hover` and still loses to `:active`.
 */
function compoundWeight(parts: readonly Part[]): number {
	const weights = parts.filter((p) => !p.element).map(partWeight)
	const heaviest = Math.max(0, ...weights)
	return heaviest + (weights.reduce((a, b) => a + b, 0) - heaviest) / 10
}

function partWeight({ argument, name }: Part): number {
	const own = PSEUDO_CLASSES[name] ?? PLAIN
	if (name !== ':is' && name !== ':where') return own
	return Math.max(own, ...list(argument).map(argumentWeight))
}

/** As heavy as what it stands for, unless that describes the element's surroundings. */
function argumentWeight(selector: string): number {
	const [only, ...others] = compounds(selector)
	return only && others.length === 0 ? compoundWeight(only) : 0
}

/** The members of a selector list, split at its own commas. */
function list(text: string): string[] {
	const out: string[] = []
	let from = 0
	for (let i = 0; i <= text.length; i = i < text.length ? skip(text, i) : i + 1)
		if (i === text.length || text[i] === ',') {
			out.push(text.slice(from, i).trim())
			from = i + 1
		}
	return out
}

export type Condition =
	| { kind: 'at-rule'; text: string; weight: number }
	| { kind: 'pseudo-class'; text: string; weight: number }
	| { kind: 'pseudo-element'; text: string; weight: number }

const cache = new Map<string, Condition>()

export function isCondition(key: string): boolean {
	return key.startsWith(':') || key.startsWith('@') || key.startsWith('[')
}

export function condition(raw: string): Condition {
	// Outside strings, white space only separates; the one that ends an escape is part of it.
	const text = raw
		.trim()
		.replace(
			/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\\[\da-f]{1,6} |\\[^\s])|\s+/gi,
			(_, kept) => (typeof kept === 'string' ? kept : ' '),
		)
	let found = cache.get(text)
	if (!found) {
		found = read(text)
		cache.set(text, found)
	}
	return found
}

/** Refuses an at-rule whose text would not end where it is written. */
function balanced(text: string): void {
	for (let i = 0; i < text.length; i = skip(text, i))
		if (/[{};)\]]/.test(text[i] ?? '') || text.startsWith('/*', i))
			throw new StylexError(`Unexpected \`${text[i]}\` in \`${text}\`.`)
}

const atRule = (text: string): string =>
	/^@[\w-]+/.exec(text)?.[0].toLowerCase() ?? '@'

function read(text: string): Condition {
	if (text.startsWith('@')) {
		const weight = AT_RULES[atRule(text)]
		if (weight === undefined)
			throw new StylexError(
				`\`${text}\`: only @media, @container, @supports and @starting-style can be conditions.`,
			)
		balanced(text)
		return { kind: 'at-rule', text, weight }
	}
	const [, relation = '', marker = '', state = ''] = WHEN.exec(text) ?? []
	if (isRelation(relation)) {
		const { selector, weight } = RELATIONS[relation]
		return {
			kind: 'pseudo-class',
			text: selector(marker + state),
			weight: weight + compoundWeight(split(state)) / 100,
		}
	}
	const parts = split(text)
	const elements = parts.filter((p) => p.element).length
	if (elements > 0 && !parts.at(-1)?.element && !parts[0]?.element)
		throw new StylexError(`\`${text}\`: a pseudo-element comes last.`)
	const weight = elements * PSEUDO_ELEMENT + compoundWeight(parts)
	return {
		kind: elements > 0 ? 'pseudo-element' : 'pseudo-class',
		text,
		weight,
	}
}

/** One value of a conditional one, and the conditions it is under. */
export type Leaf<Value> = { value: Value; path: string[]; weight: number }

/**
 * The branches of `{ default, '<condition>': … }` in the order written, each as heavy as its
 * conditions together. An at-rule's branch is also at least as heavy as those of the same at-rule
 * written before it in one object: the last `@media` that holds decides, whatever the earlier ones
 * have inside.
 */
export function branches<Value>(
	value: Readonly<Record<string, unknown>>,
	path: string[],
	inner: (value: unknown, path: string[]) => Leaf<Value>[],
): Leaf<Value>[] {
	const heaviest = new Map<string, number>()
	return Object.entries(value).flatMap(([at, next]) => {
		if (at === 'default') return inner(next, path)
		const { kind, text, weight } = condition(at)
		let leaves = inner(next, [...path, at]).map((leaf) => ({
			...leaf,
			weight: leaf.weight + weight,
		}))
		if (kind !== 'at-rule' || leaves.length === 0) return leaves
		const name = atRule(text)
		const missing =
			(heaviest.get(name) ?? 0) - Math.min(...leaves.map((l) => l.weight))
		if (missing > 0)
			leaves = leaves.map((leaf) => ({
				...leaf,
				weight: leaf.weight + missing,
			}))
		heaviest.set(name, Math.max(...leaves.map((l) => l.weight)))
		return leaves
	})
}

/** Media features with one value at a time; a wide-gamut screen, say, matches several. */
const ONE_VALUE =
	/^(?:prefers-[a-z-]+|forced-colors|inverted-colors|orientation|hover|pointer|display-mode|scripting|update)$/

/** A query that holds only when each of its features does. */
const ALL_OF =
	/^@media (?:(?:only )?(?:all|print|screen) and )?\([^()]*\)(?: and \([^()]*\))*$/

/** Whether two conditions visibly never hold at once, so that which one wins cannot matter. */
export function exclusive(a: string, b: string): boolean {
	if (a === `:not(${b})` || b === `:not(${a})`) return true
	const attribute =
		/^\[\s*([\w-]+)\s*=\s*(?:"([^"\\]*)"|'([^'\\]*)'|([\w-]+))\s*\]$/
	const [x, y] = [attribute.exec(a), attribute.exec(b)]
	// HTML compares the values of some attributes (`type`) without regard to case.
	const name = (m: RegExpExecArray) => m[1]?.toLowerCase()
	const value = (m: RegExpExecArray) => (m[2] ?? m[3] ?? m[4])?.toLowerCase()
	if (x && y) return name(x) === name(y) && value(x) !== value(y)
	if (!ALL_OF.test(a) || !ALL_OF.test(b)) return false
	const features = (text: string) =>
		new Map(
			[...text.matchAll(/\(\s*([a-z-]+)\s*:\s*([a-z-]+)\s*\)/g)].map((m) => [
				m[1],
				m[2],
			]),
		)
	const theirs = features(b)
	for (const [feature, value] of features(a))
		if (
			feature !== undefined &&
			ONE_VALUE.test(feature) &&
			theirs.has(feature) &&
			theirs.get(feature) !== value
		)
			return true
	return false
}

/** Whether a selector is one `:where()` and nothing else, so it has no specificity already. */
export function isWhere(text: string): boolean {
	return (
		text.startsWith(':where(') && skip(text, ':where'.length) === text.length
	)
}
