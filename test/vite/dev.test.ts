import { afterAll, beforeAll, expect, test } from 'bun:test'
import { type Browser, chromium, type Page } from 'playwright'
import { createServer } from 'vite'

import { type Files, project } from './project.ts'

let browser: Browser
beforeAll(async () => {
	browser = await chromium.launch({ channel: 'chromium' })
})
afterAll(() => browser.close())

const S = `import * as stylex from '@stylexjs/stylex'\n`
const MAIN = (imports: string) => `import '@stylexjs/stylex/sheet.css'
${imports}
import { card } from './card.ts'
const box = document.createElement('div')
box.id = 'card'
box.className = card
document.body.append(box)
`
const CARD = (color: string) =>
	`${S}const s = stylex.create({ card: { color: ${color}, paddingTop: 4 } })\nexport const card = stylex.props(s.card).class ?? ''\n`
const APP: Files = {
	'main.ts': MAIN(`import './tone.stylex.ts'`),
	'card.ts': CARD(`'var(--tone, green)'`),
	'tone.stylex.ts': `${S}export const tone = stylex.defineVars({ '--tone': 'red' })\n`,
	'size.ts': `${S}export const size = stylex.defineConsts({ big: '9px' })\n`,
}

const look = async (page: Page) => ({
	color: await page
		.locator('#card')
		.evaluate((node) => getComputedStyle(node).color, undefined, {
			timeout: 1000,
		}),
	// A page that starts to reload may never answer.
	sheet: await within(
		'reading the sheet',
		page.evaluate(() =>
			[...document.querySelectorAll('style[data-vite-dev-id*="sheet.css"]')]
				.map((node) => node.textContent?.replace(/\/\*! stylex \w+ \*\//, ''))
				.join(''),
		),
		2000,
	),
})

/** The page may be reloading by itself, which a second reload cannot join. */
async function reload(page: Page): Promise<void> {
	for (let left = 5; ; left--)
		try {
			await page.reload()
			return
		} catch (error) {
			if (left === 0) throw error
			await Bun.sleep(100)
		}
}

/** Fails by name what would otherwise use up the whole test's time. */
async function within<T>(
	what: string,
	work: Promise<T>,
	limit = 20_000,
): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined
	const late = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error(`${what} takes too long`)), limit)
	})
	try {
		return await Promise.race([work, late])
	} finally {
		clearTimeout(timer)
	}
}

/** What a server and a page that never saw an earlier version of the sources show. */
async function clean(files: Files): ReturnType<typeof look> {
	await using app = await project(files)
	const server = await createServer({
		...app.config(),
		server: { port: 0, host: '127.0.0.1' },
	})
	const page = await browser.newPage()
	try {
		await server.listen()
		await page.goto(server.resolvedUrls?.local[0] ?? '')
		await page.locator('#card').waitFor({ state: 'attached' })
		// Nothing arrives later that this page did not start with.
		let last = await look(page)
		for (let same = 0; same < 3;) {
			await Bun.sleep(100)
			const next = await look(page)
			same = Bun.deepEquals(next, last) ? same + 1 : 0
			last = next
		}
		return last
	} finally {
		await within('closing the page', page.close())
		await within('closing the server', server.close())
	}
}

test('serves the sheet as plain CSS to a server that inlines it', async () => {
	await using app = await project(APP)
	const server = await createServer({
		...app.config(),
		// The sheet of this checkout is outside the project.
		server: { middlewareMode: true, fs: { strict: false } },
	})
	try {
		await server.transformRequest('/main.ts')
		await server.transformRequest('/card.ts')
		const id = await server.pluginContainer.resolveId(
			'@stylexjs/stylex/sheet.css',
		)
		const sheet = await server.transformRequest(`${id?.id}?direct`)
		expect(sheet?.code).toContain('var(--tone, green)')
		expect(sheet?.code).not.toContain('import.meta')
		const url = await server.transformRequest(`${id?.id}?url`)
		expect(url?.code).toMatch(/export default ".*\/sheet\.css(?:\?t=\d+)?"/)
	} finally {
		await server.close()
	}
})

