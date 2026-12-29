import type {
	DevEnvironment,
	EnvironmentModuleNode,
	Plugin,
	Rollup,
	ViteDevServer,
} from 'vite'

import { realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
	Compiler,
	type LayerOptions,
	renderSheet,
	type Rule,
	StylexError,
} from './compiler.ts'
import { hash } from './compiler/hash.ts'
import { stylexPackages } from './packages.ts'

export type StylexOptions = {
	/** Cascade layers around StyleX's own. */
	layers?: LayerOptions
	/**
	 * Declare variables on `:host` too, for a sheet mounted only inside shadow roots (an extension's
	 * content script). In a themed document the host's defaults would replace the inherited theme.
	 */
	shadowRoot?: boolean
}

type Entry = { code: string; rules: Rule[]; files: ReadonlySet<string> }
/** The StyleX modules of one environment, by module id. */
type Entries = Map<string, Entry>

// `import '@stylexjs/stylex/sheet.css'` always means this file, whichever copy the importer sees.
const SHEET = realpathSync(
	fileURLToPath(new URL('../sheet.css', import.meta.url)),
)
const SHEET_IMPORT = /^@(?:stylexjs|celados)\/stylex\/sheet\.css(\?.*)?$/
const PLACEHOLDER = '.stylex-sheet-placeholder{--stylex-sheet:pending}'
const SOURCE = /\.[cm]?[jt]sx?(?:\?|$)/
/** Lightning CSS's `Features.LightDark`. */
const LIGHT_DARK = 1 << 20

type CssWriter = (
	this: unknown,
	css: string,
	id: string,
	options: object,
) => unknown

