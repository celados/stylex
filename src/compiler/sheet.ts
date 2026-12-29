import type { Rule } from './rule.ts'

import { RANK } from './condition.ts'
import { StylexError } from './error.ts'

export type LayerOptions = {
	/** Layers that lose to StyleX, in order: a reset, prose styles. */
	before?: readonly string[]
	/** Layers that beat StyleX. */
	after?: readonly string[]
	/** Parent of StyleX's own layers. */
	name?: string
}

const LAYERS = 10
const text = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/**
 * A registered variable set by its bare name, `'--size': 20`: the module that writes it cannot
 * know the type, and a browser drops the number.
 */
function misfits(rules: Iterable<Rule>): void {
	const types = new Map<string, string>()
	const plain: (readonly [string, string])[] = []
	for (const rule of rules) {
		if (rule.registers) types.set(rule.key.slice(1), rule.registers)
		for (const [name, value] of rule.plain ?? []) plain.push([name, value])
	}
	for (const [property, value] of plain) {
		const syntax = types.get(property)
		const isFine =
			syntax === undefined ||
			syntax === '<number>' ||
			(syntax === '<integer>' && /^[+-]?\d+$/.test(value)) ||
			(syntax.startsWith('<length') && Number(value) === 0)
		if (!isFine)
			throw new StylexError(
				`\`${property}\` is registered as ${syntax}, and a style sets it to ${value.startsWith('var(') ? 'a run-time value' : `the number ${value}`} by its name. Set it through its group, \`[vars.name]\`, which knows the type.`,
			)
	}
}

/**
 * The stylesheet for a set of rules. A pure function of the set: neither the order modules were
 * compiled in nor what was compiled before shows in it. The layer names are the same in every
 * sheet, so two sheets on one page agree on what outranks what.
 */
export function renderSheet(
	rules: Iterable<Rule>,
	options: LayerOptions = {},
): string {
	const unique = new Map<string, Rule>()
	for (const rule of rules) {
		const same = unique.get(rule.key)
		if (same && same.css !== rule.css)
			throw new StylexError(
				`Two definitions of ${rule.key}:\n  ${same.css}\n  ${rule.css}\nTwo copies of one package, or a hash collision.`,
			)
		unique.set(rule.key, rule)
	}
	misfits(unique.values())
	const sorted = [...unique.values()].sort(
		(a, b) =>
			a.priority - b.priority ||
			text(a.property, b.property) ||
			text(a.css, b.css),
	)
	const name = options.name ?? 'stylex'
	const layer = (index: number) => `${name}.p${index}`
	const buckets: string[][] = Array.from({ length: LAYERS }, () => [])
	const outside: string[] = []
	for (const rule of sorted) {
		if (rule.priority < 0) outside.push(rule.css)
		else {
			const bucket = buckets[Math.floor(rule.priority / RANK)]
			if (!bucket)
				throw new StylexError(`${rule.css} nests too many pseudo-elements.`)
			bucket.push(rule.css)
		}
	}
	const order = [
		...(options.before ?? []),
		...buckets.map((_, i) => layer(i)),
		...(options.after ?? []),
	]
	return [
		`@layer ${order.join(', ')};`,
		...outside,
		...buckets.flatMap((css, i) =>
			css.length ? [`@layer ${layer(i)}{\n${css.join('\n')}\n}`] : [],
		),
		'',
	].join('\n')
}