test('updates open pages when a server renders with the new sheet first', async () => {
	// The page takes the update itself, so no reload brings it the new sheet.
	await using app = await project({
		...APP,
		'main.ts': `${APP['main.ts']}\nimport.meta.hot.accept('./tone.stylex.ts', () => {})`,
	})
	const server = await createServer({
		...app.config(),
		server: { port: 0, host: '127.0.0.1' },
	})
	const page = await browser.newPage()
	try {
		await server.listen()
		await page.goto(server.resolvedUrls?.local[0] ?? '')
		await page.locator('#card').waitFor({ state: 'attached' })
		await app.write({
			'tone.stylex.ts': `${S}export const tone = stylex.defineVars({ '--tone': 'blue' })\n`,
		})
		const sheet = await server.pluginContainer.resolveId(
			'@stylexjs/stylex/sheet.css',
		)
		const sheets: string[] = []
		for (let i = 0; i < 100 && !sheets.at(-1)?.includes('blue'); i++) {
			await Bun.sleep(5)
			const loaded = await server.transformRequest(`${sheet?.id}?direct`)
			sheets.push(loaded?.code ?? '')
		}
		expect(sheets.at(-1)).toContain('blue')
		await page.waitForFunction(
			() =>
				getComputedStyle(document.querySelector('#card') ?? document.body)
					.color === 'rgb(0, 0, 255)',
			undefined,
			{ timeout: 5000 },
		)
	} finally {
		await page.close()
		await server.close()
	}
})

// Storybook ran its whole preview again for every story it opened.
test('a page that links the sheet by its URL gets new styles without running again', async () => {
	await using app = await project({
		...APP,
		'main.ts': `import href from '@stylexjs/stylex/sheet.css?url'
const link = document.createElement('link')
link.rel = 'stylesheet'
link.href = href
document.head.append(link)
document.body.dataset.runs = String(Number(sessionStorage.runs ?? 0) + 1)
sessionStorage.runs = document.body.dataset.runs
link.onload = async () => {
	const { card } = await import('./card.ts')
	document.body.insertAdjacentHTML('beforeend', '<div id="card" class="' + card + '"></div>')
}
`,
	})
	const server = await createServer({
		...app.config(),
		server: { port: 0, host: '127.0.0.1' },
	})
	const page = await browser.newPage()
	const color = (want: string) =>
		page.waitForFunction(
			(expected) => {
				const card = document.querySelector('#card')
				return card && getComputedStyle(card).color === expected
			},
			want,
			{ timeout: 5000 },
		)
	try {
		await server.listen()
		await page.goto(server.resolvedUrls?.local[0] ?? '')
		await color('rgb(0, 128, 0)')
		// Longer than the server waits before it tells the pages.
		await Bun.sleep(300)
		expect(await page.locator('body').getAttribute('data-runs')).toBe('1')
	} finally {
		await page.close()
		await server.close()
	}
})

// Vitest's browser mode is such a server.
test('a page gets the styles of a lazily loaded module without hot updates', async () => {
	await using app = await project({
		...APP,
		'main.ts': `import '@stylexjs/stylex/sheet.css'
import { size } from './size.ts'
document.body.dataset.runs = String(Number(sessionStorage.runs ?? 0) + 1)
sessionStorage.runs = document.body.dataset.runs
setTimeout(async () => {
	const { card } = await import('./card.ts')
	document.body.insertAdjacentHTML('beforeend', '<div id="card" class="' + card + '"></div>')
}, 300)
`,
	})
	const server = await createServer({
		...app.config(),
		server: { port: 0, host: '127.0.0.1', hmr: false },
	})
	const page = await browser.newPage()
	try {
		await server.listen()
		await page.goto(server.resolvedUrls?.local[0] ?? '')
		await page.waitForFunction(
			() => {
				const card = document.querySelector('#card')
				return card && getComputedStyle(card).color === 'rgb(0, 128, 0)'
			},
			undefined,
			{ timeout: 5000 },
		)
		expect(await page.locator('body').getAttribute('data-runs')).toBe('1')
	} finally {
		await page.close()
		await server.close()
	}
})

type Step = { name: string; write?: Files; remove?: string[] }

// Astra 3: what an earlier version of a file declared stayed in the page's sheet.
const STEPS: Step[] = [
	{ name: 'a changed style', write: { 'card.ts': CARD(`'blue'`) } },
	{
		name: 'the change undone',
		write: { 'card.ts': CARD(`'var(--tone, green)'`) },
	},
	{
		name: 'a changed variable',
		write: {
			'tone.stylex.ts': `${S}export const tone = stylex.defineVars({ '--tone': 'orange' })\n`,
		},
	},
	{
		name: 'a module that stops using StyleX',
		write: { 'tone.stylex.ts': `export const tone = {}\n` },
	},
	{
		name: 'the same module back',
		write: { 'tone.stylex.ts': APP['tone.stylex.ts'] ?? '' },
	},
	{ name: 'a module no longer imported', write: { 'main.ts': MAIN('') } },
	{ name: 'a deleted module', remove: ['tone.stylex.ts'] },
	{
		name: 'a renamed module',
		write: {
			'renamed.stylex.ts': `${S}export const tone = stylex.defineVars({ '--tone': 'purple' })\n`,
			'main.ts': MAIN(`import './renamed.stylex.ts'`),
		},
	},
	{
		name: 'a constant read from another file',
		write: {
			'card.ts': `import { size } from './size.ts'\n${CARD(`'red', fontSize: size.big`)}`,
		},
	},
	{
		name: 'that constant changed',
		write: {
			'size.ts': `${S}export const size = stylex.defineConsts({ big: '21px' })\n`,
		},
	},
	{
		name: 'a style that does not compile',
		write: { 'card.ts': CARD(`'red', colour: 'red'`) },
	},
	{ name: 'the error fixed', write: { 'card.ts': CARD(`'teal'`) } },
]

