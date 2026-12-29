// Writes src/compiler/property-table.ts from the browser: which property overrides which, and what
// a bare number means. Rerun after a Chromium upgrade: `bun scripts/generate-properties.ts`.

import { chromium } from 'playwright'

// Not in Chromium, or not yet; each is one longhand unless listed as a shorthand below.
const ELSEWHERE =
	'font-synthesis-position hanging-punctuation initial-letter-align mask-border-mode mask-border-outset mask-border-repeat mask-border-slice mask-border-source mask-border-width scroll-snap-coordinate scroll-snap-destination text-decoration-skip white-space-trim line-clamp max-lines margin-trim text-justify'
const ELSEWHERE_SHORTHANDS: Record<string, string[]> = {
	'mask-border': [
		'mask-border-mode',
		'mask-border-outset',
		'mask-border-repeat',
		'mask-border-slice',
		'mask-border-source',
		'mask-border-width',
	],
}
// Property families whose shorthands nest deeper than the four ranks. Using one is a build error.
const UNRANKED =
	/^(corner(?!-shape$|-(start|end|top|bottom)-(start|end|left|right)-shape$)|rule|row-rule|column-rule-(inset|break|visibility)|timeline-trigger|interest-delay)/

const browser = await chromium.launch({ channel: 'chromium' })
const page = await browser.newPage()
const found = await page.evaluate(() => {
	const style = document.createElement('div').style
	const names = new Set<string>()
	for (const key of Object.keys(style)) {
		const name = key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)
		if (!/^(webkit|moz|ms|epub)-/.test(name) && CSS.supports(name, 'inherit'))
			names.add(name)
	}
	return [...names].map((name) => {
		const probe = document.createElement('div').style
		probe.setProperty(name, 'inherit')
		const unit = CSS.supports(name, '2')
			? 'none'
			: CSS.supports(name, '2px')
				? 'px'
				: CSS.supports(name, '2ms')
					? 'ms'
					: 'invalid'
		return { name, longhands: [...probe], unit }
	})
})
await browser.close()

type Property = { longhands: string[]; unit: string }
const properties = new Map<string, Property>()
for (const { name, longhands, unit } of found)
	if (name !== 'all' && !UNRANKED.test(name))
		properties.set(name, { longhands, unit })
for (const name of ELSEWHERE.split(' '))
	if (!properties.has(name))
		properties.set(name, { longhands: [name], unit: 'none' })
for (const [name, longhands] of Object.entries(ELSEWHERE_SHORTHANDS))
	properties.set(name, { longhands, unit: 'none' })

/** The physical longhand a logical one writes in a horizontal, left-to-right box. */
function physical(name: string): string {
	const corner =
		/^(border|corner)-(start|end)-(start|end)-(radius|shape)$/.exec(name)
	if (corner)
		return `${corner[1]}-${corner[2] === 'start' ? 'top' : 'bottom'}-${corner[3] === 'start' ? 'left' : 'right'}-${corner[4]}`
	const swapped = name
		.replace('inset-block-start', 'top')
		.replace('inset-block-end', 'bottom')
		.replace('inset-inline-start', 'left')
		.replace('inset-inline-end', 'right')
		.replace('block-start', 'top')
		.replace('block-end', 'bottom')
		.replace('inline-start', 'left')
		.replace('inline-end', 'right')
		.replace('block-size', 'height')
		.replace('inline-size', 'width')
		.replace(/^(overflow|overscroll-behavior)-block$/, '$1-y')
		.replace(/^(overflow|overscroll-behavior)-inline$/, '$1-x')
	return properties.has(swapped) ? swapped : name
}

const twins = new Set(
	[...properties.keys()].filter((n) => physical(n) !== n).map(physical),
)
const slots = new Map(
	[...properties].map(([n, p]) => [n, new Set(p.longhands.map(physical))]),
)
const isShorthand = (name: string) => {
	const own = properties.get(name)?.longhands ?? []
	return own.length > 1
}
// Each covers a longhand the other does not (`text-wrap-mode` is the common one), so neither is the
// narrower. `whiteSpace` wins: `nowrap` truncates a text whose component asked for `textWrap: pretty`,
// and beside any other value `textWrap` keeps its balancing.
const ranks = new Map<string, number>([['text-wrap', 1]])
function rank(name: string): number {
	const known = ranks.get(name)
	if (known !== undefined) return known
	let value = 3
	if (!isShorthand(name)) value = twins.has(name) ? 4 : 3
	else {
		const own = slots.get(name) ?? new Set()
		for (const [other, theirs] of slots)
			if (
				other !== name &&
				isShorthand(other) &&
				theirs.size < own.size &&
				[...theirs].every((s) => own.has(s))
			)
				value = Math.min(value, rank(other))
		value -= 1
	}
	ranks.set(name, value)
	return value
}

const groups = new Map<string, string[]>()
for (const name of [...properties.keys()].sort()) {
	const key = `${rank(name)} ${properties.get(name)?.unit}`
	groups.set(key, [...(groups.get(key) ?? []), name])
}
const deep = [...ranks].filter(([, r]) => r < 1).map(([n]) => n)
// Authors write these through their longhands (compiler/shorthands.ts), so they need no rank.
const banned =
	/^(page-break-\w+|animation|background|border|border-(top|right|bottom|left|block|inline)(-(start|end))?)$/
if (deep.some((name) => !banned.test(name)))
	throw new Error(`shorthands nested too deep: ${deep.join(', ')}`)

const lines = [...groups]
	.sort(([a], [b]) => (a < b ? -1 : 1))
	.map(([key, names]) => {
		const [level, unit] = key.split(' ')
		return `\t[${level}, '${unit}', '${names.filter((n) => !banned.test(n)).join(' ')}'],`
	})
	.filter((line) => !line.endsWith(", ''],"))
await Bun.write(
	new URL('../src/compiler/property-table.ts', import.meta.url),
	`// Generated by scripts/generate-properties.ts from Chromium ${browser.version()}; do not edit.

/** What a bare number becomes: \`none\` keeps it, \`invalid\` means the property takes no number. */
export type NumberUnit = 'none' | 'px' | 'ms' | 'invalid'

/** Rank (1 = widest shorthand, 4 = physical longhand with a logical twin), number unit, names. */
export const PROPERTY_TABLE: readonly (readonly [rank: number, unit: NumberUnit, names: string])[] = [
${lines.join('\n')}
]
`,
)
console.log(`${properties.size} properties`, deep)
