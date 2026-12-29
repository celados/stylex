import type { InlineConfig } from 'vite'

import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { stylex, type StylexOptions } from '../../src/vite.ts'

export type Files = Readonly<Record<string, string>>
export type Project = {
	root: string
	write: (files: Files) => Promise<void>
	remove: (file: string) => Promise<void>
	config: (options?: StylexOptions) => InlineConfig
	[Symbol.asyncDispose]: () => Promise<void>
}

const HTML =
	'<!doctype html><link rel="icon" href="data:,"><body><script type="module" src="/main.ts"></script></body>'

/** A throwaway app on disk, with this checkout as its `@stylexjs/stylex`. */
export async function project(files: Files): Promise<Project> {
	const root = await realpath(await mkdtemp(path.join(tmpdir(), 'stylex-')))
	const write = async (more: Files) => {
		for (const [name, text] of Object.entries(more)) {
			await mkdir(path.dirname(path.join(root, name)), { recursive: true })
			await writeFile(path.join(root, name), text)
		}
	}
	await write({
		'package.json': '{"name":"app","type":"module"}',
		'index.html': HTML,
		...files,
	})
	return {
		root,
		write,
		remove: (file) => rm(path.join(root, file)),
		config: (options) => ({
			root,
			configFile: false,
			logLevel: 'silent',
			cacheDir: path.join(root, '.vite'),
			plugins: [stylex(options)],
			resolve: {
				alias: [
					{
						find: /^@stylexjs\/stylex$/,
						replacement: path.resolve(
							import.meta.dirname,
							'../../src/stylex.ts',
						),
					},
				],
			},
		}),
		[Symbol.asyncDispose]: () => rm(root, { recursive: true, force: true }),
	}
}
