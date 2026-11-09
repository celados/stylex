// The packages this repository builds: one directory per package under packages/, holding
// `package.json` (name and version only), `upstream.json` (the pinned upstream) and `patches/`.

import { readdir } from 'node:fs/promises'
import path from 'node:path'

export const root = path.join(import.meta.dir, '..')

export interface Pkg {
  id: string
  dir: string
  out: string
  manifest: { name: string; version: string }
  upstream: { name: string; version: string }
}

/** Packages named on the command line, or all of them. */
export async function packages(argv: string[] = process.argv.slice(2)): Promise<Pkg[]> {
  const wanted = argv.filter((a) => !a.startsWith('--'))
  const ids = (await readdir(path.join(root, 'packages'), { withFileTypes: true }))
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
  for (const id of wanted) if (!ids.includes(id)) throw new Error(`unknown package ${id}; have ${ids.join(', ')}`)
  return Promise.all(
    (wanted.length ? wanted : ids).map(async (id) => {
      const dir = path.join(root, 'packages', id)
      return {
        id,
        dir,
        out: path.join(root, 'out', id),
        manifest: await Bun.file(path.join(dir, 'package.json')).json(),
        upstream: await Bun.file(path.join(dir, 'upstream.json')).json(),
      }
    }),
  )
}
