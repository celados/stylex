import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { rename } from 'node:fs/promises'
import { type Browser, chromium, type Page } from 'playwright'
import { build, createBuilder, type InlineConfig, type Rollup } from 'vite'

import type { StylexOptions } from '../../src/vite.ts'

import { type Files, project } from './project.ts'

let browser: Browser
beforeAll(async () => {
	browser = await chromium.launch({ channel: 'chromium' })
})
afterAll(() => browser.close())

type Asset = Rollup.OutputAsset | Rollup.OutputChunk
const body = (asset: Asset): string =>
	asset.type === 'chunk'
		? asset.code
		: typeof asset.source === 'string'
			? asset.source
			: new TextDecoder().decode(asset.source)
const sheets = (output: readonly Asset[]) =>
	output.filter((asset) => asset.fileName.endsWith('.css'))

async function bundle(
	files: Files,
	extra: InlineConfig = {},
	options?: StylexOptions,
): Promise<readonly Asset[]> {
	await using app = await project(files)
	const out = await build({
		...app.config(options),
		...extra,
		build: { write: false, ...extra.build },
	})
	const [first] = Array.isArray(out) ? out : [out]
	if (!first || !('output' in first)) throw new Error('no output')
	return first.output
}

/** Serves built files from memory. */
async function open(output: readonly Asset[]): Promise<Page> {
	const page = await browser.newPage()
	await page.route('**/*', (route) => {
		const name =
			new URL(route.request().url()).pathname.slice(1) || 'index.html'
		const asset = output.find((one) => one.fileName === name)
		const type = name.endsWith('.css')
			? 'text/css'
			: name.endsWith('.js')
				? 'text/javascript'
				: 'text/html'
		return asset
			? route.fulfill({ body: body(asset), contentType: type })
			: route.fulfill({ status: 404 })
	})
	await page.goto('http://app.test/')
	return page
}

const SHEET = `import '@stylexjs/stylex/sheet.css'\n`
const S = `import * as stylex from '@stylexjs/stylex'\n`
const put = (id: string, args: string) =>
	`{ const box = document.createElement('div'); box.id = '${id}'; box.className = stylex.props(${args}).class ?? ''; document.body.append(box) }\n`
const css = (page: Page, id: string, name: string) =>
	page
		.locator(`#${id}`)
		.evaluate(
			(node, prop) => getComputedStyle(node).getPropertyValue(prop),
			name,
		)

