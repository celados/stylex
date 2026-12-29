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
/** Wider than any sum of conditions, so a property's rank decides before they do. */
export const RANK = 10_000
/** Past every rank a property has. */
export const PSEUDO_ELEMENT = 5 * RANK

const pseudoClass = (name: string): number => PSEUDO_CLASSES[name] ?? 40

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

const relational = new Map<string, number>()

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
	const { weight, selector } = RELATIONS[relation]
	const key = selector(`.${marker}${state}`)
	relational.set(key, weight + compoundWeight(split(state)) / 100)
	return key
}

type Part = { name: string; element: boolean; argument: string }

/** The simple selectors of a compound one: `:hover:not(.a)` → `:hover`, `:not`. */
function split(selector: string): Part[] {
	const parts: Part[] = []
	let i = 0
	while (i < selector.length) {
		const name = /^(?:::?-?[a-zA-Z][\w-]*|\[)/.exec(selector.slice(i))?.[0]
		if (!name)
			throw new StylexError(`Cannot read the selector \`${selector}\`.`)
		let end = i + name.length
		const open = end + 1
		if (name === '[' || selector[end] === '(') {
			let depth = name === '[' ? 1 : 0
			let quote = ''
			for (; end < selector.length; end++) {
				const c = selector[end] ?? ''
				if (quote) quote = c === quote ? '' : quote
				else if (c === '"' || c === "'") quote = c
				else if (c === '(' || c === '[') depth++
				else if ((c === ')' || c === ']') && --depth === 0) break
			}
			if (depth > 0)
				throw new StylexError(
					`Unclosed bracket in the selector \`${selector}\`.`,
				)
			end++
		}
		parts.push({
			name,
			element: name.startsWith('::'),
			argument: selector.slice(open, Math.max(open, end - 1)),
		})
		i = end
	}
	return parts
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
	const own = pseudoClass(name)
	if (name !== ':is' && name !== ':where') return own
	// As heavy as what it stands for, unless that describes the element's surroundings.
	return Math.max(
		own,
		...list(argument).map((one) =>
			/^[:[]/.test(one) && !/[\s>+~](?![^([]*[)\]])/.test(one)
				? compoundWeight(split(one))
				: 0,
		),
	)
}

/** The members of a selector list, split at its own commas. */
function list(text: string): string[] {
	const out: string[] = []
	let depth = 0
	let from = 0
	for (let i = 0; i <= text.length; i++) {
		const c = text[i]
		if (c === '(' || c === '[') depth++
		else if (c === ')' || c === ']') depth--
		else if ((c === ',' && depth === 0) || c === undefined) {
			out.push(text.slice(from, i).trim())
			from = i + 1
		}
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
	const text = raw.trim().replace(/\s+/g, ' ')
	let found = cache.get(text)
	if (!found) {
		found = read(text)
		cache.set(text, found)
	}
	return found
}

function read(text: string): Condition {
	if (text.startsWith('@')) {
		const name = /^@[a-z-]+/.exec(text)?.[0] ?? '@'
		const weight = AT_RULES[name]
		if (weight === undefined)
			throw new StylexError(
				`\`${text}\`: only @media, @container, @supports and @starting-style can be conditions.`,
			)
		return { kind: 'at-rule', text, weight }
	}
	const relation = relational.get(text)
	if (relation !== undefined)
		return { kind: 'pseudo-class', text, weight: relation }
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
		const name = text.split(' ', 1)[0] ?? text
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

/** Whether two conditions visibly never hold at once, so that which one wins cannot matter. */
export function exclusive(a: string, b: string): boolean {
	if (a === `:not(${b})` || b === `:not(${a})`) return true
	const attribute = /^\[([\w-]+)=(["']?)([^"'\]]*)\2\]$/
	const [x, y] = [attribute.exec(a), attribute.exec(b)]
	if (x && y) return x[1] === y[1] && x[3] !== y[3]
	if (!a.startsWith('@media') || !b.startsWith('@media')) return false
	if (/\b(?:not|or)\b|,/.test(a + b)) return false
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
			!feature?.startsWith('any-') &&
			theirs.has(feature) &&
			theirs.get(feature) !== value
		)
			return true
	return false
}
