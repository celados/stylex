import type {
	DevEnvironment,
	EnvironmentModuleNode,
	Plugin,
	Rollup,
	ViteDevServer,
} from 'vite'

import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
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
import { createJudge, type Judge, watchResults } from './results.ts'

export type StylexOptions = {
	/** Cascade layers around StyleX's own. */
	layers?: LayerOptions
	/**
	 * Declare variables on `:host` too, for a sheet mounted only inside shadow roots (an extension's
	 * content script). In a themed document the host's defaults would replace the inherited theme.
	 */
	shadowRoot?: boolean
}

type Entry = {
	code: string
	rules: Rule[]
	files: ReadonlySet<string>
	/** When building: the state of those files, and of the module's own, it was compiled from. */
	stamps: ReadonlyMap<string, string>
}
/** The StyleX modules of one environment, by module id. */
type Entries = Map<string, Entry>

// `import '@stylexjs/stylex/sheet.css'` always means this file, whichever copy the importer sees.
const SHEET = realpathSync(
	fileURLToPath(new URL('../sheet.css', import.meta.url)),
)
const SHEET_IMPORT = /^@(?:stylexjs|celados)\/stylex\/sheet\.css(\?.*)?$/
const IS_URL = /[?&]url\b/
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
type Built = {
	entries: Entries
	onServer: boolean
	/** The stylesheets it wrote. */
	sheets: Set<string>
	/** It never reaches the disk, so only the build that made it knows what became of it. */
	isInMemory: boolean
}
const built = new Map<string, Map<string, Built>>()

function projectOf(root: string): Map<string, Built> {
	let project = built.get(root)
	if (!project) built.set(root, (project = new Map()))
	return project
}

/** The files as they are, to tell later whether an environment was built from older ones. */
const stampsOf = (files: Iterable<string>): ReadonlyMap<string, string> =>
	new Map([...files].map((file) => [file, stampOf(file)]))

function stampOf(file: string): string {
	const stat = statSync(strip(file), { throwIfNoEntry: false })
	return stat ? `${stat.mtimeMs} ${stat.size}` : ''
}

const clientsOf = (project: ReadonlyMap<string, Built>): Built[] =>
	[...project.values()].filter((one) => !one.onServer)

/** What it wrote is no longer there, or another build has written over it. */
function isGone({ entries, isInMemory, onServer, sheets }: Built): boolean {
	if (isInMemory) return !onServer
	if (sheets.size === 0) return false
	const css = [...sheets].map((file) =>
		existsSync(file) ? readFileSync(file, 'utf8') : '',
	)
	const rules = [...entries.values()].flatMap((entry) => entry.rules)
	return absent(rules, css).length > 0 || css.every((text) => text === '')
}

const isOutdated = ({ entries }: Built): boolean =>
	[...entries.values()].some(({ stamps }) =>
		[...stamps].some(([file, stamp]) => stampOf(file) !== stamp),
	)

/**
 * Compiles StyleX and serves the program's one stylesheet as `@stylexjs/stylex/sheet.css`, which
 * the app imports from its entry. Goes before the framework's plugin.
 */
