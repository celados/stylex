import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

import { PACKAGES } from './compiler/module.ts'

type Manifest = Partial<
	Record<
		'dependencies' | 'devDependencies' | 'peerDependencies',
		Record<string, string>
	>
>

function manifest(file: string): Manifest {
	// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- package.json, read for optional dependency maps only
	return JSON.parse(readFileSync(file, 'utf8')) as Manifest
}

const uses = (found: Manifest): boolean =>
	[...PACKAGES].some(
		(name) => found.dependencies?.[name] ?? found.peerDependencies?.[name],
	)

/** Installed packages that ship StyleX source: Vite has to hand them to the compiler as they are. */
export function stylexPackages(root: string): string[] {
	const out = new Set(PACKAGES)
	for (let directory = root; ; directory = path.dirname(directory)) {
		const file = path.join(directory, 'package.json')
		if (existsSync(file)) {
			const own = manifest(file)
			const names = Object.keys({ ...own.dependencies, ...own.devDependencies })
			for (const name of names) {
				const installed = locate(name, file)
				if (installed && uses(manifest(installed))) out.add(name)
			}
		}
		if (path.dirname(directory) === directory) return [...out]
	}
}

function locate(name: string, from: string): string | undefined {
	for (const directory of createRequire(from).resolve.paths(name) ?? []) {
		const file = path.join(directory, name, 'package.json')
		if (existsSync(file)) return file
	}
	return undefined
}
