import type { Type } from './globals.ts'
import type { VariableNumber } from './rule.ts'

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
export function cssValue(
	key: string,
	value: string | number | Chain,
	/** Of a variable that is registered. */
	type?: Type,
): string {
	if (value instanceof Chain)
		return value.text((last) => cssValue(key, last, type))
	if (typeof value === 'number')
		return type ? typedNumber(type, value) : number(key, value)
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

export function typedNumber(type: Type, value: number): string {
	if (!type.number || !Number.isFinite(value))
		throw new StylexError(`${value} is not a ${type.syntax}.`)
	return type.number(value)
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
	const bare = value.replace(/(["'])(?:\\[\s\S]|(?!\1)[^\\])*\1/g, '""')
	if (bare.includes('/*'))
		throw new StylexError(
			`\`${key}: ${value}\`: a comment has no place in a value.`,
		)
	if (/(?<!\\)(?:\\\\)*\\$/.test(bare))
		throw new StylexError(
			`\`${key}: ${value}\` ends in a backslash, which would take the next character with it.`,
		)
	if (/!\s*important/i.test(bare))
		throw new StylexError(
			`\`${key}: ${value}\`: \`!important\` reverses the order of cascade layers, so the wrong style would win. Pass the style later instead.`,
		)
	return parts
}

/** Substituted when the element is styled, long after the declaration was accepted. */
const LATE = /\b(?:var|env|attr)\(/i
const VAR = /^var\(\s*(--[\w-]+)\s*\)$/

/** `var(--a, var(--b, last))`; the last value is completed as the property's own would be. */
export class Chain {
	readonly names: readonly string[]
	readonly last: string | number | undefined
	constructor(names: readonly string[], last: string | number | undefined) {
		this.names = names
		this.last = last
	}

	/** As CSS; `complete` writes the last value the way the property it ends up in takes it. */
	text(complete: (last: string | number) => string): string {
		return this.names.reduceRight(
			(inner, name) => `var(${name}${inner && `, ${inner}`})`,
			this.last === undefined ? '' : complete(this.last),
		)
	}
}

/**
 * `firstThatWorks(a, b, c)`: declarations in ascending preference. The browser cannot reject a
 * `var()` when it parses, so a variable falls back inside `var()` and ends the list.
 */
export function firstThatWorks(
	values: readonly (string | number)[],
): (string | number | Chain)[] {
	if (values.length === 0)
		throw new StylexError('stylex.firstThatWorks takes at least one value.')
	const late = values.findIndex(
		(v) => typeof v === 'string' && LATE.test(v) && !VAR.test(v),
	)
	if (late !== -1 && late < values.length - 1)
		throw new StylexError(
			`firstThatWorks: a browser accepts \`${values[late]}\` before it knows the variable, so nothing after it is ever used. Put the fallback inside: \`var(--x, …)\`.`,
		)
	const variable = (value: string | number | undefined) =>
		typeof value === 'string' ? VAR.exec(value)?.[1] : undefined
	const first = values.findIndex((v) => variable(v) !== undefined)
	if (first === -1) return [...values].reverse()
	const names: string[] = []
	for (const value of values.slice(first)) {
		const name = variable(value)
		if (name === undefined) break
		names.push(name)
	}
	const end = first + names.length
	const last = values[end]
	if (end + 1 < values.length)
		throw new StylexError(
			`firstThatWorks: \`${values[end + 1]}\` is never used: a \`var()\` has one fallback, \`${last}\`, and the browser does not check it.`,
		)
	return [new Chain(names, last), ...values.slice(0, first).reverse()]
}

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(%|[a-z]*)$/i

/** The numbers among what a declaration may give a variable, fallbacks included. */
export function numbersOf(name: string, css: string): VariableNumber[] {
	if (!name.startsWith('--')) return []
	return css.split(`;${name}:`).flatMap((declared) => {
		let value = declared.trim()
		for (
			let inner: string | undefined = value;
			inner !== undefined;
			inner = /^var\(\s*--[\w-]+\s*,(.*)\)$/is.exec(value)?.[1]?.trim()
		)
			value = inner
		return NUMBER.test(value) ? [[name, value] as const] : []
	})
}

/** Whether a registered variable takes the value; only a number is judged. */
export function fits(syntax: string, value: string): boolean {
	const unit = NUMBER.exec(value)?.[1]?.toLowerCase()
	if (unit === undefined) return true
	switch (syntax) {
		case '<number>':
			return unit === ''
		case '<integer>':
			return /^[+-]?\d+$/.test(value)
		case '<percentage>':
			return unit === '%'
		case '<length-percentage>':
			return unit === '%' || isLength(unit, value)
		case '<length>':
			return isLength(unit, value)
		case '<angle>':
			return ANGLE.test(unit)
		case '<time>':
			return TIME.test(unit)
		case '<resolution>':
			return RESOLUTION.test(unit)
		default:
			return false
	}
}

const ANGLE = /^(?:deg|grad|rad|turn)$/
const TIME = /^m?s$/
const RESOLUTION = /^(?:dpi|dpcm|dppx|x)$/
const isLength = (unit: string, value: string): boolean =>
	unit === ''
		? Number(value) === 0
		: ![ANGLE, TIME, RESOLUTION, /%/].some((other) => other.test(unit))
