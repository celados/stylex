// What only shows on the way: names that lead to definitions outside the rule itself.
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type Browser, chromium } from 'playwright'

import { renderSheet } from '../../src/compiler.ts'
import { compile, run } from './program.ts'

let browser: Browser
beforeAll(async () => {
	browser = await chromium.launch({ channel: 'chromium' })
})
afterAll(() => browser.close())

async function page(code: string) {
	const { code: out, rules } = await compile(
		`import * as stylex from '@stylexjs/stylex'\n${code}`,
	)
	const opened = await browser.newPage()
	const box: unknown = run(out)['box']
	const name = String(Object(box).class)
	const style = Object.entries<string>(Object(Object(box).style))
		.map(([key, value]) => `${key}:${value}`)
		.join(';')
	await opened.setContent(
		`<!doctype html><style>${renderSheet(rules)}</style><div id=box class="${name}" style="${style}">x</div>`,
	)
	return opened
}

// Astra 4.2: without its registration the variable jumps, and both ends still look right.
test('a typed variable and its keyframes are interpolated', async () => {
	const opened = await page(`
		export const vars = stylex.defineVars({ turn: stylex.types.angle('14deg') })
		const spin = stylex.keyframes({ to: { [vars.turn]: '94deg' } })
		const s = stylex.create({ box: {
			rotate: vars.turn,
			animationName: spin, animationDuration: '1s', animationTimingFunction: 'linear', animationFillMode: 'both',
		} })
		export const box = stylex.props(s.box)
	`)
	const seen = await opened.locator('#box').evaluate((node) =>
		[0, 250, 1000].map((time) => {
			for (const animation of node.getAnimations()) {
				animation.pause()
				animation.currentTime = time
			}
			return getComputedStyle(node).rotate
		}),
	)
	expect(seen).toEqual(['14deg', '34deg', '94deg'])
	await opened.close()
})

// Astra 4.1: the reachable area of a control lives in a pseudo-element no element lists.
test('a pseudo-element extends what a click hits', async () => {
	const opened = await page(`
		const s = stylex.create({ box: {
			position: 'absolute', left: 50, top: 50, width: 24, height: 24,
			'::after': { content: '', position: 'absolute', inset: -10 },
		} })
		export const box = stylex.props(s.box)
	`)
	const hit = await opened.evaluate(() =>
		[43, 35].map((x) => document.elementFromPoint(x, 62)?.id),
	)
	expect(hit).toEqual(['box', ''])
	await opened.close()
})

test('`@starting-style` gives an element its entry', async () => {
	const opened = await page(`
		const s = stylex.create({ box: {
			opacity: { default: 1, '@starting-style': 0 },
			transitionProperty: 'opacity', transitionDuration: '1s', transitionTimingFunction: 'linear',
		} })
		export const box = stylex.props(s.box)
	`)
	const middle = await opened.locator('#box').evaluate((node) => {
		node.replaceWith(node.cloneNode(true))
		const fresh = document.querySelector('#box')
		if (!fresh) return undefined
		void getComputedStyle(fresh).opacity
		for (const animation of fresh.getAnimations()) {
			animation.pause()
			animation.currentTime = 250
		}
		return getComputedStyle(fresh).opacity
	})
	expect(middle).toBe('0.25')
	await opened.close()
})

// A registration with an initial value the browser cannot read at parse time is dropped whole.
test('a typed variable stays typed whatever its default is written in', async () => {
	const opened = await page(`
		const vars = stylex.defineVars({ size: stylex.types.length('1rem'), turn: stylex.types.angle(0) })
		const grow = stylex.keyframes({ to: { [vars.size]: '32px', [vars.turn]: '80deg' } })
		const s = stylex.create({ box: {
			width: vars.size, rotate: vars.turn,
			animationName: grow, animationDuration: '1s', animationTimingFunction: 'linear', animationFillMode: 'both',
		} })
		export const box = stylex.props(s.box)
	`)
	const seen = await opened.locator('#box').evaluate((node) => {
		for (const animation of node.getAnimations()) {
			animation.pause()
			animation.currentTime = 250
		}
		const { rotate, width } = getComputedStyle(node)
		return { rotate, width }
	})
	expect(seen).toEqual({ rotate: '20deg', width: '20px' })
	await opened.close()
})

test('a run-time value reaches a pseudo-element that has a state', async () => {
	const opened = await page(`
		const s = stylex.create({ box: (ink) => ({ ':hover::before': { content: '', color: ink } }) })
		export const box = stylex.props(s.box('blue'))
	`)
	await opened.locator('#box').hover()
	const color = await opened
		.locator('#box')
		.evaluate((node) => getComputedStyle(node, '::before').color)
	expect(color).toBe('rgb(0, 0, 255)')
	await opened.close()
})
