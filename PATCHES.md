---
type: Reference
title: "@celados/stylex patches"
description: Every change @celados/stylex and @celados/stylex-unplugin make to their upstream packages, why, and when it goes.
---

# Patches

Each package pins one upstream version (`packages/<package>/upstream.json`): `@celados/stylex` is
`@stylexjs/stylex` `0.19.1`, `@celados/stylex-unplugin` is `@stylexjs/unplugin` `0.19.1`. Remove a
patch when the pinned upstream version carries the fix, and release a new `-celados.<n>` (or return
applications to upstream).

| Package | File | Change | Upstream |
| --- | --- | --- | --- |
| `@celados/stylex` | `lib/cjs/stylex.js`, `lib/es/stylex.mjs` | `attrs()` keeps a dynamic custom property's name: it kebab-cased `--x-maxHeight` while the compiled rule reads `var(--x-maxHeight)`, so every multi-word dynamic style was dropped | [facebook/stylex#1711](https://github.com/facebook/stylex/pull/1711) |
| `@celados/stylex-unplugin` | `lib/core.js`, `lib/es/core.mjs`, `lib/vite.js`, `lib/es/vite.mjs` | The collected StyleX CSS is appended after Vite's CSS minification and lightningcss never got `minify`, so it shipped pretty-printed (about 25% larger). Production builds now minify it: Vite follows `build.cssMinify`, other bundlers follow `NODE_ENV=production`; an explicit `lightningcssOptions.minify` wins and the dev server stays readable | [facebook/stylex#2023](https://github.com/facebook/stylex/issues/2023) |
