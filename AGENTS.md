# @celados/stylex agent guide

A compiler for the StyleX language, for Vite. [README](README.md) has the setup,
[the language](docs/language.md) what each construct means and which style wins.

- **Wrong output must not be silent.** What the compiler cannot place in the cascade for sure is an
  error, never a guess or a dropped rule.
- `docs/language.md` is the law, `test/oracle/model.ts` the same law as an interpreter. A change to
  what a style means changes both and the compiler. The model imports nothing from `src/`: a
  mistake they share is one no comparison can show.
- A new kind of condition, value or property goes into `test/oracle/generate.ts`, or it is not
  covered. Turn the new code off once and see the oracle fail.
- A fixed bug leaves a test that fails without the fix.
- `props()` is one implementation (`src/merge.ts`) for build and run time.
- Out of scope: other bundlers, run-time injection, a CLI, React's `className`.
- `src/compiler/property-table.ts` is generated: `bun scripts/generate-properties.ts`.
- Before pushing: `bun run check`. A change to what is published needs a new `version`; a push to
  `main` publishes it, prereleases under `next`.
- `legacy/` is the upstream repack that apps not yet moved still use. It is not built any more.