test('after every edit the page shows what a fresh start would', async () => {
	await using app = await project(APP)
	const server = await createServer({
		...app.config(),
		server: { port: 0, host: '127.0.0.1' },
	})
	const page = await browser.newPage()
	const files: Record<string, string> = { ...APP }
	try {
		await server.listen()
		await page.goto(server.resolvedUrls?.local[0] ?? '')
		await page.locator('#card').waitFor({ state: 'attached' })
		expect(await look(page)).toEqual(await clean(files))
		for (const step of STEPS) {
			for (const name of step.remove ?? []) {
				delete files[name]
				await app.remove(name)
			}
			Object.assign(files, step.write)
			// On Linux the watcher drops a second change of a file within 50 ms.
			await Bun.sleep(100)
			await app.write(step.write ?? {})
			if (step.name === 'a style that does not compile') {
				await page.locator('vite-error-overlay').waitFor({ state: 'attached' })
				continue
			}
			const want = await within(`a fresh start for ${step.name}`, clean(files))
			let got = await look(page).catch(() => undefined)
			for (let i = 0; i < 60 && !Bun.deepEquals(got, want); i++) {
				await Bun.sleep(100)
				// The page may be in the middle of a reload.
				got = await look(page).catch(() => undefined)
			}
			expect({ step: step.name, ...got }).toEqual({ step: step.name, ...want })
		}
	} finally {
		await page.close()
		await server.close()
	}
}, 100_000)

// Storybook reports its list of stories this way when one is added.
test('a change to a module that is not on disk is not an error', async () => {
	await using app = await project(APP)
	const server = await createServer({
		...app.config(),
		server: { port: 0, host: '127.0.0.1' },
	})
	const page = await browser.newPage()
	try {
		await server.listen()
		await page.goto(server.resolvedUrls?.local[0] ?? '')
		await page.locator('#card').waitFor({ state: 'attached' })
		const sent: unknown[] = []
		const { hot } = server.environments.client
		const send = hot.send.bind(hot)
		hot.send = (...args: unknown[]) => {
			sent.push(args[0])
			Reflect.apply(send, hot, args)
		}
		server.watcher.emit('change', '\0virtual:stories.js')
		await Bun.sleep(300)
		expect(sent).not.toContainEqual(expect.objectContaining({ type: 'error' }))
	} finally {
		await page.close()
		await server.close()
	}
})

test('an element with two results that set one property is reported', async () => {
	await using app = await project({
		'main.ts': `import '@stylexjs/stylex/sheet.css'
${S}const s = stylex.create({
	red: { color: { default: 'red', ':hover': 'blue' }, paddingTop: 1 },
	green: { color: 'green' },
	wide: { width: 5 },
	size: (width) => ({ width }),
	clear: { opacity: { default: 0.5, ':focus': 1 } },
	hidden: { opacity: { default: 0, ':hover': 0.9 } },
})
const show = (id, ...results) => {
	const box = document.createElement('div')
	box.dataset.slot = id
	box.className = results.map((result) => result.class).join(' ')
	document.body.append(box)
}
const on = (style) => stylex.props(style)
show('merged', stylex.props(s.red, s.green, s.wide))
show('apart', on(s.red), on(s.wide))
show('same', on(s.red), on(s.red))
show('static', on(s.red), on(s.green))
setTimeout(() => show('dynamic', on(s.wide), on(s.size(9))), 300)
show('brief', on(s.green), on(s.red))
setTimeout(() => document.querySelector('[data-slot=brief]').remove(), 20)
setTimeout(() => import('./late.ts').then(({ late }) => {
	show('late', on(late.a), on(late.b))
	show('mixed', on(late.mixed))
}), 600)
`,
		'late.ts': `${S}export const late = stylex.create({ a: { opacity: 0.25 }, b: { opacity: 0.75 },
	// Both classes are known from styles that are never together.
	mixed: { opacity: { default: 0.5, ':hover': 0.9 } } })
`,
	})
	const server = await createServer({
		...app.config(),
		server: { port: 0, host: '127.0.0.1' },
	})
	const page = await browser.newPage()
	const errors: string[] = []
	page.on('console', (message) => {
		if (message.type() === 'error') errors.push(message.text())
	})
	try {
		await server.listen()
		await page.goto(server.resolvedUrls?.local[0] ?? '')
		await page.locator('[data-slot=mixed]').waitFor({ state: 'attached' })
		await Bun.sleep(500)
		expect(
			errors.map((text) =>
				/<div data-slot="(\w+)">.*set (`\w+`)\./.exec(text)?.slice(1),
			),
		).toEqual([
			['static', '`color`'],
			['brief', '`color`'],
			['dynamic', '`width`'],
			['late', '`opacity`'],
		])
	} finally {
		await page.close()
		await server.close()
	}
}, 30_000)

