---
type: Guide
title: "@celados/stylex"
description: Upstream @stylexjs/stylex with Celados patches, installed under its own name through an npm alias.
---

# @celados/stylex

`@stylexjs/stylex` at one pinned upstream version with the fixes Celados depends on
([PATCHES.md](PATCHES.md)). It is the whole upstream package (ESM, CommonJS, types), renamed, so
an application installs it under the original name and nothing else changes:

```json
"dependencies": {
  "@stylexjs/stylex": "npm:@celados/stylex@0.19.1-celados.1"
}
```

The compiler (`@stylexjs/unplugin`) and libraries such as Glaze resolve `@stylexjs/stylex` to it.
Glaze declares the same alias, so the application and Glaze share one runtime. When upstream
releases the fix, return the dependency to `@stylexjs/stylex`.

Versions are `<upstream>-celados.<n>`. Install from the Celados registry
(`@celados:registry=https://npm.celados.com`).

## Maintenance

| Task | Command |
| --- | --- |
| Build `out/` from `upstream.json` and `patches/` | `bun run repack` |
| Install as an alias and assert every patch, ESM and CommonJS | `bun run verify` |
| Release | bump `version` in `package.json` and push to `main` |

A patch is a `git diff` against the published package (`patches/@stylexjs%2Fstylex@<version>.patch`,
the `bun patch` format); add its behavior to `scripts/verify.ts`.
