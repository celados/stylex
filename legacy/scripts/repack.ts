// Builds each package under packages/: the pinned upstream package with its patches/ applied,
// renamed. Every file of the upstream package is kept, so it drops in under the original name
// through an npm alias:
//
//   "@stylexjs/stylex": "npm:@celados/stylex@<version>"
//   "@stylexjs/unplugin": "npm:@celados/stylex-unplugin@<version>"
//
//   bun scripts/repack.ts [package...]   build into out/<package>/

import { $ } from 'bun'
import { mkdir, readdir, rm, cp } from 'node:fs/promises'
import path from 'node:path'
import { packages, root } from './packages.ts'

const cache = path.join(root, '.cache')
const rootManifest = await Bun.file(path.join(root, 'package.json')).json()
const top = (await $`git rev-parse --show-toplevel`.cwd(root).text()).trim()
await mkdir(cache, { recursive: true })

for (const { dir, out, manifest, upstream } of await packages()) {
  if (!manifest.version.startsWith(`${upstream.version}-celados.`))
    throw new Error(`${manifest.name} version ${manifest.version} must be ${upstream.version}-celados.<n>`)

  await rm(out, { recursive: true, force: true })
  await mkdir(out, { recursive: true })

  const tarball = path.join(cache, `${upstream.name.replace('/', '__')}-${upstream.version}.tgz`)
  if (!(await Bun.file(tarball).exists())) {
    const meta = await fetch(`https://registry.npmjs.org/${upstream.name.replace('/', '%2f')}/${upstream.version}`)
    if (!meta.ok) throw new Error(`${upstream.name}@${upstream.version}: ${meta.status}`)
    const { dist } = (await meta.json()) as any
    await Bun.write(tarball, await fetch(dist.tarball))
  }
  await $`tar -xzf ${tarball} -C ${out} --strip-components=1`.quiet()

  const applied: string[] = []
  const prefix = `${upstream.name.replace('/', '%2F')}@${upstream.version}`
  const patches = path.join(dir, 'patches')
  for (const file of (await readdir(patches)).filter((f) => f.endsWith('.patch')).sort()) {
    if (!file.startsWith(prefix)) throw new Error(`${patches}/${file} does not target ${upstream.name}@${upstream.version}`)
    // From the top of the work tree: in a subdirectory `git apply` skips the patch and exits 0.
    await $`git apply --unsafe-paths --directory=${path.relative(top, out)} -p1 ${path.join(patches, file)}`.cwd(top)
    applied.push(file)
  }

  const pkg = await Bun.file(path.join(out, 'package.json')).json()
  const published = {
    ...pkg,
    name: manifest.name,
    version: manifest.version,
    description: `${upstream.name} ${upstream.version} with Celados patches (see PATCHES.md); install as "${upstream.name}": "npm:${manifest.name}@${manifest.version}"`,
    repository: rootManifest.repository,
    publishConfig: rootManifest.publishConfig,
    files: [...(pkg.files ?? []), 'PATCHES.md'],
    stylex: { upstream: `${upstream.name}@${upstream.version}`, patches: applied },
  }
  delete published.scripts
  delete published.devDependencies
  await Bun.write(path.join(out, 'package.json'), JSON.stringify(published, null, 2) + '\n')
  await cp(path.join(root, 'PATCHES.md'), path.join(out, 'PATCHES.md'))
  console.log(`${manifest.name}@${manifest.version}: ${upstream.name}@${upstream.version}, ${applied.length} patch(es)`)
}
