import { StylexError } from './error.ts'
import { kebab, property } from './properties.ts'

export type Token = {
	kind: 'space' | 'string' | 'function' | 'word' | 'divider'
	text: string
}

const OPEN: Record<string, string> = { '(': ')', '[': ']', '{': '}' }

/** Splits a value into top-level tokens, refusing one whose brackets or quotes do not close. */
function tokens(value: string): Token[] {
	const out: Token[] = []
	let i = 0
	const quoted = (from: number): number => {
		const quote = value[from]
		let at = from + 1
		while (at < value.length && value[at] !== quote)
			at += value[at] === '\\' ? 2 : 1
		if (at >= value.length)
			throw new StylexError(`Unclosed string in \`${value}\`.`)
		return at + 1
	}
	const bracketed = (from: number): number => {
		const close = OPEN[value[from] ?? ''] ?? ''
		let at = from + 1
		while (at < value.length) {
			const c = value[at] ?? ''
			if (c === close) return at + 1
			if (c === '"' || c === "'") at = quoted(at)
			else if (OPEN[c]) at = bracketed(at)
			else if (c === ')' || c === ']' || c === '}') break
			else at += c === '\\' ? 2 : 1
		}
		throw new StylexError(`Unclosed \`${value[from]}\` in \`${value}\`.`)
	}
	while (i < value.length) {
		const start = i
		const c = value[i] ?? ''
		if (/\s/.test(c)) {
			while (/\s/.test(value[i] ?? '')) i++
			out.push({ kind: 'space', text: ' ' })
		} else if (c === '"' || c === "'") {
			i = quoted(i)
			out.push({ kind: 'string', text: value.slice(start, i) })
		} else if (c === ',' || c === '/') {
			i++
			out.push({ kind: 'divider', text: c })
		} else if (c === ')' || c === ']' || c === '}' || c === ';')
			throw new StylexError(`Unexpected \`${c}\` in \`${value}\`.`)
		else {
			let kind: Token['kind'] = 'word'
			while (i < value.length && !/[\s"',/)\]};]/.test(value[i] ?? '')) {
				if (OPEN[value[i] ?? '']) {
					i = bracketed(i)
					kind = 'function'
				} else i += value[i] === '\\' ? 2 : 1
			}
			out.push({ kind, text: value.slice(start, i) })
		}
	}
	return out
}

const CONTENT_KEYWORDS = new Set(
	'normal none open-quote close-quote no-open-quote no-close-quote inherit initial revert revert-layer unset'.split(
		' ',
	),
)

/** `content: 'Hi'` is text; `content: '"Hi" counter(x)'` is already CSS. */
function content(value: string): string {
	let parts: Token[] = []
	try {
		parts = tokens(value).filter(
			(t) => t.kind !== 'space' && t.kind !== 'divider',
		)
	} catch {
		// Text such as `don't` or `a)` is not CSS.
	}
	const css =
		parts.length > 0 &&
		parts.every(
			(t) =>
				t.kind === 'string' ||
				(t.kind === 'function' && /^-?[a-z]/i.test(t.text)) ||
				CONTENT_KEYWORDS.has(t.text),
		)
	if (css) return value
	const escaped = value.replace(
		/\\(?:\r\n|[\s\S])|\r\n|[\n\r\f]|["\\]/g,
		(match) => {
			if (match.length > 1 && match.startsWith('\\')) return match
			return match === '"' || match === '\\' ? `\\${match}` : '\\A '
		},
	)
	return `"${escaped}"`
}

/** Their values name properties, which authors write the way they write keys. */
export const NAMES_PROPERTIES: ReadonlySet<string> = new Set([
	'transitionProperty',
	'willChange',
])
/** Text here is quoted when compiling, which cannot be done to a value known later. */
export const QUOTED: ReadonlySet<string> = new Set([
	'content',
	'hyphenateCharacter',
])

const cache = new Map<string, string>()

/**
 * The CSS text of one authored value. Only what cannot change its meaning is rewritten (outer
 * whitespace, numbers to their unit); shortening is the minifier's job.
 */
export function cssValue(key: string, value: string | number): string {
	if (typeof value === 'number') return number(key, value)
	const id = `${key}\0${value}`
	let css = cache.get(id)
	if (css === undefined) {
		css = text(key, value)
		cache.set(id, css)
	}
	return css
}

/** The unit a bare number gets under `key`: `''` when it keeps none. */
function numberUnit(key: string): string {
	const { unit } = property(key)
	if (unit === 'invalid')
		throw new StylexError(`\`${key}\` takes no plain number.`)
	return unit === 'none' ? '' : unit
}

function number(key: string, value: number): string {
	if (!Number.isFinite(value))
		throw new StylexError(`\`${key}: ${value}\` is not a CSS number.`)
	return `${value}${numberUnit(key)}`
}

function text(key: string, value: string): string {
	const trimmed = value.trim()
	if (QUOTED.has(key)) return content(trimmed)
	if (trimmed === '')
		throw new StylexError(`\`${key}\` is empty; use null to unset it.`)
	const parts = checked(key, trimmed)
	const names = NAMES_PROPERTIES.has(key)
	return parts
		.map((t) => (names && t.kind === 'word' ? kebab(t.text) : t.text))
		.join('')
}

/** The tokens of a value that can stand in a declaration without ending or outranking it. */
export function checked(key: string, value: string): Token[] {
	const parts = tokens(value)
	const bare = (t: Token) => t.text.replace(/(["'])(?:\\.|(?!\1).)*\1/g, '')
	if (
		parts.some(
			(t, i) =>
				t.kind !== 'string' &&
				(/!\s*important/i.test(bare(t)) || (t.text === '!' && i > 0)),
		)
	)
		throw new StylexError(
			`\`${key}: ${value}\`: \`!important\` reverses the order of cascade layers, so the wrong style would win. Pass the style later instead.`,
		)
	return parts
}

/** Substituted when the element is styled, long after the declaration was accepted. */
const LATE = /\b(?:var|env|attr)\(/i
const VAR = /^var\(\s*(--[\w-]+)\s*\)$/

/**
 * `firstThatWorks(a, b, c)`: declarations in ascending preference. The browser cannot reject a
 * `var()` when it parses, so a variable falls back inside `var()` and ends the list.
 */
export function firstThatWorks(
	values: readonly (string | number)[],
): (string | number)[] {
	const late = values.findIndex(
		(v) => typeof v === 'string' && LATE.test(v) && !VAR.test(v),
	)
	if (late !== -1 && late < values.length - 1)
		throw new StylexError(
			`firstThatWorks: a browser accepts \`${values[late]}\` before it knows the variable, so nothing after it is ever used. Put the fallback inside: \`var(--x, …)\`.`,
		)
	const first = values.findIndex((v) => typeof v === 'string' && VAR.test(v))
	if (first === -1) return [...values].reverse()
	const chain: string[] = []
	let last: string | undefined
	for (const value of values.slice(first)) {
		const name = typeof value === 'string' ? VAR.exec(value)?.[1] : undefined
		if (name) chain.push(name)
		else {
			if (typeof value === 'number')
				throw new StylexError(
					`firstThatWorks: write ${value} with its unit; inside \`var()\` a number is not completed.`,
				)
			last = value
			break
		}
	}
	const unused = values[first + chain.length + (last === undefined ? 0 : 1)]
	if (unused !== undefined)
		throw new StylexError(
			`firstThatWorks: \`${unused}\` is never used: a \`var()\` has one fallback, \`${last}\`, and the browser does not check it.`,
		)
	let css = last
	for (const name of chain.reverse())
		css = css === undefined ? `var(${name})` : `var(${name}, ${css})`
	return [css ?? '', ...values.slice(0, first).reverse()]
}