describe('a build', () => {
	const SPLIT: Files = {
		'main.ts': `${SHEET}${S}const s = stylex.create({ card: { color: 'red' } })\n${put('card', 's.card')}
			Object.assign(window, { more: () => import('./more.ts') })`,
		'more.ts': `import './more.css'\n${S}const s = stylex.create({ narrow: { paddingInlineStart: 13 }, wide: { padding: 4 } })\n${put('more', 's.narrow, s.wide')}`,
		'more.css': '.more{display:grid}',
	}

	// Astra 2.1: the rules sat in the lazy chunk's CSS because that chunk had the only stylesheet.
	test('has every rule in the sheet the entry loads', async () => {
		const page = await open(await bundle(SPLIT))
		expect(await css(page, 'card', 'color')).toBe('rgb(255, 0, 0)')
		await page.evaluate('window.more()')
		expect(await css(page, 'card', 'color')).toBe('rgb(255, 0, 0)')
		expect(await css(page, 'more', 'padding-left')).toBe('13px')
		await page.close()
	})

	// Astra 2.2: layers numbered per file changed their order with the order of loading.
	test('writes StyleX rules into exactly one file', async () => {
		const files = sheets(await bundle(SPLIT)).filter((asset) =>
			body(asset).includes('@layer stylex'),
		)
		expect(files).toHaveLength(1)
	})

	test('works without CSS code splitting', async () => {
		const page = await open(
			await bundle(SPLIT, { build: { cssCodeSplit: false } }),
		)
		expect(await css(page, 'card', 'color')).toBe('rgb(255, 0, 0)')
		await page.close()
	})

	test('runs a module only a style reads, and has the variables it declares', async () => {
		const page = await open(
			await bundle({
				'main.ts': `${SHEET}import { tone } from './tone.ts'\n${S}const s = stylex.create({ a: { color: tone } })\n${put('a', 's.a')}`,
				'tone.ts': `${S}Object.assign(window, { ran: true })\nexport const vars = stylex.defineVars({ '--tone': 'red' })\nexport const tone = 'var(--tone, green)'`,
			}),
		)
		expect(await css(page, 'a', 'color')).toBe('rgb(255, 0, 0)')
		expect(await page.evaluate('window.ran')).toBe(true)
		await page.close()
	})

	// Astra 2.1: the unit of a number hung on what had been compiled before, even by another app.
	test('gives a variable its unit however often it runs, or refuses', async () => {
		const files = (key: string): Files => ({
			'main.ts': `${SHEET}import { v } from './vars.ts'\n${S}const s = stylex.create({ a: { [${key}]: 20, width: 'var(--size)' } })\nexport { v }\n${put('a', 's.a')}`,
			'vars.ts': `${S}export const v = stylex.defineVars({ '--size': stylex.types.length(5) })`,
		})
		for (let round = 0; round < 2; round++) {
			const page = await open(await bundle(files(`v['--size']`)))
			expect(await css(page, 'a', 'width')).toBe('20px')
			await page.close()
			expect(await failure(bundle(files(`'--size'`)))).toContain('its group')
		}
	})

	test('reads a constant afresh in every pass of a watching build', async () => {
		await using app = await project({
			'tone.ts': `export const tone = 'red'`,
			'main.ts': `${SHEET}import { tone } from './tone.ts'\n${S}const s = stylex.create({ a: { color: tone } })\n${put('a', 's.a')}`,
		})
		const passes: string[] = []
		const config = app.config()
		const watcher = await build({
			...config,
			plugins: [
				...(config.plugins ?? []),
				{
					name: 'passes',
					generateBundle: {
						order: 'post',
						handler: (_, output) => {
							passes.push(sheets(Object.values(output)).map(body).join(''))
						},
					},
				},
			],
			build: { watch: {}, write: false },
		})
		if (!('on' in watcher)) throw new Error('not watching')
		try {
			for (const [i, tone] of ['red', 'teal'].entries()) {
				if (i > 0)
					await app.write({ 'tone.ts': `export const tone = '${tone}'` })
				// A pass for the files as they just were may still come first.
				const isDone = () => passes.at(-1)?.includes(`color:${tone}`)
				for (let n = 0; n < 200 && !isDone(); n++) await Bun.sleep(50)
				expect(passes.at(-1)).toContain(`color:${tone}`)
				await Bun.sleep(300)
			}
		} finally {
			await watcher.close()
		}
	}, 30_000)

	test('runs no module only a type comes from', async () => {
		const files: Files = {
			'theme.ts': `${S}export type Color = string\nexport const color = 'x'\nexport const v = stylex.defineVars({ '--tone': 'red' })\nObject.assign(window, { extra: true })`,
			'main.ts': `import { Color, color } from './theme.ts'\n${SHEET}${S}const s = stylex.create({ a: { color: 'var(--tone, green)' as Color } })\n${put('a', 's.a')}`,
		}
		const page = await open(await bundle(files))
		expect(await css(page, 'a', 'color')).toBe('rgb(0, 128, 0)')
		expect(await page.evaluate(() => 'extra' in window)).toBe(false)
		await page.close()
	})

	test('names the sheet by its content', async () => {
		const name = async (color: string) => {
			const output = await bundle({
				'main.ts': `${SHEET}${S}const s = stylex.create({ a: { color: '${color}' } })\n${put('a', 's.a')}`,
			})
			return sheets(output)[0]?.fileName
		}
		const [red, again, blue] = await Promise.all([
			name('red'),
			name('red'),
			name('blue'),
		])
		expect(red).toBe(again)
		expect(red).not.toBe(blue)
	})

	test('puts the layers around the app’s own', async () => {
		const [sheet] = sheets(
			await bundle(
				SPLIT,
				{},
				{ layers: { before: ['reset'], after: ['app'] } },
			),
		)
		expect(sheet && body(sheet)).toMatch(
			/^@layer reset,\s*stylex\.p0[\s\S]*stylex\.p9,\s*app;\s*$/,
		)
	})

	test('keeps `light-dark()`, whose lowering an atomic rule cannot carry', async () => {
		const output = await bundle({
			'main.ts': `${SHEET}${S}const s = stylex.create({ a: { color: 'light-dark(red, blue)' } })\n${put('a', 's.a')}`,
		})
		expect(sheets(output).map(body).join('')).toContain('light-dark(')
	})
})