export function stylex(options: StylexOptions = {}): Plugin[] {
	// One each: a specifier can lead elsewhere on the server, and the constant with it.
	const compilers = new Map<string, Compiler>()
	const environments = new Map<string, Entries>()
	let root = ''
	/** The environments of this configuration; another one of the same root may have had more. */
	let names: ReadonlySet<string> = new Set()
	let building = false
	const builtHere = new Set<string>()
	let server: ViteDevServer | undefined
	let sheet: DevSheet | undefined

	const entriesOf = (environment: string): Entries => {
		let entries = environments.get(environment)
		if (!entries) environments.set(environment, (entries = new Map()))
		return entries
	}
	const compilerOf = (environment: string): Compiler => {
		let compiler = compilers.get(environment)
		if (!compiler) {
			compiler = new Compiler({ shadowRoot: options.shadowRoot ?? false })
			compilers.set(environment, compiler)
		}
		return compiler
	}
	const render = (entries: Iterable<Entry>): string =>
		renderSheet(
			[...entries].flatMap((entry) => entry.rules),
			options.layers,
		)

	const live = (): Entry[] =>
		[...environments].flatMap(([name, entries]) => {
			const own = server?.environments[name]
			return own ? liveEntries(own, entries) : [...entries.values()]
		})
	const liveSheet = (): string => render(live())
	const judge = createJudge()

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
			names = new Set(Object.keys(config.environments))
			building = config.command === 'build'
			if (building && !cssWriter(config.plugins))
				throw new Error(
					'stylex: this Vite no longer has the plugin that writes CSS files (vite:css-post).',
				)
		},

		// What an earlier build of the same project left behind says nothing about this one.
		buildApp: {
			order: 'pre',
			async handler() {
				built.delete(root)
			},
		},

		configureVitest(vitest) {
			vitest.defineCacheKeyGenerator(({ sourceCode }) =>
				sourceCode.includes('stylex') ? false : undefined,
			)
		},

		configureServer(created) {
			server = created
			sheet = devSheet(created, liveSheet)
			answerPages(created, judge)
		},

		resolveId(specifier) {
			const match = SHEET_IMPORT.exec(specifier)
			return match ? `${SHEET}${match[1] ?? ''}` : null
		},

		async load(id) {
			// Its URL is Vite's to give.
			if (!isSheet(id) || IS_URL.test(id)) return null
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

		// The next pass of a watching build reads its files afresh.
		buildStart() {
			if (building) compilers.delete(this.environment.name)
		},

		transform: {
			filter: { id: SOURCE },
			async handler(code, id) {
				const entries = entriesOf(this.environment.name)
				const compiler = compilerOf(this.environment.name)
				if (this.environment.mode === 'dev') {
					const node = this.environment.moduleGraph.getModuleById(id)
					if (node?.importers.size === 0) first(this.environment).add(node)
				}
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
					judge.know(out.choices)
					for (const file of out.files) this.addWatchFile(file)
					entries.set(id, {
						code,
						rules: out.rules,
						files: new Set(out.files),
						stamps: building ? stampsOf([id, ...out.files]) : new Map(),
					})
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
			if (
				/\.html?$/.test(file) &&
				this.environment.config.consumer === 'client'
			) {
				// Which modules a page starts from may have changed: every page is read afresh.
				entriesOf(this.environment.name).clear()
				first(this.environment).clear()
				const graph = this.environment.moduleGraph
				graph.invalidateAll()
				// Who imports whom is found out again as the modules are read.
				for (const node of graph.idToModuleMap.values()) {
					node.importers.clear()
					imported.delete(node)
				}
				sheet?.changed()
				this.environment.hot.send({ type: 'full-reload', path: '*' })
				return undefined
			}
			if (!SOURCE.test(file)) return undefined
			const compiler = compilerOf(this.environment.name)
			compiler.forget(file)
			if (type !== 'update') compiler.forgetResolutions()
			const entries = entriesOf(this.environment.name)
			if (type === 'delete')
				for (const id of entries.keys())
					if (strip(id) === file) entries.delete(id)
			// Only a module compiled here is read: another plugin may report a virtual one, not on disk.
			const isOurs = [...entries.keys()].some((id) => strip(id) === file)
			const read = isOurs && type !== 'delete' ? await update.read() : ''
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
				if (out) {
					judge.know(out.choices)
					entries.set(id, {
						code,
						rules: out.rules,
						files: new Set(out.files),
						stamps: new Map(),
					})
				} else if (out === null) entries.delete(id)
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
			handler(_output, bundle, isWritten) {
				if (!building) return
				const own = current(entriesOf(this.environment.name), this)
				const onServer = this.environment.config.consumer === 'server'
				const name = this.environment.name
				const project = projectOf(root)
				const mine: Built = {
					entries: own,
					onServer,
					sheets: new Set(),
					isInMemory: !isWritten,
				}
				project.set(name, mine)
				const others = [...present(this)].filter(([other]) => other !== name)
				const isLinked =
					onServer &&
					[...project].some(([other, one]) => names.has(other) && !one.onServer)
				builtHere.add(name)
				const fresh = others.filter(
					([other, one]) => isFinal(other, this) || !isOutdated(one),
				)
				const apart = uncovered(new Map([...others, [name, mine]]))
				const problem =
					// A server's pages link what the client build wrote, and that one was checked.
					(isLinked ? undefined : unlinked(bundle, own)) ??
					incomplete(bundle, sheetEntries(name, this), onServer) ??
					uncovered(new Map([...fresh, [name, mine]]))
				// Built from files that changed since: right only if that one is built again.
				if (!problem && apart)
					this.warn(
						`${apart} The other environment was built from older files: build it again.`,
					)
				if (problem) this.error(problem)
				const isAlone =
					onServer &&
					clientsOf(new Map(others)).length === 0 &&
					[...own.values()].some(({ rules }) => rules.length > 0) &&
					![...sheetFiles(bundle).files].some((file) => file in bundle)
				if (isAlone)
					this.warn(
						'No client build to compare with: another process made it, or its files are no longer where it wrote them. A style only the server renders would be missing on the page. Build both with one builder, the client first.',
					)
			},
		},

		writeBundle({ dir, file }, bundle) {
			const mine = projectOf(root).get(this.environment.name)
			const to = path.resolve(root, dir ?? path.dirname(file ?? ''))
			if (building && mine)
				for (const name of sheetFiles(bundle).files)
					if (name in bundle) mine.sheets.add(path.join(to, name))
		},
	}
	return [main, handshake]

	/** One this build made itself is not made again, unless it is watching. */
	function isFinal(name: string, context: Rollup.PluginContext): boolean {
		return builtHere.has(name) && !context.meta.watchMode
	}

	/** The environments of this configuration whose build is still there. */
	function present(context: Rollup.PluginContext): ReadonlyMap<string, Built> {
		return new Map(
			[...projectOf(root)].filter(
				([name, one]) =>
					names.has(name) && (isFinal(name, context) || !isGone(one)),
			),
		)
	}

	/** What the environment's sheet holds: a server page links the client's file, so they match. */
	function sheetEntries(name: string, context: Rollup.PluginContext): Entry[] {
		const own = [...current(entriesOf(name), context).values()]
		if (context.environment.config.consumer === 'client') return own
		const [client] = clientsOf(present(context))
		return client ? [...client.entries.values()] : own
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
/** Tells a page without hot updates that its sheet is old. */
const STALE = 'stylex:stale'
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
	// Only the sheet itself: Vite goes on to its importers, and a module that imports one of them
	// back would be compiled again, and change the sheet again, for ever.
	const invalidate = () => {
		for (const { environment, node } of nodes()) {
			const importers = [...node.importers]
			node.importers.clear()
			environment.moduleGraph.invalidateModule(node)
			for (const importer of importers) node.importers.add(importer)
		}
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
		// Vite then updates nothing (Vitest's browser mode), so the sheet runs itself again.
		if (server.config.server.hmr === false) {
			for (const environment of Object.values(server.environments))
				if (environment.config.consumer === 'client')
					environment.hot.send(STALE)
			return
		}
		// A page takes an update where the sheet runs as a module or as a stylesheet (`?direct`).
		// `?url` is only its address, which stays: Vite would run every module above it again, or
		// reload the page.
		for (const { environment, node } of nodes())
			if (environment.config.consumer === 'client' && node.isSelfAccepting)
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
 * whole first import graph has arrived. So the sheet reports which one it is once it runs. It also
 * brings what finds elements with two results.
 */
const handshake: Plugin = {
	name: 'stylex:handshake',
	enforce: 'post',
	apply: 'serve',
	transform(code, id) {
		// `?direct` is the sheet as a stylesheet, for a `<link>` or a server that inlines it.
		if (!isSheet(id) || /[?&](?:direct|url)\b/.test(id)) return null
		const seen = /\/\*! stylex (\w+) \*\//.exec(code)?.[1]
		if (seen === undefined) return null
		return {
			code: `${code}
import.meta.hot?.on('${STALE}', () => {
	const url = new URL(import.meta.url)
	url.searchParams.set('t', Date.now())
	return import(/* @vite-ignore */ url.href)
})
import.meta.hot?.send('${EVENT}', '${seen}')
;(${watchResults.toString()})(import.meta.hot, '${CLASSES}', '${CONFLICTS}')`,
			map: null,
		}
	},
}

/** A page asks which of the `class` attributes it shows hold two results. */
const CLASSES = 'stylex:classes'
const CONFLICTS = 'stylex:conflicts'

function answerPages(server: ViteDevServer, judge: Judge): void {
	for (const environment of Object.values(server.environments))
		environment.hot.on(CLASSES, (seen: unknown, client) => {
			if (!Array.isArray(seen)) return
			const conflicts = judge.conflicts(
				seen.filter((name) => typeof name === 'string'),
			)
			if (conflicts.length > 0) client.send(CONFLICTS, conflicts)
		})
}

const imported = new WeakSet<EnvironmentModuleNode>()
const firsts = new WeakMap<DevEnvironment, Set<EnvironmentModuleNode>>()

/**
 * Modules compiled before anything was known to import them, the earliest first: a page's entries,
 * and any whose importer was still being read.
 */
function first(environment: DevEnvironment): Set<EnvironmentModuleNode> {
	let nodes = firsts.get(environment)
	if (!nodes) firsts.set(environment, (nodes = new Set()))
	return nodes
}

/**
 * Entries whose module a page's entry still leads to: an edit can leave one behind in the graph,
 * and two left behind may import each other, as an entry and its module may.
 */
function liveEntries(environment: DevEnvironment, entries: Entries): Entry[] {
	const graph = environment.moduleGraph
	const early = first(environment)
	const above = new Set<EnvironmentModuleNode>()
	for (const id of entries.keys()) {
		const node = graph.getModuleById(id)
		if (node) above.add(node)
	}
	// The sets grow while they are walked.
	for (const node of above)
		for (const importer of node.importers) {
			imported.add(node)
			above.add(importer)
		}
	const live = new Set<EnvironmentModuleNode>()
	const starts = new Set<EnvironmentModuleNode>()
	const start = (node: EnvironmentModuleNode): void => {
		if (live.has(node)) return
		starts.add(node)
		live.add(node)
		for (const reached of live)
			for (const next of reached.importedModules)
				if (above.has(next)) live.add(next)
	}
	for (const node of above)
		if (node.importers.size === 0 && !imported.has(node)) start(node)
	// What imports an entry is only reached from it, so the one that came first is the entry.
	for (const node of early) if (above.has(node)) start(node)
	for (const node of live) if (!starts.has(node)) early.delete(node)
	return [...entries].flatMap(([id, entry]) => {
		const node = graph.getModuleById(id)
		return node && live.has(node) ? [entry] : []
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

/** The files the StyleX sheet goes into. */
function sheetFiles(bundle: Bundle): {
	files: ReadonlySet<string>
	/** A chunk has the sheet and names no file for it. */
	isInlined: boolean
} {
	const files = new Set<string>()
	let isInlined = false
	for (const chunk of Object.values(bundle)) {
		if (chunk.type !== 'chunk' || !chunk.moduleIds.some(isSheet)) continue
		for (const file of chunk.viteMetadata?.importedCss ?? []) files.add(file)
		isInlined ||= files.size === 0
	}
	// `cssCodeSplit: false` writes one file no chunk names.
	if (files.size === 0 && isInlined)
		for (const file of Object.keys(bundle))
			if (file.endsWith('.css')) files.add(file)
	return { files, isInlined }
}

/** The classes and variables of the rules that none of the stylesheets has. */
function absent(rules: readonly Rule[], sheets: readonly string[]): string[] {
	const words = new Set(
		sheets.flatMap((css) => [...css.matchAll(/[\w-]+/g)].map(([word]) => word)),
	)
	return [
		...new Set(
			rules.map((rule) => rule.key.replace(/^@/, '').replace(/ .*$/, '')),
		),
	].filter((key) => !words.has(key))
}

/** Every class and variable the JavaScript names has to be in the file that page loads. */
function incomplete(
	bundle: Bundle,
	entries: readonly Entry[],
	server: boolean,
): string | undefined {
	for (const chunk of Object.values(bundle))
		if (chunk.type === 'chunk' && chunk.code.includes(PLACEHOLDER))
			return 'The StyleX sheet cannot be imported with `?inline` or `?raw`.'
	const { files, isInlined } = sheetFiles(bundle)
	if (files.size === 0 && !isInlined) return undefined
	// A server build names its CSS and by default leaves the writing to the client's.
	if (server && ![...files].some((file) => file in bundle)) return undefined
	const texts: string[] = []
	for (const file of files) {
		const asset = bundle[file]
		if (asset?.type !== 'asset') continue
		const css =
			typeof asset.source === 'string'
				? asset.source
				: new TextDecoder().decode(asset.source)
		if (css.includes('stylex-sheet-placeholder'))
			return `${file} still holds the StyleX placeholder.`
		texts.push(css)
	}
	if (files.size === 0) return undefined
	const missing = absent(
		entries.flatMap((entry) => entry.rules),
		texts,
	)
	if (missing.length === 0) return undefined
	return `The written stylesheet (${[...files].join(', ')}) lost ${missing.length} StyleX rules: ${missing.slice(0, 5).join(', ')}.`
}

/**
 * A server-rendered page links the client's sheet, so that one has to hold every rule the server
 * names, saying the same. Whichever build ends last compares them.
 */
function uncovered(project: ReadonlyMap<string, Built>): string | undefined {
	const clients = clientsOf(project)
	for (const server of project.values()) {
		if (!server.onServer) continue
		// Which client's sheet its pages link is not known; one of them has to do.
		let least: string | undefined
		for (const client of clients) {
			const problem = lacks(client.entries, server.entries)
			if (problem === undefined) {
				least = undefined
				break
			}
			least ??= problem
		}
		if (least) return least
	}
	return undefined
}

function lacks(client: Entries, server: Entries): string | undefined {
	const known = new Map(
		[...client.values()].flatMap((entry) =>
			entry.rules.map((rule) => [rule.key, rule.css] as const),
		),
	)
	const missing = new Set<string>()
	const different = new Set<string>()
	for (const [id, { rules }] of server)
		for (const { css, key } of rules)
			if (!known.has(key)) missing.add(id)
			else if (known.get(key) !== css) different.add(id)
	if (missing.size > 0)
		return `Only the server renders these modules, so the page's stylesheet lacks their styles: ${[...missing].join(', ')}. Import them from the client too.`
	if (different.size > 0)
		return `The server and the client compile these modules to different styles, and the page has only the client's: ${[...different].join(', ')}. A constant they use comes from a module that is another one on the server.`
	return undefined
}
