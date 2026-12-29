/**
 * What an expression of CSS numbers comes to: `''` for a plain number, `length`, `angle*time^-1`
 * and so on, `undefined` when it depends on what only the browser knows, and `invalid` when it is
 * none: a sum of a length and a time, a unit there is not.
 */
export type Kind = string | undefined

const UNITS: [RegExp, string][] = [
	[
		/^(?:r?(?:cap|ch|em|ex|ic|lh)|[dls]?v(?:b|h|i|max|min|w)|cq(?:b|h|i|max|min|w)|cm|in|mm|pc|pt|px|q)$/,
		'length',
	],
	[/^(?:deg|grad|rad|turn)$/, 'angle'],
	[/^m?s$/, 'time'],
	[/^(?:dpcm|dpi|dppx|x)$/, 'resolution'],
	[/^$/, ''],
]
/** The mathematical functions: how many arguments, what they may be and what comes out. */
type Signature = {
	arity: readonly [least: number, most: number]
	/** Every argument is one of these; without it, whatever they are. */
	takes?: readonly string[]
	/** Without it, what the arguments are. */
	gives?: string
}
const MANY = [1, Infinity] as const
const NUMBER = { arity: [1, 1], takes: [''], gives: '' } as const
const CIRCULAR = { arity: [1, 1], takes: ['', 'angle'], gives: '' } as const
const ARC = { arity: [1, 1], takes: [''], gives: 'angle' } as const
const SIGNATURES = new Map<string, Signature>(
	Object.entries({
		'': { arity: [1, 1] },
		abs: { arity: [1, 1] },
		acos: ARC,
		asin: ARC,
		atan: ARC,
		atan2: { arity: [2, 2], gives: 'angle' },
		calc: { arity: [1, 1] },
		clamp: { arity: [3, 3] },
		cos: CIRCULAR,
		exp: NUMBER,
		hypot: { arity: MANY },
		log: { arity: [1, 2], takes: [''], gives: '' },
		max: { arity: MANY },
		min: { arity: MANY },
		mod: { arity: [2, 2] },
		pow: { arity: [2, 2], takes: [''], gives: '' },
		progress: { arity: [3, 3], gives: '' },
		rem: { arity: [2, 2] },
		round: { arity: [1, 2] },
		'sibling-count': { arity: [0, 0], gives: '' },
		'sibling-index': { arity: [0, 0], gives: '' },
		sign: { arity: [1, 1], gives: '' },
		sin: CIRCULAR,
		sqrt: NUMBER,
		tan: CIRCULAR,
	}),
)
/** Functions that can stand for a value of any type. */
export const ANY =
	/^(?:--[^(]*|attr|env|first-valid|if|inherit|random|random-item|var)\(/i
const CONSTANT = /^(?:-?infinity|e|nan|pi)$/
/** What to round to. */
const ROUNDING = /\s*(?:down|line-width|nearest|to-zero|up)\s*,/
/** A side of `clamp()` that is open. */
const OPEN = /\s*none\s*(?=[,)])/

class Invalid extends Error {}

/** `percent`: what a percentage is, if the type has any. */
export function kindOf(text: string, percent: string | undefined): Kind {
	const css = text.toLowerCase()
	let at = 0
	const take = (pattern: RegExp): RegExpExecArray | null => {
		const sticky = new RegExp(pattern, 'y')
		sticky.lastIndex = at
		const found = sticky.exec(css)
		if (found) at = sticky.lastIndex
		return found
	}

	const operand = (): Kind => {
		take(/\s+/)
		const number = take(/[+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?(%|[a-z]*)/)
		if (number) {
			const unit = number[1] ?? ''
			const kind =
				unit === '%' ? percent : UNITS.find(([units]) => units.test(unit))?.[1]
			if (kind === undefined) throw new Invalid()
			return kind
		}
		const called = take(/((?:[\w-]|[^\0-\x7f]|\\.)*)\(/)
		if (called) return call(called[1] ?? '')
		const word = take(/[\w-]+/)?.[0]
		if (word === undefined) throw new Invalid()
		if (!CONSTANT.test(word)) throw new Invalid()
		return ''
	}

	const call = (name: string): Kind => {
		const signature = SIGNATURES.get(name)
		if (!signature) {
			if (!ANY.test(`${name}(`)) throw new Invalid()
			if (/^(?:env|var)$/.test(name)) return fallback()
			skip()
			return undefined
		}
		const { arity, gives, takes } = signature
		if (name === 'round') take(ROUNDING)
		let kind: Kind
		let count = 0
		if (!take(/\s*\)/))
			for (;;) {
				if (name !== 'clamp' || !take(OPEN)) kind = same(kind, sum())
				count++
				if (take(/\s*\)/)) break
				if (!take(/\s*,/)) throw new Invalid()
			}
		if (count < arity[0] || count > arity[1]) throw new Invalid()
		if (kind !== undefined && takes && !takes.includes(kind))
			throw new Invalid()
		// A browser takes such a product here and drops it there.
		if (name !== '' && name !== 'calc' && /[*^]/.test(kind ?? ''))
			throw new Invalid()
		// The step to round to can be left out for a plain number.
		if (name === 'round' && count === 1 && kind) throw new Invalid()
		return gives ?? kind
	}

	/** What a missing variable leaves; without that, only the browser knows. */
	const fallback = (): Kind => {
		if (!take(/[^,()]*,/)) {
			skip()
			return undefined
		}
		if (take(/\s*\)/)) return undefined
		const kind = sum()
		if (!take(/\s*\)/)) throw new Invalid()
		return kind
	}

	/** To the end of a function this does not know. */
	const skip = (): void => {
		for (let depth = 1; depth > 0;) {
			const found = take(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\\.|[^]/)
			if (!found) throw new Invalid()
			if (found[0] === '(') depth++
			if (found[0] === ')') depth--
		}
	}

	const product = (): Kind => {
		let kind = operand()
		for (;;) {
			const operator = take(/\s*([*/])/)?.[1]
			if (operator === undefined) return kind
			const other = operand()
			kind =
				kind === undefined || other === undefined
					? undefined
					: multiply(kind, other, operator === '*' ? 1 : -1)
		}
	}

	const sum = (): Kind => {
		let kind = product()
		while (take(/\s+[+-](?=\s)/)) kind = same(kind, product())
		return kind
	}

	try {
		const kind = operand()
		return at === css.length ? kind : 'invalid'
	} catch (error) {
		if (error instanceof Invalid) return 'invalid'
		throw error
	}
}

function same(a: Kind, b: Kind): Kind {
	if (a !== undefined && b !== undefined && a !== b) throw new Invalid()
	return a ?? b
}

function multiply(a: string, b: string, sign: 1 | -1): string {
	const powers = new Map<string, number>()
	for (const [kind, by] of [
		[a, 1],
		[b, sign],
	] as const)
		for (const part of kind === '' ? [] : kind.split('*')) {
			const [unit = '', power = '1'] = part.split('^')
			powers.set(unit, (powers.get(unit) ?? 0) + by * Number(power))
		}
	return [...powers]
		.filter(([, power]) => power !== 0)
		.sort(([x], [y]) => (x < y ? -1 : 1))
		.map(([unit, power]) => (power === 1 ? unit : `${unit}^${power}`))
		.join('*')
}