const failure = (work: Promise<unknown>): Promise<string> =>
	work.then(
		() => 'it did not fail',
		(error: unknown) => String(error),
	)

test('gives the URL of the whole sheet', async () => {
	const out = await bundle({
		'main.ts': `import sheet from '@stylexjs/stylex/sheet.css?url'\n${S}const s = stylex.create({ a: { color: 'red' } })\n${put('a', 's.a')}\nconsole.log(sheet)`,
	})
	const [sheet] = sheets(out)
	expect(sheet && body(sheet)).toContain('color:red')
	expect(out.map(body).join('')).toContain(`/${sheet?.fileName}`)
})

describe('a build stops', () => {
	test('when an entry never loads the sheet', async () => {
		const text = await failure(
			bundle({
				'main.ts': `${S}const s = stylex.create({ a: { color: 'red' } })\n${put('a', 's.a')}`,
			}),
		)
		expect(text).toContain("import '@stylexjs/stylex/sheet.css'")
	})

	test('when only a lazy chunk loads the sheet', async () => {
		const text = await failure(
			bundle({
				'main.ts': `${S}const s = stylex.create({ a: { color: 'red' } })\n${put('a', 's.a')}\nimport('./more.ts')`,
				'more.ts': SHEET,
			}),
		)
		expect(text).toContain('without their stylesheet')
	})

	test('when a module takes the sheet as text', async () => {
		for (const query of ['inline', 'raw'])
			expect(
				await failure(
					bundle({
						'main.ts': `${SHEET}import sheet from '@stylexjs/stylex/sheet.css?${query}'\n${S}const s = stylex.create({ a: { color: 'red' } })\n${put('a', 's.a')}\nconsole.log(sheet)`,
					}),
				),
			).toMatch(/placeholder|cannot be imported/)
	})

	test('and points at the style it refuses', async () => {
		const text = await failure(
			bundle({
				'main.ts': `${SHEET}${S}const s = stylex.create({ a: { colour: 'red' } })\n${put('a', 's.a')}`,
			}),
		)
		expect(text).toContain('colour')
		expect(text).toContain('main.ts')
	})
})