// Invalidating the sheet used to reach the modules that import it, and from there, round the
// cycle, whatever was being compiled: the first page never loaded.
test('a module that imports the entry back is neither lost nor left behind', async () => {
	const tone = APP['tone.stylex.ts'] ?? ''
	await using app = await project({
		...APP,
		'tone.stylex.ts': `import './main.ts'\n${tone}`,
	})
	const server = await createServer({
		...app.config(),
		server: { port: 0, host: '127.0.0.1' },
	})
	const page = await browser.newPage()
	const color = (want: string) =>
		page.waitForFunction(
			(expected) => {
				const card = document.querySelector('#card')
				return card && getComputedStyle(card).color === expected
			},
			want,
			{ timeout: 5000 },
		)
	try {
		await server.listen()
		await page.goto(server.resolvedUrls?.local[0] ?? '')
		await color('rgb(255, 0, 0)')
		// Vite itself reloads nothing when a cycle through the entry changes.
		for (const [files, want] of [
			[{ 'tone.stylex.ts': tone }, 'rgb(255, 0, 0)'],
			[{ 'tone.stylex.ts': `import './main.ts'\n${tone}` }, 'rgb(255, 0, 0)'],
			[{ 'main.ts': MAIN('') }, 'rgb(0, 128, 0)'],
		] as const) {
			await app.write(files)
			await Bun.sleep(200)
			await reload(page)
			await color(want)
		}
	} finally {
		await page.close()
		await server.close()
	}
}, 60_000)

test('a page whose entry changes keeps nothing of the old one', async () => {
	await using app = await project({ ...APP, 'next.ts': MAIN('') })
	const server = await createServer({
		...app.config(),
		server: { port: 0, host: '127.0.0.1' },
	})
	const page = await browser.newPage()
	try {
		await server.listen()
		await page.goto(server.resolvedUrls?.local[0] ?? '')
		await page.locator('#card').waitFor({ state: 'attached' })
		expect((await look(page)).color).toBe('rgb(255, 0, 0)')
		const html = await Bun.file(`${app.root}/index.html`).text()
		await app.write({ 'index.html': html.replace('/main.ts', '/next.ts') })
		await page.waitForFunction(
			() => {
				const card = document.querySelector('#card')
				return card && getComputedStyle(card).color === 'rgb(0, 128, 0)'
			},
			undefined,
			{ timeout: 5000 },
		)
		await reload(page)
		await page.locator('#card').waitFor({ state: 'attached' })
		await Bun.sleep(300)
		expect((await look(page)).color).toBe('rgb(0, 128, 0)')
	} finally {
		await page.close()
		await server.close()
	}
}, 30_000)

// Nothing in the module graph says which of a cycle's modules the page starts from.
test('a page whose entry is in a cycle keeps its sheet when its HTML changes', async () => {
	await using app = await project({
		...APP,
		'tone.stylex.ts': `import './main.ts'\n${APP['tone.stylex.ts']}`,
	})
	const server = await createServer({
		...app.config(),
		server: { port: 0, host: '127.0.0.1' },
	})
	const page = await browser.newPage()
	const red = () =>
		page.waitForFunction(
			() => {
				const card = document.querySelector('#card')
				return card && getComputedStyle(card).color === 'rgb(255, 0, 0)'
			},
			undefined,
			{ timeout: 5000 },
		)
	try {
		await server.listen()
		await page.goto(server.resolvedUrls?.local[0] ?? '')
		await red()
		const html = await Bun.file(`${app.root}/index.html`).text()
		await app.write({ 'index.html': `${html}<!-- edited -->` })
		await Bun.sleep(500)
		await red()
		await reload(page)
		await Bun.sleep(300)
		await red()
	} finally {
		await page.close()
		await server.close()
	}
}, 30_000)