const strip = (id: string): string => id.replace(/[?#].*$/, '')
const isSheet = (id: string): boolean => strip(id) === SHEET

/**
 * Vitest keeps transformed modules on disk under a key made of their own source and the plugins'
 * names. A compiled style also holds constants of other files, and this compiler's version.
 */
type VitestHook = {
	configureVitest: (context: {
		defineCacheKeyGenerator: (
			key: (module: { sourceCode: string }) => false | undefined,
		) => void
	}) => void
}

// The client and server builds of an app may run in separate plugin instances.
const built = new Map<string, Map<string, Entries>>()

/**
 * Compiles StyleX and serves the program's one stylesheet as `@stylexjs/stylex/sheet.css`, which
 * the app imports from its entry. Goes before the framework's plugin.
 */
export function stylex(options: StylexOptions = {}): Plugin[] {
	const compiler = new Compiler({ shadowRoot: options.shadowRoot ?? false })
	const environments = new Map<string, Entries>()
	let root = ''
	let building = false
	let server: ViteDevServer | undefined
	let sheet: DevSheet | undefined

	const entriesOf = (environment: string): Entries => {
		let entries = environments.get(environment)
		if (!entries) environments.set(environment, (entries = new Map()))
		return entries
	}
	const render = (entries: Iterable<Entry>): string =>
		renderSheet(
			[...entries].flatMap((entry) => entry.rules),
			options.layers,
		)

	const liveSheet = (): string =>
		render(
			[...environments].flatMap(([name, entries]) => {
				const own = server?.environments[name]
				return own ? liveEntries(own, entries) : [...entries.values()]
			}),
		)

	const main: Plugin & VitestHook = {
		name: 'stylex',
		enforce: 'pre',
		// One sheet for every environment, so one instance: per-environment ones would not share it.
		sharedDuringBuild: true,

		config(config) {
			const packages = stylexPackages(path.resolve(config.root ?? '.'))
			const exclude = config.css?.lightningcss?.exclude
			return {
				optimizeDeps: { exclude: packages },
				ssr: { optimizeDeps: { exclude: packages }, noExternal: packages },
				// Lowering `light-dark()` needs `color-scheme` in the same rule. Atomic rules never have it.
				...(exclude === undefined && {
					css: { lightningcss: { exclude: LIGHT_DARK } },
				}),
			}
		},

		configResolved(config) {
			root = config.root
			building = config.command === 'build'
			if (building && !cssWriter(config.plugins))
				throw new Error(
					'stylex: this Vite no longer has the plugin that writes CSS files (vite:css-post).',
				)
		},

		configureVitest(vitest) {
			vitest.defineCacheKeyGenerator(({ sourceCode }) =>
				sourceCode.includes('stylex') ? false : undefined,
			)
		},

		configureServer(created) {
			server = created
			sheet = devSheet(created, liveSheet)
		},

		resolveId(specifier) {
			const match = SHEET_IMPORT.exec(specifier)
			return match ? `${SHEET}${match[1] ?? ''}` : null
		},

		async load(id) {
			if (!isSheet(id)) return null
			if (building) return PLACEHOLDER
			const environment = this.environment
			// The first page asks for the sheet before the modules that fill it.
			if (
				environment.mode === 'dev' &&
				environment.config.consumer === 'client'
			)
				await environment.waitForRequestsIdle(id)
			try {
				const css = liveSheet()
				return sheet ? `${css}\n/*! stylex ${hash(css)} */` : css
			} catch (error) {
				return this.error(error instanceof Error ? error : String(error))
			}
		},

		transform: {
			filter: { id: SOURCE },
			async handler(code, id) {
				const entries = entriesOf(this.environment.name)
				// Even without StyleX: what the module imports decides which styles are in the page.
				sheet?.changed()
				try {
					const out = await compiler.transform(
						id,
						code,
						async (specifier, importer) => {
							const found = await this.resolve(specifier, importer)
							return found && !found.external ? found.id : null
						},
					)
					if (!out) {
						entries.delete(id)
						return null
					}
					for (const file of out.files) this.addWatchFile(file)
					entries.set(id, { code, rules: out.rules, files: new Set(out.files) })
					return { code: out.code, map: out.map }
				} catch (error) {
					if (!(error instanceof StylexError)) throw error
					const elsewhere =
						error.file && error.file !== strip(id) ? ` (${error.file})` : ''
					return this.error(
						{ message: `${error.message}${elsewhere}`, id: error.file ?? id },
						elsewhere ? undefined : error.offset,
					)
				}
			},
		},

		async hotUpdate(update) {
			const { file, modules, type } = update
			if (!SOURCE.test(file)) return undefined
			compiler.forget(file)
			if (type !== 'update') compiler.forgetResolutions()
			const entries = entriesOf(this.environment.name)
			if (type === 'delete')
				for (const id of entries.keys())
					if (strip(id) === file) entries.delete(id)
			const read = type === 'delete' ? '' : await update.read()
			const affected = new Set(modules)
			// The sheet has to be right before the browser asks for it, so what the edit changes is
			// compiled now: the file, and each module that has a constant or variable of it compiled in.
			for (const [id, entry] of entries) {
				const itself = strip(id) === file
				if (!itself && !entry.files.has(file)) continue
				const node = this.environment.moduleGraph.getModuleById(id)
				if (node) affected.add(node)
				const code = itself ? read : entry.code
				const out = await compiler
					.transform(id, code, async (specifier, importer) => {
						const found = await this.environment.pluginContainer.resolveId(
							specifier,
							importer,
						)
						return found && !found.external ? found.id : null
					})
					// The browser shows the error when it asks for the module.
					.catch(() => undefined)
				if (out)
					entries.set(id, { code, rules: out.rules, files: new Set(out.files) })
				else if (out === null) entries.delete(id)
			}
			sheet?.changed()
			return [...affected]
		},

		async renderChunk(_code, chunk) {
			const ids = Object.keys(chunk.modules).filter(isSheet)
			// Every environment of a build has its own; another's writes into another's output.
			const writeCss = cssWriter(this.environment.plugins)
			if (ids.length === 0 || !writeCss) return null
			const css = render(sheetEntries(this.environment.name, this))
			for (const id of ids) await writeCss.call(this, css, id, {})
			return null
		},

		generateBundle: {
			order: 'post',
			handler(_output, bundle) {
				if (!building) return
				const own = current(entriesOf(this.environment.name), this)
				const project = built.get(root) ?? new Map<string, Entries>()
				built.set(root, project.set(this.environment.name, own))
				// A server's pages link what the client build wrote, and that one was checked.
				const onServer = this.environment.config.consumer === 'server'
				const linked = onServer && project.has('client')
				const problem =
					(linked ? undefined : unlinked(bundle, own)) ??
					incomplete(
						bundle,
						sheetEntries(this.environment.name, this),
						onServer,
					) ??
					uncovered(project, this.environment)
				if (problem) this.error(problem)
			},
		},
	}
	return [main, HANDSHAKE]

	/** What the environment's sheet holds: a server page links the client's file, so they match. */
	function sheetEntries(name: string, context: Rollup.PluginContext): Entry[] {
		const own = [...current(entriesOf(name), context).values()]
		if (context.environment.config.consumer === 'client') return own
		const client = built.get(root)?.get('client')
		return client ? [...client.values()] : own
	}
}

/** Vite's own step from a module's CSS to a hashed, minified file. */
function cssWriter(plugins: readonly Plugin[]): CssWriter | undefined {
	const hook = plugins.find(
		(plugin) => plugin.name === 'vite:css-post',
	)?.transform
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the hook reads only `this.environment`, which renderChunk's context has too
	return (typeof hook === 'function' ? hook : hook?.handler) as
		| CssWriter
		| undefined
}

/** Without modules an earlier pass of a watching build compiled and this one no longer has. */
function current(entries: Entries, context: Rollup.PluginContext): Entries {
	const ids = new Set(context.getModuleIds())
	return new Map([...entries].filter(([id]) => ids.has(id)))
}

type DevSheet = {
	/** Something may have changed the sheet: once things are quiet, pages with an old one get it. */
	changed: () => void
}

const EVENT = 'stylex:sheet'
/** Longer than a transformed module takes to have its imports recorded. */
const QUIET = 50

function devSheet(server: ViteDevServer, current: () => string): DevSheet {
	// What the pages were last told. Not what was last loaded: a server that inlines the sheet
	// loads it too, and says nothing about the open pages.
	let told = ''
	let timer: ReturnType<typeof setTimeout> | undefined
	const nodes = () =>
		Object.values(server.environments).flatMap((environment) =>
			[...(environment.moduleGraph.getModulesByFile(SHEET) ?? [])].map(
				(node) => ({ environment, node }),
			),
		)
	const invalidate = () => {
		for (const { environment, node } of nodes())
			environment.moduleGraph.invalidateModule(node)
	}
	const send = async (seen: string): Promise<void> => {
		let now: string
		try {
			now = hash(current())
		} catch {
			// Two modules disagree on a rule; whoever loads the sheet gets the message.
			now = ''
		}
		told = now
		if (now === seen) return
		invalidate()
		for (const { environment, node } of nodes())
			if (environment.config.consumer === 'client')
				await environment.reloadModule(node)
	}
	const report = (error: unknown) => server.config.logger.error(String(error))
	for (const environment of Object.values(server.environments))
		environment.hot.on(EVENT, (seen: unknown) => {
			send(String(seen)).catch(report)
		})
	return {
		changed: () => {
			invalidate()
			clearTimeout(timer)
			timer = setTimeout(() => {
				send(told).catch(report)
			}, QUIET)
		},
	}
}

/**
 * A page ignores an update for a module it has not run yet, and it runs the sheet only when the
 * whole first import graph has arrived. So the sheet reports which one it is once it runs.
 */
const HANDSHAKE: Plugin = {
	name: 'stylex:handshake',
	enforce: 'post',
	apply: 'serve',
	transform(code, id) {
		// `?direct` is the sheet as a stylesheet, for a `<link>` or a server that inlines it.
		if (!isSheet(id) || /[?&]direct\b/.test(id)) return null
		const seen = /\/\*! stylex (\w+) \*\//.exec(code)?.[1]
		if (seen === undefined) return null
		return {
			code: `${code}\nimport.meta.hot?.send('${EVENT}', '${seen}')`,
			map: null,
		}
	},
}

const imported = new WeakSet<EnvironmentModuleNode>()

/** Entries whose module something still imports: an edit can leave one behind in the graph. */
function liveEntries(environment: DevEnvironment, entries: Entries): Entry[] {
	const graph = environment.moduleGraph
	const known = new Map<EnvironmentModuleNode, boolean>()
	const live = (node: EnvironmentModuleNode): boolean => {
		const cached = known.get(node)
		if (cached !== undefined) return cached
		known.set(node, false)
		if (node.importers.size > 0) imported.add(node)
		const alive =
			node.importers.size > 0
				? [...node.importers].some(live)
				: !imported.has(node)
		known.set(node, alive)
		return alive
	}
	return [...entries].flatMap(([id, entry]) => {
		const node = graph.getModuleById(id)
		return node && live(node) ? [entry] : []
	})
}

type Bundle = Rollup.OutputBundle

function* closure(
	bundle: Bundle,
	from: Rollup.OutputChunk,
	dynamic: boolean,
): Generator<Rollup.OutputChunk> {
	const seen = new Set<string>()
	const queue = [from.fileName]
	for (const file of queue) {
		const chunk = bundle[file]
		if (seen.has(file) || chunk?.type !== 'chunk') continue
		seen.add(file)
		yield chunk
		queue.push(...chunk.imports, ...(dynamic ? chunk.dynamicImports : []))
	}
}

/** An entry that shows StyleX styles and does not load the sheet before them. */
function unlinked(bundle: Bundle, entries: Entries): string | undefined {
	const holds = (chunk: Rollup.OutputChunk, test: (id: string) => boolean) =>
		chunk.moduleIds.some(test)
	for (const chunk of Object.values(bundle)) {
		// A lazily imported entry (a route) runs in a page another entry has opened.
		if (chunk.type !== 'chunk' || !chunk.isEntry || chunk.isDynamicEntry)
			continue
		const styled = [...closure(bundle, chunk, true)].some((c) =>
			holds(c, (id) => (entries.get(id)?.rules.length ?? 0) > 0),
		)
		if (
			!styled ||
			[...closure(bundle, chunk, false)].some((c) => holds(c, isSheet))
		)
			continue
		return `The entry \`${chunk.name}\` renders StyleX styles without their stylesheet. Add \`import '@stylexjs/stylex/sheet.css'\` to a module it imports statically (its document or root component).`
	}
	return undefined
}

/** Every class and variable the JavaScript names has to be in the file that page loads. */
function incomplete(
	bundle: Bundle,
	entries: readonly Entry[],
	server: boolean,
): string | undefined {
	const files = new Set<string>()
	let inlined = false
	for (const chunk of Object.values(bundle)) {
		if (chunk.type !== 'chunk') continue
		if (chunk.code.includes(PLACEHOLDER))
			return 'The StyleX sheet cannot be imported with `?inline` or `?raw`.'
		if (!chunk.moduleIds.some(isSheet)) continue
		for (const file of chunk.viteMetadata?.importedCss ?? []) files.add(file)
		inlined ||= files.size === 0
	}
	if (files.size === 0) {
		if (!inlined) return undefined
		// `cssCodeSplit: false` writes one file no chunk names.
		for (const file of Object.keys(bundle))
			if (file.endsWith('.css')) files.add(file)
	}
	// A server build names its CSS and by default leaves the writing to the client's.
	if (server && ![...files].some((file) => file in bundle)) return undefined
	const words = new Set<string>()
	for (const file of files) {
		const asset = bundle[file]
		if (asset?.type !== 'asset') continue
		const css =
			typeof asset.source === 'string'
				? asset.source
				: new TextDecoder().decode(asset.source)
		if (css.includes('stylex-sheet-placeholder'))
			return `${file} still holds the StyleX placeholder.`
		for (const [word] of css.matchAll(/[\w-]+/g)) words.add(word)
	}
	if (files.size === 0) return undefined
	const missing = new Set(
		entries
			.flatMap((entry) => entry.rules)
			.map((rule) => rule.key.replace(/^@/, '').replace(/ .*$/, ''))
			.filter((key) => !words.has(key)),
	)
	if (missing.size === 0) return undefined
	return `The written stylesheet (${[...files].join(', ')}) lost ${missing.size} StyleX rules: ${[...missing].slice(0, 5).join(', ')}.`
}

/** A server-rendered page links the client's sheet, so the client build must have seen its styles. */
function uncovered(
	project: ReadonlyMap<string, Entries>,
	environment: Rollup.PluginContext['environment'],
): string | undefined {
	const client = project.get('client')
	if (environment.config.consumer !== 'server' || !client) return undefined
	const known = new Set(
		[...client.values()].flatMap((entry) =>
			entry.rules.map((rule) => rule.key),
		),
	)
	const own = project.get(environment.name) ?? new Map<string, Entry>()
	const modules = [...own].filter(([, entry]) =>
		entry.rules.some((rule) => !known.has(rule.key)),
	)
	if (modules.length === 0) return undefined
	return `Only the server renders these modules, so the page's stylesheet lacks their styles: ${modules.map(([id]) => id).join(', ')}. Import them from the client too.`
}
