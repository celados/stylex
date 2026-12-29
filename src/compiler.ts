import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import type { VarOptions } from './compiler/globals.ts'

import { StylexError } from './compiler/error.ts'
import { type Program, Unresolved } from './compiler/evaluate.ts'
import { type Module, PACKAGES, parseModule } from './compiler/module.ts'
import { type Transformed, transformModule } from './compiler/transform.ts'

export { StylexError } from './compiler/error.ts'
export type { Rule } from './compiler/rule.ts'
export { type LayerOptions, renderSheet } from './compiler/sheet.ts'
export type { Transformed } from './compiler/transform.ts'

export type Resolve = (
	specifier: string,
	importer: string,
) => Promise<string | null>

const strip = (id: string): string => id.replace(/[?#].*$/, '')
/** The file a resolved id reads. Any query but Vite's own version stamps loads something else. */
const source = (id: string): string => id.replace(/\?(?:[vt]=[\w.-]+&?)+$/, '')

/** Compiles modules of one program. Holds parsed files and evaluated constants, nothing else. */
export class Compiler {
	readonly #modules = new Map<string, Module>()
	readonly #resolved = new Map<string, string | null>()
	readonly #packages = new Map<string, { name: string; root: string }>()
	readonly #program: Program

	constructor(options: VarOptions = {}) {
		this.#program = {
			...options,
			values: new Map(),
			fileId: (file) => this.#fileId(file),
			load: (specifier, importer) => this.#load(specifier, importer),
		}
	}

	/** Null when the module does not use StyleX. */
	async transform(
		file: string,
		code: string,
		resolve: Resolve,
	): Promise<Transformed | null> {
		if (![...PACKAGES].some((name) => code.includes(name))) return null
		const own = strip(file)
		if (this.#modules.get(own)?.code !== code) {
			this.forget(own)
			this.#modules.set(own, parseModule(own, code))
		}
		for (;;) {
			const module = this.#modules.get(own) ?? parseModule(own, code)
			try {
				return transformModule(this.#program, module)
			} catch (error) {
				if (!(error instanceof Unresolved)) throw error
				const { importer, specifier } = error
				const found = await resolve(specifier, importer)
				this.#resolved.set(`${importer}\0${specifier}`, found && source(found))
			}
		}
	}

	/** Drops what a changed file contributed, and every value that may have read it. */
	forget(file: string): void {
		this.#modules.delete(strip(file))
		this.#program.values.clear()
	}

	/** After files were added or removed, a specifier may lead elsewhere. */
	forgetResolutions(): void {
		this.#resolved.clear()
		this.#program.values.clear()
	}

	#load(specifier: string, importer: string): Module {
		const id = `${importer}\0${specifier}`
		const file = this.#resolved.get(id)
		if (file === undefined) throw new Unresolved(specifier, importer)
		if (file === null)
			throw new StylexError(
				`Cannot resolve \`${specifier}\` from ${importer}, or this build leaves it external.`,
			)
		const known = this.#modules.get(file)
		if (known) return known
		if (!/\.[cm]?[jt]sx?$/.test(file) || !existsSync(file))
			throw new StylexError(
				`\`${specifier}\` is not a module the compiler can read (${file}).`,
			)
		const module = parseModule(file, readFileSync(file, 'utf8'))
		this.#modules.set(file, module)
		return module
	}

	#fileId(file: string): string {
		const directory = path.dirname(file)
		let found = this.#packages.get(directory)
		if (!found) {
			let root = directory
			while (!existsSync(path.join(root, 'package.json'))) {
				const parent = path.dirname(root)
				if (parent === root)
					throw new StylexError(`No package.json above ${file}.`)
				root = parent
			}
			const manifest: unknown = JSON.parse(
				readFileSync(path.join(root, 'package.json'), 'utf8'),
			)
			const name =
				typeof manifest === 'object' && manifest !== null && 'name' in manifest
					? String(manifest.name)
					: ''
			found = { name, root }
			this.#packages.set(directory, found)
		}
		return `${found.name}:${path.relative(found.root, file).split(path.sep).join('/')}`
	}
}
