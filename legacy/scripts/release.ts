// Publishes each out/<package> to the Celados registry unless that version is already there.
// A published version is immutable: changing patches requires a new -celados.<n>.
//
//   bun scripts/repack.ts && bun scripts/verify.ts && bun scripts/release.ts [package...] [--dry-run]

import { $ } from 'bun'
import { packages, root } from './packages.ts'

const registry: string = (await Bun.file(`${root}/package.json`).json()).publishConfig.registry
const dryRun = process.argv.includes('--dry-run')

for (const { out } of await packages()) {
  const pkg = await Bun.file(`${out}/package.json`).json()
  const existing = await $`npm view ${`${pkg.name}@${pkg.version}`} version --registry ${registry}`
    .cwd(out)
    .nothrow()
    .quiet()
  if (existing.exitCode === 0 && existing.text().trim() === pkg.version) {
    console.log(`${pkg.name}@${pkg.version} is already published; bump the version to release changes`)
    continue
  }

  // -celados.<n> is a prerelease by semver; it is still the version consumers should get.
  const args = ['publish', '--access', 'public', '--tag', 'latest', '--registry', registry, ...(dryRun ? ['--dry-run'] : [])]
  await $`npm ${args}`.cwd(out)
  console.log(`${dryRun ? 'dry run: ' : ''}published ${pkg.name}@${pkg.version}`)
}
