import {
	type Styles,
	SUPPORTED,
	TIGHT,
	type Value,
	type Vars,
	WIDE,
	WIDER,
} from './model.ts'

/** A small deterministic generator: the seed alone reproduces a failure. */
export function random(seed: number): () => number {
	let s = seed >>> 0
	return () => {
		s = (s + 0x6d_2b_79_f5) >>> 0
		let t = Math.imul(s ^ (s >>> 15), 1 | s)
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
		return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
	}
}

export const VARS: Vars = {
	ink: {
		default: 'rgb(10, 20, 30)',
		wide: 'rgb(40, 50, 60)',
		theme: 'rgb(70, 80, 90)',
	},
	step: { default: '6px', theme: '9px', themeWide: '14px' },
	plain: { default: '11px', wide: '17px' },
	late: { default: '13px', wide: '19px', last: '23px' },
	turn: { default: '14deg', theme: '28deg' },
}

const LENGTHS = [
	0,
	1,
	3,
	7,
	12,
	'1rem',
	'5px',
	'$step',
	'$plain',
	'$late',
	'calc(2px + $step)',
	2.5,
]
const COLORS = [
	'red',
	'blue',
	'rgb(1, 2, 3)',
	'#0a0b0c',
	'$ink',
	'color-mix(in srgb, $ink 40%, white)',
]
const box = (name: string): string[] => [
	name,
	`${name}Block`,
	`${name}Inline`,
	`${name}BlockStart`,
	`${name}InlineStart`,
	`${name}InlineEnd`,
	`${name}Top`,
	`${name}Bottom`,
	`${name}Left`,
]
const side = (what: string): string[] => [
	`border${what}`,
	`borderBlock${what}`,
	`borderInline${what}`,
	`borderInlineStart${what}`,
	`borderTop${what}`,
	`borderLeft${what}`,
]
/** Keys that write some of the same longhands, with values for them. */
const FAMILIES: { keys: string[]; values: (string | number)[] }[] = [
	{ keys: box('padding'), values: LENGTHS },
	{ keys: box('margin'), values: [...LENGTHS, -4, 'auto'] },
	{
		keys: [
			'inset',
			'insetBlock',
			'insetInline',
			'insetBlockStart',
			'insetInlineStart',
			'top',
			'left',
		],
		values: LENGTHS,
	},
	{ keys: side('Width'), values: [0, 1, 3, 7, '$step', '2px'] },
	{ keys: side('Color'), values: COLORS },
	{ keys: side('Style'), values: ['solid', 'dashed', 'dotted', 'none'] },
	{ keys: ['gap', 'rowGap', 'columnGap'], values: LENGTHS },
	{
		keys: ['overflow', 'overflowX', 'overflowY'],
		values: ['hidden', 'scroll', 'visible', 'clip'],
	},
	{
		keys: ['borderRadius', 'borderTopLeftRadius', 'borderStartEndRadius'],
		values: LENGTHS,
	},
	{ keys: ['width', 'inlineSize'], values: [...LENGTHS, 'auto'] },
	{ keys: ['flex', 'flexGrow', 'flexShrink', 'flexBasis'], values: [0, 1, 2] },
	{ keys: ['color'], values: COLORS },
	{ keys: ['opacity'], values: [0, 0.1, 0.55, 1] },
	{ keys: ['zIndex'], values: [1, 2, 30] },
	{ keys: ['lineHeight'], values: [1, 1.5, '20px'] },
	{ keys: ['rotate'], values: ['$turn', '3deg', 'none'] },
	{
		keys: ['transitionProperty'],
		values: ['backgroundColor', 'opacity, borderColor', 'none'],
	},
	{ keys: ['transitionDuration'], values: [0, 120, 9, '0.2s'] },
]
const SELF = [
	':hover',
	':focus',
	':focus-within',
	':focus-visible',
	':active',
	':is([data-a])',
	':is([data-b])',
	':not([data-a])',
	':first-of-type',
	':hover:not([data-a])',
	':is(:active, [data-b])',
	':is(div:hover)',
	':where([data-a])[data-b]',
	':FOCUS',
	WIDE,
	WIDER,
	TIGHT,
	SUPPORTED,
]
const AROUND = [
	'parent:hover',
	'parent:focus',
	'parent:is([data-a])',
	'before:hover',
	'before:is([data-a])',
	'after:hover',
	'after:is([data-a])',
	'beside:hover',
	'beside:is([data-a])',
	'child:hover',
	'child:is([data-a])',
]

export type Case = {
	/** What `props()` gets, in order. */
	styles: Styles[]
	/** For each style, keys whose value reaches it as an argument at run time: `color`, `::before color`. */
	dynamic: string[][]
}

export function generate(seed: number, count: number): Case[] {
	const next = random(seed)
	const pick = <T>(items: readonly T[]): T => {
		const item = items[Math.floor(next() * items.length)]
		if (item === undefined) throw new Error('nothing to pick from')
		return item
	}
	const value = (
		values: readonly (string | number)[],
		conditions: readonly string[],
		used: string[] = [],
	): Value => {
		if (used.length > 1 || next() < 0.45) return pick(values)
		const out: { [condition: string]: Value } = {}
		if (next() < 0.9) out['default'] = next() < 0.12 ? null : pick(values)
		for (let i = 0; i < 1 + Math.floor(next() * 3); i++) {
			const at = pick(conditions)
			if (!used.includes(at))
				out[at] =
					next() < 0.08 ? null : value(values, conditions, [...used, at])
		}
		// `default` may be written anywhere; the weights decide, not its place.
		if (next() < 0.2 && 'default' in out) {
			const rest = out['default'] ?? null
			delete out['default']
			out['default'] = rest
		}
		return out
	}
	const fill = (
		into: { [key: string]: Value },
		main: (typeof FAMILIES)[number],
		size: number,
		conditions: readonly string[],
	) => {
		for (let i = 0; i < size; i++) {
			const family = next() < 0.75 ? main : pick(FAMILIES)
			const key = pick(family.keys)
			delete into[key]
			into[key] = next() < 0.06 ? null : value(family.values, conditions)
		}
	}
	return Array.from({ length: count }, () => {
		const main = pick(FAMILIES)
		const pseudo = next() < 0.35 ? pick(['::before', '::after']) : undefined
		const styles = Array.from({ length: 1 + Math.floor(next() * 3) }, () => {
			const style: Styles = {}
			const own: { [key: string]: Value } = {}
			fill(own, main, 1 + Math.floor(next() * 3), [...SELF, ...AROUND])
			Object.assign(style, own)
			if (pseudo && next() < 0.7) {
				const block: { [key: string]: Value } =
					next() < 0.8 ? { content: '""' } : {}
				fill(block, main, 2, [...SELF, ...AROUND])
				style[pseudo] = block
			}
			return style
		})
		const dynamic = styles.map((style) =>
			next() < 0.3
				? Object.entries(style)
						.flatMap(([key, value]) =>
							key.startsWith('::') && value !== null
								? Object.keys(value)
										.filter((inner) => inner !== 'content')
										.map((inner) => `${key} ${inner}`)
								: [key],
						)
						.filter(() => next() < 0.6)
				: [],
		)
		return { styles, dynamic }
	})
}
