---
type: Reference
title: The StyleX language, as this compiler defines it
description: >
  What every construct means and which declaration wins. test/oracle/model.ts is this page as an
  interpreter; a browser compares its answers with the compiled sheet.
when: >
  Writing styles whose outcome is not obvious, changing the compiler, or reviewing either.
---

# The language

A program is a set of modules and one stylesheet. The sheet is a function of the set: neither the
order modules were compiled in nor an earlier version of a file shows in it.

## Which style wins

`stylex.props(a, b, c)` merges left to right, property by property.

1. **The last style that sets a property decides all of it**, its conditions included. A `null`
   value takes back what earlier styles set.
2. **A narrower property beats a wider one, whatever the order**: `paddingTop` beats `padding`,
   `marginLeft` beats `marginInlineStart` beats `marginInline` beats `margin`. The ranks come from
   Chromium's own shorthand table (`scripts/generate-properties.ts`).
3. The block axis is vertical, so `marginBlockStart` and `marginTop` are one property under two
   names, and the later one wins by rule 1. So are the old and new names of a property: `gridGap`
   and `gap`, `wordWrap` and `overflowWrap`.
4. `whiteSpace` beats `textWrap`, which it contains only in part.

Merge once. Two `props()` results on one element (two spreads, or a class joined to another) have
no order: which of two rules wins is then up to the sheet. Pass styles on and merge at the element.
The dev server's page reports an element that has two and sets one property twice, in the console.
It cannot see a `null` that was meant to take back a style of the other result, nor inside shadow
roots.

## Conditions

```ts
color: { default: 'black', ':hover': 'blue', '@media (forced-colors: active)': 'CanvasText' }
```

Of the branches that hold, the **heaviest** wins; of equals, the one written last. The place of a
branch does not matter otherwise. Nested conditions add up. Specificity never decides: each rule
has that of one class.

| Condition                                                                               | Weight                                                  |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `default`                                                                               | 0                                                       |
| `stylex.when.ancestor` / `descendant` / `anySibling` / `siblingBefore` / `siblingAfter` | 10 / 15 / 20 / 30 / 40, plus a hundredth of the state's |
| `@supports`                                                                             | 30                                                      |
| an attribute selector, `:not()`, a state without a place of its own (`:open`)           | 40                                                      |
| structure, then form state (`:first-child` … `:checked` … `:autofill`)                  | 45 to 127                                               |
| `:hover`, `:focus-within`, `:focus`, `:focus-visible`, `:active`                        | 130, 140, 150, 160, 170                                 |
| `@media`                                                                                | 200                                                     |
| `@container`                                                                            | 300                                                     |
| `@starting-style`                                                                       | 400                                                     |

The full table is in `src/compiler/condition.ts`.

- **A compound selector** weighs its heaviest part and a tenth of the rest:
  `:hover:not([data-busy])` is 134. It beats `:hover` and loses to `:active`.
- **`:is()` and `:where()`** weigh as much as their heaviest argument, at least 40. In an argument
  a type (`div`) weighs nothing and a class or an id 40. An argument with a combinator describes
  the surroundings and counts 40.
- **The last `@media` that holds decides**, whatever is nested in the ones before it: a branch of
  an at-rule is at least as heavy as every branch of the same at-rule written before it in one
  object. So a forced-colors branch written last also wins on hover:

  ```ts
  color: {
    default: ink,
    '@media (hover: hover)': { default: null, ':hover': strong }, // 330
    '@media (forced-colors: active)': 'CanvasText',               // 200, raised to 330, and later
  }
  ```

- A `null` branch declares nothing: the next heaviest that holds applies.
- A condition goes inside a property. Only a pseudo-element holds a block of styles.
- The surroundings of an element are `stylex.when.*` with a marker. A combinator in a condition
  key is refused.

A variable (`defineVars`, `createTheme`) can vary by `@media` and `@supports` under the same rules
and needs a `default`.

## Values

A value reaches the sheet as written, except:

- whitespace is collapsed;
- a number gets `px`, or `ms` for a time, unless the property takes plain numbers. A variable named
  through its group, `[vars.size]: 20`, takes it as its type writes it (`stylex.types.length`: `px`);
  one without a type, or named by itself (`'--size': 20`), stays plain. A plain number for a
  variable that turns out to be registered as something else stops the build;
- a registered variable takes only what its type can be. A browser drops the rest without a word, so
  what is of another type stops the build: `20dp` or `100% - 10px` for a length, `1turn / 90deg` (a
  plain number) for an angle, `redd` for a color. The fallback of a `var()` is judged like the rest;
- `transitionProperty` and `willChange` take camelCase names;
- `content` and `hyphenateCharacter` get the quotes they need.

`stylex.firstThatWorks(best, …, safest)` is the only way to write fallbacks. A browser accepts a
value with `var()` before it knows the variable, so only one more value can follow it. That one is
written as the property takes it, quotes and units included.

`stylex.types.*` registers a variable's type, so the browser can animate it. A browser ignores
registrations inside a shadow root: there (`shadowRoot: true`) such a variable works and does not
animate, unless the document has the sheet too.

## When definitions run

A definition is evaluated when compiling, as JavaScript would once every module it needs has run.
So it may read a constant written further down the file, or one of a module that imports it back,
where the running program would throw. An import keeps its place and its side effects even when
only styles used it.

Constants are followed through imports, `export *`, small functions, `map`, `join`, `slice` and
`Array.from({ length }, fn)`. What cannot be followed is refused.

An object or array a style reads is **frozen where it is declared**, all the way down, so the
running program always has what its styles were compiled from. Whatever writes into it throws there
and then, by whichever name it got hold of it; one written in a statement of the module's own
(`sizes.big = 3`) already stops the build. What no style reads is left alone.

A function kept in a constant (`const size = from(sizes)`) may remember strings, numbers and
constants that have a name at the top level. One that keeps an object of its own, which nothing
could freeze, stops the build.

Only the module that declares an object can freeze it in time. So another module's object is read
only from a definition: export it from `stylex.defineConsts()`, which returns a frozen copy. Strings
and numbers can be imported from anywhere.

One change is not seen: code that writes into what `create`, `defineVars` or `createTheme`
returned.

## Dynamic styles

`(width) => ({ width: width / 2 })` puts each expression in an inline variable (`--x-width`).
Every expression runs exactly once, in the order written. `null` or `undefined` declares nothing,
as `null` does in a static style: what earlier styles set is taken back too. `content` cannot
depend on a parameter: read an attribute with `attr()`. A run-time `inherit`, `initial`, `unset` or
`revert`, or a number where the property takes none, throws: the variable cannot carry it. So does a string of
digits without a unit for a registered variable that needs one.

## What `props()` returns

`{ class, style }`. `style` is an object with CSS property names. A part that would be empty is
left out.

## What is refused

The build stops, with the file and position, where an outcome would be a guess: an unknown or
kebab-case property, unset with `null` or not; a shorthand of unrelated parts (`border`,
`background`, `animation`, `all`);
`pageBreak*`, whose keywords mean something else than `break*`; a pseudo-class or pseudo-element the
compiler does not know, at any depth, which a browser would drop without a word;
`!important`; a comment in a value; a theme's value of another type than its variable; an array, a boolean or `undefined` as a value; a definition that depends on something
unknown when compiling, or on a constant the module changes; a definition that is not at the top
level of a module; a key that does not exist in the styles it is read from, when the key is known.
