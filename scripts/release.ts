// Publishes out/ to the Celados registry unless that version is already there.
// A published version is immutable: changing patches requires a new -celados.<n>.
//
//   bun scripts/repack.ts && bun scripts/verify.ts && bun scripts/release.ts [--dry-run]

import { $ } from 'bun'
import path from 'node:path'

const out = path.join(import.meta.dir, '..', 'out')
const pkg = await Bun.file(path.join(out, 'package.json')).json()
const registry: string = pkg.publishConfig.registry
const dryRun = process.argv.includes('--dry-run')

const existing = await $`npm view ${`${pkg.name}@${pkg.version}`} version --registry ${registry}`
  .cwd(out)
  .nothrow()
  .quiet()
if (existing.exitCode === 0 && existing.text().trim() === pkg.version) {
  console.log(`${pkg.name}@${pkg.version} is already published; bump the version to release changes`)
  process.exit(0)
}

// -celados.<n> is a prerelease by semver; it is still the version consumers should get.
const args = ['publish', '--access', 'public', '--tag', 'latest', '--registry', registry, ...(dryRun ? ['--dry-run'] : [])]
await $`npm ${args}`.cwd(out)
console.log(`${dryRun ? 'dry run: ' : ''}published ${pkg.name}@${pkg.version}`)
