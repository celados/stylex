# @celados/stylex agent guide

This repository builds packages (`@celados/stylex`, `@celados/stylex-unplugin`); it contains no
StyleX source. Read [README](README.md) and [PATCHES.md](PATCHES.md).

- Every patch has a PATCHES.md row with its upstream issue or PR, and an assertion in
  `scripts/verify.ts`.
- Never edit `out/` or `.cache/`; they are generated.
- Every change to a package's published content needs a new `version` in
  `packages/<package>/package.json` (`<upstream>-celados.<n>`).
- `bun run repack && bun run verify` must pass before pushing.