describe('a server build', () => {
	const CARD = `${S}export const s = stylex.create({ card: { color: 'red', width: 80 } })\nexport const card = stylex.props(s.card)`
	const both = async (
		files: Files,
		order: readonly ('client' | 'ssr')[] = ['client', 'ssr'],
		client = 'client',
	) => {
		await using app = await project(files)
		return await rounds(app, order, client)
	}
	const rounds = async (
		app: Awaited<ReturnType<typeof project>>,
		order: readonly ('client' | 'ssr')[],
		client = 'client',
		between?: () => Promise<void>,
	) => {
		const builder = await createBuilder({
			...app.config(),
			builder: {},
			ssr: { noExternal: true },
			environments: {
				[client]: {
					consumer: 'client',
					build: {
						write: false,
						rollupOptions: { input: `${app.root}/client.ts` },
					},
				},
				ssr: {
					build: {
						write: false,
						ssr: true,
						rollupOptions: { input: `${app.root}/server.ts` },
					},
				},
			},
		})
		const run = async (name: string) => {
			const environment = builder.environments[name]
			if (!environment) throw new Error(name)
			const out = await builder.build(environment)
			const [first] = Array.isArray(out) ? out : [out]
			if (!first || !('output' in first)) throw new Error('no output')
			return first.output
		}
		const out: Record<string, readonly Asset[]> = {}
		for (const name of order) {
			if (out[order[0] ?? '']) await between?.()
			out[name] = await run(name === 'client' ? client : name)
		}
		return { client: out['client'] ?? [], ssr: out['ssr'] ?? [] }
	}

	// Astra 2.3: the same class names on both sides, bound to different rules.
	test('names every rule as the client does, and the same rule by it', async () => {
		const { client, ssr } = await both({
			'card.ts': CARD,
			'client.ts': `${SHEET}import { card } from './card.ts'\nconsole.log(card)`,
			'server.ts': `${SHEET}import { card } from './card.ts'\nexport const html = '<div class="' + card.class + '"></div>'`,
		})
		const code = (output: readonly Asset[]) =>
			output
				.flatMap((asset) => (asset.type === 'chunk' ? [asset.code] : []))
				.join('')
		const classes = (text: string) => /class:\s*["'`]([^"'`]+)/.exec(text)?.[1]
		expect(classes(code(ssr))).toBeDefined()
		expect(classes(code(ssr))).toBe(classes(code(client)))
		const sheet = sheets(client).map(body).join('')
		for (const name of classes(code(ssr))?.split(' ') ?? [])
			expect(sheet).toContain(`.${name}{`)
	})

	for (const order of [
		['client', 'ssr'],
		['ssr', 'client'],
	] as const)
		test(`stops when the client never saw the styles it renders (${order.join(' first, then ')})`, async () => {
			const text = await failure(
				both(
					{
						'card.ts': CARD,
						'client.ts': `${SHEET}console.log('no card here')`,
						'server.ts': `${SHEET}import { card } from './card.ts'\nexport { card }`,
					},
					order,
				),
			)
			expect(text).toContain('Only the server renders these modules')
		})

	test('stops for a client environment of another name too', async () => {
		const files = {
			'card.ts': CARD,
			'client.ts': `${SHEET}console.log('no card here')`,
			'server.ts': `${SHEET}import { card } from './card.ts'\nexport { card }`,
		}
		for (const order of [
			['client', 'ssr'],
			['ssr', 'client'],
		] as const)
			expect(await failure(both(files, order, 'web'))).toContain(
				'Only the server renders these modules',
			)
	})

	test('is not compared with what the client was before an edit', async () => {
		await using app = await project({
			'card.ts': CARD,
			'client.ts': `${SHEET}import { card } from './card.ts'\nconsole.log(card)`,
			'server.ts': `${SHEET}import { card } from './card.ts'\nexport { card }`,
		})
		await rounds(app, ['client', 'ssr'])
		await app.write({ 'card.ts': CARD.replace('red', 'blue') })
		const { client } = await rounds(app, ['client', 'ssr'])
		expect(sheets(client).map(body).join('')).toMatch(/color:(?:blue|#00f)/)
	})

	test('stops when a file changed after the client was built', async () => {
		await using app = await project({
			'card.ts': CARD,
			'client.ts': `${SHEET}import { card } from './card.ts'\nconsole.log(card)`,
			'server.ts': `${SHEET}import { card } from './card.ts'\nexport { card }`,
		})
		const change = () => app.write({ 'card.ts': CARD.replace('red', 'blue') })
		expect(
			await failure(rounds(app, ['client', 'ssr'], 'client', change)),
		).toContain('Only the server renders')
	})

	test('is not covered by an environment an earlier configuration had', async () => {
		await using app = await project({
			'card.ts': CARD,
			'client.ts': `${SHEET}import { card } from './card.ts'\nconsole.log(card)`,
			'server.ts': `${SHEET}import { card } from './card.ts'\nexport { card }`,
		})
		await rounds(app, ['client'], 'web')
		await app.write({ 'client.ts': `${SHEET}console.log('no card here')` })
		expect(await failure(rounds(app, ['client', 'ssr']))).toContain(
			'Only the server renders',
		)
	})

	// Astra 4 and 5: a client of an earlier builder says something only while its files are there.
	describe('after another builder', () => {
		const FILES = {
			'card.ts': CARD,
			'client.ts': `${SHEET}import { card } from './card.ts'\nconsole.log(card)`,
			'web.ts': `${SHEET}console.log('no card here')`,
			'server.ts': `${SHEET}import { card } from './card.ts'\nexport { card }`,
		}
		/** Builds with a plugin of its own, and returns the warnings. */
		const make = async (
			app: Awaited<ReturnType<typeof project>>,
			environments: Record<string, string>,
			write = true,
		) => {
			const warnings: string[] = []
			const builder = await createBuilder({
				...app.config(),
				builder: {},
				environments: Object.fromEntries(
					Object.entries(environments).map(([name, input]) => [
						name,
						{
							consumer: name === 'ssr' ? 'server' : 'client',
							build: {
								write,
								outDir: name === 'ssr' ? 'server' : 'dist',
								emptyOutDir: true,
								ssr: name === 'ssr',
								rollupOptions: {
									input: `${app.root}/${input}`,
									onLog: (_, log) => void warnings.push(log.message),
								},
							},
						},
					]),
				),
			})
			for (const name of Object.keys(environments)) {
				const environment = builder.environments[name]
				if (environment) await builder.build(environment)
			}
			return warnings.join('\n')
		}

		test('its client counts while its files are there', async () => {
			await using app = await project(FILES)
			await make(app, { client: 'web.ts' })
			expect(await failure(make(app, { ssr: 'server.ts' }))).toContain(
				'Only the server renders these modules',
			)
			await make(app, { client: 'client.ts' })
			expect(await make(app, { ssr: 'server.ts' })).toBe('')
		})
		test('not when another client was written over them', async () => {
			await using app = await project(FILES)
			await make(app, { client: 'client.ts' })
			expect(
				await failure(make(app, { web: 'web.ts', ssr: 'server.ts' })),
			).toContain('Only the server renders these modules')
		})
		test('not when they never were on disk', async () => {
			await using app = await project(FILES)
			await make(app, { client: 'client.ts' }, false)
			expect(
				await failure(make(app, { web: 'web.ts', ssr: 'server.ts' })),
			).toContain('Only the server renders these modules')
		})
		test('and it says when there is nothing to compare with', async () => {
			await using app = await project(FILES)
			const none = 'No client build to compare with'
			expect(await make(app, { ssr: 'server.ts' })).toContain(none)
			await make(app, { client: 'client.ts' })
			await rename(`${app.root}/dist`, `${app.root}/moved`)
			expect(await make(app, { ssr: 'server.ts' })).toContain(none)
		})
	})

	// A package can be another module on the server, and the constant with it.
	test('stops when a variable has another value there', async () => {
		const card = `import { tone } from 'palette'\n${S}export const vars = stylex.defineVars({ ink: tone })\nconst s = stylex.create({ a: { color: vars.ink } })\nexport const card = stylex.props(s.a)`
		const text = await failure(
			both({
				'node_modules/palette/package.json': JSON.stringify({
					name: 'palette',
					type: 'module',
					exports: { browser: './client.js', default: './server.js' },
				}),
				'node_modules/palette/client.js': `export const tone = 'red'`,
				'node_modules/palette/server.js': `export const tone = 'blue'`,
				'card.ts': card,
				'client.ts': `${SHEET}import { card } from './card.ts'\nconsole.log(card)`,
				'server.ts': `import { card } from './card.ts'\nexport { card }`,
			}),
		)
		expect(text).toContain('different styles')
	})
})
