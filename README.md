# @celados/stylex

A compiler for the [StyleX](https://stylexjs.com) language, for Vite. It is written from scratch:
one package holds the runtime, the Vite plugin and the stylesheet.

- One sheet per program, in one order, whatever order modules load in.
- What it cannot place in the cascade for sure stops the build. Nothing is dropped silently.
- `stylex.props()` returns `{ class, style }`.

[The language](docs/language.md) says what each construct means and which style wins.

## Use

The package is imported as `@stylexjs/stylex`, so libraries written for StyleX share it. It
is on Celados' own registry, which needs no account:

```ini
# .npmrc
@celados:registry=https://npm.celados.com
```

```jsonc
// package.json
{
	"dependencies": { "@stylexjs/stylex": "npm:@celados/stylex@<version>" },
	"overrides": { "@stylexjs/stylex": "npm:@celados/stylex@<version>" },
}
```

```ts
// vite.config.ts: before the framework's plugin
import { stylex } from '@stylexjs/stylex/vite'

export default defineConfig({ plugins: [stylex(), solid()] })
```

```ts
// The entry, or the document component of a server-rendered app
import '@stylexjs/stylex/sheet.css'
```

| Option             | Meaning                                                                          |
| ------------------ | -------------------------------------------------------------------------------- |
| `layers.before`    | Cascade layers that lose to StyleX, in order: a reset, prose styles              |
| `layers.after`     | Layers that beat it                                                              |
| `layers.name`      | Parent of StyleX's own layers (`stylex`)                                         |
| `shadowRoot: true` | Variables are also declared on `:host`, for a sheet mounted only in shadow roots |

Packages that depend on `@stylexjs/stylex` are compiled with the app, without configuration.

## How it is checked

- **The law against a browser.** Random programs are compiled and rendered in Chromium beside a
  reference page that has no StyleX, only plain declarations worked out by an independent
  interpreter of [the language](docs/language.md) (`test/oracle/model.ts`). Every element is
  compared in many states. The suite also feeds itself broken compilers and has to catch each one.
- **What ships, in three engines.** The same comparison in Chromium, WebKit and Firefox, on the
  sheet as Vite's minifier and esbuild write it. Hover and focus are only forced in Chromium;
  elsewhere the states are attributes. WebKit runs on macOS only, so not in CI.
- **The table of properties** against what Chromium does with each overlapping pair.
- **The build checks its own output**: every class and variable the JavaScript names is in the
  sheet its page loads, and a server renders nothing the client's sheet lacks.
- **The dev server** after a series of edits shows what a fresh start would.
- **The page of the dev server** reports elements with two `props()` results that set one property,
  the one mistake no compiler sees.

## Work on it

`bun run check` runs everything; `STYLEX_SEEDS=1,2,3 bun test --max-concurrency 3 test/oracle`
tries other programs.

Issues are welcome; pull requests are open to collaborators only.

## License

[MIT](LICENSE). Not affiliated with Meta. The parts taken from StyleX are listed in
[THIRD-PARTY.md](THIRD-PARTY.md).
