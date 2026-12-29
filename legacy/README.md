---
type: Guide
title: "@celados/stylex"
description: Upstream @stylexjs/stylex and @stylexjs/unplugin with Celados patches, installed under their own names through npm aliases.
---

# @celados/stylex

Two packages, each one pinned upstream version with the fixes Celados depends on
([PATCHES.md](PATCHES.md)). Each is the whole upstream package, renamed, so an application installs
it under the original name through an npm alias and nothing else changes:

| Package | Upstream | Alias |
| --- | --- | --- |
| `@celados/stylex` | `@stylexjs/stylex` (runtime) | `"@stylexjs/stylex": "npm:@celados/stylex@0.19.1-celados.1"` |
| `@celados/stylex-unplugin` | `@stylexjs/unplugin` (bundler plugin) | `"@stylexjs/unplugin": "npm:@celados/stylex-unplugin@0.19.1-celados.1"` |

```json
"dependencies": {
  "@stylexjs/stylex": "npm:@celados/stylex@0.19.1-celados.1",
  "@stylexjs/unplugin": "npm:@celados/stylex-unplugin@0.19.1-celados.1"
}
```

The compiler (`@stylexjs/unplugin`) and libraries such as Glaze resolve `@stylexjs/stylex` to the
runtime package. Glaze declares the same alias, so the application and Glaze share one runtime.
When upstream releases a fix, return that dependency to its upstream name.

Versions are `<upstream>-celados.<n>`, per package. Install from the Celados registry
(`@celados:registry=https://npm.celados.com`).

## Maintenance

Packages live in `packages/<package>/` (`package.json` with name and version, `upstream.json`,
`patches/`); the scripts take package names to limit their scope.

| Task | Command |
| --- | --- |
| Build `out/<package>/` from `upstream.json` and `patches/` | `bun run repack` |
| Install as an alias and assert every patch | `bun run verify` |
| Release | bump `version` in `packages/<package>/package.json` and push to `main` |

A patch is a `git diff` against the published package
(`packages/<package>/patches/<upstream name, / as %2F>@<version>.patch`, the `bun patch` format);
add its behavior to `scripts/verify.ts` and a row to PATCHES.md.
