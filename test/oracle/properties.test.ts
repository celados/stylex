// The ranks against the browser: for every two properties that write a common longhand, the one
// that covers more must lose, and no two may be left to the order of their class names.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type Browser, chromium } from 'playwright'

import {
	mergeKey,
	property,
	rankedProperties,
} from '../../src/compiler/properties.ts'

let browser: Browser
beforeAll(async () => {
	browser = await chromium.launch({ channel: 'chromium' })
})
afterAll(() => browser.close())

const camel = (name: string) =>
	name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())

/** Each property with the longhands it writes, logical ones as the box sides they are here. */
async function coverage(names: string[]): Promise<Map<string, Set<string>>> {
	const page = await browser.newPage()
	const found = await page.evaluate((all) => {
		// What a longhand is, seen from layout: the computed longhands that move with it.
		const canon = new Map<string, string>()
		const probe = document.createElement('div')
		document.body.append(probe)
		probe.style.cssText = 'position:absolute;border:1px solid'
		const values = [
			'7px',
			'3',
			'hidden',
			'dashed',
			'rgb(1, 2, 3)',
			'contain',
			'auto 7px',
		]
		const read = () => {
			const style = getComputedStyle(probe)
			return new Map(
				[...style].map((name) => [name, style.getPropertyValue(name)]),
			)
		}
		const base = read()
		const stem = (name: string) =>
			name
				.replace(/^inset-/, '')
				.replace(/(block|inline)-size|width$|height$/, 'size')
				.replace(/block|inline|start|end|top|bottom|left|right|-[xy]$/g, '')
				.replaceAll('-', '')
		const longhands = new Set<string>()
		const own = all.map((name) => {
			const { style } = document.createElement('div')
			style.setProperty(name, 'inherit')
			for (const longhand of style) longhands.add(longhand)
			return [name, [...style]] as const
		})
		for (const longhand of longhands) {
			if (!/block|inline|start|end/.test(longhand)) continue
			const value = values.find((v) => CSS.supports(longhand, v))
			if (!value) continue
			probe.style.setProperty(longhand, value)
			const after = read()
			const moved = [...after.keys()].filter(
				(name) => base.get(name) !== after.get(name),
			)
			probe.style.removeProperty(longhand)
			const side = moved.find(
				(name) =>
					name !== longhand &&
					stem(name) === stem(longhand) &&
					!/block|inline|start|end/.test(name) &&
					after.get(name) === after.get(longhand),
			)
			if (moved.includes(longhand) && side) canon.set(longhand, side)
		}
		return own.map(
			([name, list]) => [name, list.map((l) => canon.get(l) ?? l)] as const,
		)
	}, names)
	await page.close()
	return new Map(found.map(([name, list]) => [name, new Set(list)]))
}

test('a property that covers more always loses', async () => {
	const slots = await coverage([...rankedProperties().keys()])
	const wrong: string[] = []
	let pairs = 0
	const all = [...slots].filter(([, own]) => own.size > 0)
	for (const [i, [a, own]] of all.entries())
		for (const [b, theirs] of all.slice(i + 1)) {
			const shared = [...own].filter((slot) => theirs.has(slot)).length
			if (shared === 0 || mergeKey(camel(a)) === mergeKey(camel(b))) continue
			pairs++
			const [ra, rb] = [property(camel(a)).rank, property(camel(b)).rank]
			const ok =
				own.size === theirs.size
					? ra !== rb
					: own.size > theirs.size
						? ra < rb
						: ra > rb
			if (!ok)
				wrong.push(
					`${a} (${own.size}, rank ${ra}) and ${b} (${theirs.size}, rank ${rb}) share ${shared}`,
				)
		}
	expect(wrong).toEqual([])
	expect(pairs).toBeGreaterThan(300)
})

// Two names of one side of the box: neither covers more, so only one key lets the later one win.
test('a block-axis property is the same key as the physical one it is', async () => {
	const slots = await coverage([...rankedProperties().keys()])
	const single = [...slots].flatMap(([name, own]) => {
		const [slot, ...more] = own
		// Which side an inline one or a corner is depends on the direction.
		const turns = /inline-(?:start|end)|(?:start|end)-(?:start|end)/.test(name)
		return slot && more.length === 0 && !turns ? [[name, slot] as const] : []
	})
	const apart: string[] = []
	for (const [i, [a, slot]] of single.entries())
		for (const [b, other] of single.slice(i + 1))
			if (slot === other && mergeKey(camel(a)) !== mergeKey(camel(b)))
				apart.push(`${a} and ${b}`)
	expect(apart).toEqual([])
})
