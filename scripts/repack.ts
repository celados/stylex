// Builds @celados/stylex: the pinned upstream @stylexjs/stylex with patches/ applied, renamed.
// Every file of the upstream package is kept (ESM, CommonJS, types), so it drops in under the
// original name through an npm alias:
//
//   "@stylexjs/stylex": "npm:@celados/stylex@<version>"
//
//   bun scripts/repack.ts            build into out/

import { $ } from 'bun'
import { mkdir, readdir, rm, cp } from 'node:fs/promises'
import path from 'node:path'

const root = path.join(import.meta.dir, '..')
const cache = path.join(root, '.cache')
const out = path.join(root, 'out')
const upstream: { name: string; version: string } = await Bun.file(path.join(root, 'upstream.json')).json()
const manifest = await Bun.file(path.join(root, 'package.json')).json()
if (!manifest.version.startsWith(`${upstream.version}-celados.`))
  throw new Error(`package.json version ${manifest.version} must be ${upstream.version}-celados.<n>`)

await rm(out, { recursive: true, force: true })
await mkdir(out, { recursive: true })
await mkdir(cache, { recursive: true })

const tarball = path.join(cache, `stylex-${upstream.version}.tgz`)
if (!(await Bun.file(tarball).exists())) {
  const meta = await fetch(`https://registry.npmjs.org/${upstream.name.replace('/', '%2f')}/${upstream.version}`)
  if (!meta.ok) throw new Error(`${upstream.name}@${upstream.version}: ${meta.status}`)
  const { dist } = (await meta.json()) as any
  await Bun.write(tarball, await fetch(dist.tarball))
}
await $`tar -xzf ${tarball} -C ${out} --strip-components=1`.quiet()

const applied: string[] = []
const prefix = `${upstream.name.replace('/', '%2F')}@${upstream.version}`
for (const file of (await readdir(path.join(root, 'patches'))).filter((f) => f.endsWith('.patch')).sort()) {
  if (!file.startsWith(prefix)) throw new Error(`patches/${file} does not target ${upstream.name}@${upstream.version}`)
  await $`git apply --unsafe-paths --directory=${path.relative(root, out)} -p1 ${path.join(root, 'patches', file)}`.cwd(root)
  applied.push(file)
}

const pkg = await Bun.file(path.join(out, 'package.json')).json()
const published = {
  ...pkg,
  name: manifest.name,
  version: manifest.version,
  description: `${upstream.name} ${upstream.version} with Celados patches (see PATCHES.md); install as "${upstream.name}": "npm:${manifest.name}@${manifest.version}"`,
  repository: manifest.repository,
  publishConfig: manifest.publishConfig,
  files: [...(pkg.files ?? []), 'PATCHES.md'],
  stylex: { upstream: `${upstream.name}@${upstream.version}`, patches: applied },
}
delete published.scripts
delete published.devDependencies
await Bun.write(path.join(out, 'package.json'), JSON.stringify(published, null, 2) + '\n')
await cp(path.join(root, 'PATCHES.md'), path.join(out, 'PATCHES.md'))
console.log(`${manifest.name}@${manifest.version}: ${upstream.name}@${upstream.version}, ${applied.length} patch(es)`)
