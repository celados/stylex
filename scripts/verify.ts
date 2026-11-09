// Verifies each out/<package> the way applications consume it: installed under the upstream name
// through an npm alias, with every patch's behavior asserted.
//
//   bun scripts/repack.ts && bun scripts/verify.ts [package...]

import { $, Glob } from 'bun'
import { mkdtemp, mkdir, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { packages, type Pkg } from './packages.ts'

async function withConsumer(pkg: Pkg, extra: Record<string, string>, run: (dir: string, alias: string) => Promise<void>) {
  const alias = pkg.upstream.name
  const dir = await mkdtemp(path.join(tmpdir(), 'celados-stylex-'))
  try {
    await $`npm pack --silent --pack-destination ${dir}`.cwd(pkg.out).quiet()
    const tarball = (await Array.fromAsync(new Glob('*.tgz').scan({ cwd: dir })))[0]
    await Bun.write(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: 'consumer',
        private: true,
        type: 'module',
        dependencies: { [alias]: `file:./${tarball}`, ...extra },
      }),
    )
    await $`bun install --linker isolated`.cwd(dir).quiet()
    await run(dir, alias)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

// @celados/stylex: facebook/stylex#1711, a dynamic custom property keeps its name.
async function verifyStylex(pkg: Pkg) {
  await withConsumer(pkg, {}, async (dir, alias) => {
    const check = (attrs: string) => `
const out = ${attrs}([{ $$css: true }, { '--x-maxHeight': '10px', maxHeight: '1px' }]).style;
if (out !== '--x-maxHeight:10px;max-height:1px') { console.error('attrs style:', out); process.exit(1) }`
    await Bun.write(path.join(dir, 'esm.mjs'), `import * as stylex from '${alias}';${check('stylex.attrs')}`)
    await Bun.write(path.join(dir, 'cjs.cjs'), `const stylex = require('${alias}');${check('stylex.attrs')}`)
    await $`node esm.mjs`.cwd(dir)
    await $`node cjs.cjs`.cwd(dir)
  })
  console.log(`verified ${pkg.manifest.name}@${pkg.manifest.version} as ${pkg.upstream.name}: ESM and CommonJS attrs keep custom properties`)
}

// @celados/stylex-unplugin: the StyleX CSS follows build.cssMinify (default on) in production
// builds, an explicit lightningcssOptions.minify wins, and the dev server stays readable.
async function verifyUnplugin(pkg: Pkg) {
  const stylexVersion = (await Bun.file(path.join(import.meta.dir, '..', 'packages/stylex/upstream.json')).json()).version
  await withConsumer(pkg, { '@stylexjs/stylex': stylexVersion, vite: '^8', unplugin: '^2.3.11' }, async (dir) => {
    await mkdir(path.join(dir, 'src'))
    await Bun.write(path.join(dir, 'index.html'), '<!doctype html><script type="module" src="/src/main.js"></script>')
    await Bun.write(
      path.join(dir, 'src/main.js'),
      `import * as stylex from '@stylexjs/stylex'
const s = stylex.create({
  a: { color: { default: 'red', ':hover': 'blue' }, padding: 8, display: 'flex' },
  b: { margin: 4, backgroundColor: 'rgb(255, 0, 0)' },
})
document.body.className = stylex.props(s.a, s.b).className
`,
    )
    await Bun.write(
      path.join(dir, 'vite.config.js'),
      `import stylex from '@stylexjs/unplugin/vite'
const minify = process.env.USER_MINIFY
export default {
  plugins: [stylex({ useCSSLayers: true, ...(minify ? { lightningcssOptions: { minify: minify === 'true' } } : {}) })],
  build: { cssMinify: process.env.CSS_MINIFY !== 'false' },
}
`,
    )
    await Bun.write(
      path.join(dir, 'dev.mjs'),
      `import { createServer } from 'vite'
const server = await createServer({ configFile: './vite.config.js', logLevel: 'silent', server: { host: '127.0.0.1', port: 0 } })
await server.listen()
const base = 'http://127.0.0.1:' + server.httpServer.address().port
await new Promise((r) => setTimeout(r, 500))
await fetch(base + '/src/main.js')
const css = await (await fetch(base + '/virtual:stylex.css')).text()
if (!css.includes('.x20nx6h') || !/\\n\\s+\\.x/.test(css)) { console.error('dev css not readable:', css); process.exit(1) }
process.exit(0)
`,
    )

    const build = async (env: Record<string, string>) => {
      await rm(path.join(dir, 'dist'), { recursive: true, force: true })
      await $`bunx vite build`.cwd(dir).env({ ...process.env, ...env }).quiet()
      const files = (await readdir(path.join(dir, 'dist/assets'))).filter((f) => f.endsWith('.css'))
      return (await Promise.all(files.map((f) => Bun.file(path.join(dir, 'dist/assets', f)).text()))).join('\n')
    }
    const readable = (css: string) => /\n\s+\.x/.test(css)
    const layered = (css: string) => css.includes('@layer priority1') && css.includes('@layer priority2')

    const minified = await build({})
    if (readable(minified) || !layered(minified) || !minified.includes('margin:4px')) throw new Error(`build.cssMinify default: StyleX CSS not minified\n${minified}`)
    const plain = await build({ CSS_MINIFY: 'false' })
    if (!readable(plain) || !layered(plain)) throw new Error(`build.cssMinify false: StyleX CSS must stay readable\n${plain}`)
    const userOff = await build({ USER_MINIFY: 'false' })
    if (!readable(userOff)) throw new Error(`lightningcssOptions.minify false must win\n${userOff}`)
    const userOn = await build({ USER_MINIFY: 'true', CSS_MINIFY: 'false' })
    if (readable(userOn)) throw new Error(`lightningcssOptions.minify true must win\n${userOn}`)
    await $`node dev.mjs`.cwd(dir)
  })
  console.log(`verified ${pkg.manifest.name}@${pkg.manifest.version} as ${pkg.upstream.name}: Vite build minifies the StyleX CSS per build.cssMinify, dev stays readable`)
}

for (const pkg of await packages()) {
  if (pkg.id === 'stylex') await verifyStylex(pkg)
  else if (pkg.id === 'stylex-unplugin') await verifyUnplugin(pkg)
  else throw new Error(`no verification for ${pkg.id}`)
}
