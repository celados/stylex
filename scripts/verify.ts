// Verifies out/ the way applications consume it: installed under the upstream name through an
// npm alias, loaded through both ESM and CommonJS, with every patch's behavior asserted.
//
//   bun scripts/repack.ts && bun scripts/verify.ts

import { $, Glob } from 'bun'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

const out = path.join(import.meta.dir, '..', 'out')
const pkg = await Bun.file(path.join(out, 'package.json')).json()
const upstream = pkg.stylex.upstream.replace(/@[^@]+$/, '')

const consumer = await mkdtemp(path.join(tmpdir(), 'celados-stylex-'))
try {
  await $`npm pack --silent --pack-destination ${consumer}`.cwd(out).quiet()
  const tarball = (await Array.fromAsync(new Glob('*.tgz').scan({ cwd: consumer })))[0]
  await Bun.write(
    path.join(consumer, 'package.json'),
    JSON.stringify({ name: 'consumer', private: true, type: 'module', dependencies: { [upstream]: `file:./${tarball}` } }),
  )
  await $`bun install --linker isolated`.cwd(consumer).quiet()

  // facebook/stylex#1711: a dynamic custom property keeps its name (no kebab-casing).
  const check = (attrs: string) => `
const out = ${attrs}([{ $$css: true }, { '--x-maxHeight': '10px', maxHeight: '1px' }]).style;
if (out !== '--x-maxHeight:10px;max-height:1px') { console.error('attrs style:', out); process.exit(1) }`
  await Bun.write(path.join(consumer, 'esm.mjs'), `import * as stylex from '${upstream}';${check('stylex.attrs')}`)
  await Bun.write(path.join(consumer, 'cjs.cjs'), `const stylex = require('${upstream}');${check('stylex.attrs')}`)
  await $`node esm.mjs`.cwd(consumer)
  await $`node cjs.cjs`.cwd(consumer)
  console.log(`verified ${pkg.name}@${pkg.version} as ${upstream}: ESM and CommonJS attrs keep custom properties`)
} finally {
  await rm(consumer, { recursive: true, force: true })
}
