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
   and `gap`, `wordWrap` and `overflowWrap`, `pageBreakAfter` and `breakAfter`.
4. `whiteSpace` beats `textWrap`, which it contains only in part.

Merge once. Two `props()` results on one element (two spreads, or a class joined to another) have
no order: which of two rules wins is then up to the sheet. Pass styles on and merge at the element.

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
| an attribute selector, `:not()`, an unlisted pseudo-class                               | 40                                                      |
| structure, then form state (`:first-child` … `:checked` … `:autofill`)                  | 45 to 127                                               |
| `:hover`, `:focus-within`, `:focus`, `:focus-visible`, `:active`                        | 130, 140, 150, 160, 170                                 |
| `@media`                                                                                | 200                                                     |
| `@container`                                                                            | 300                                                     |
| `@starting-style`                                                                       | 400                                                     |

The full table is in `src/compiler/condition.ts`.

- **A compound selector** weighs its heaviest part and a tenth of the rest:
  `:hover:not([data-busy])` is 134. It beats `:hover` and loses to `:active`.
- **`:is()` and `:where()`** weigh as much as their heaviest argument, at least 40. An argument
  with a combinator describes the surroundings and counts 40.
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
- a number gets `px`, or `ms` for a time, unless the property takes plain numbers;
- `transitionProperty` and `willChange` take camelCase names;
- `content` and `hyphenateCharacter` get the quotes they need.

`stylex.firstThatWorks(best, …, safest)` is the only way to write fallbacks.

## Dynamic styles

`(width) => ({ width: width / 2 })` puts each expression in an inline variable (`--x-width`).
Every expression runs exactly once, in the order written. `null` or `undefined` drops the
declaration, as if the style did not set the property. `content` cannot depend on a parameter: read
an attribute with `attr()`.

## What `props()` returns

`{ class, style }`. `style` is an object with CSS property names. A part that would be empty is
left out.

## What is refused

The build stops, with the file and position, where an outcome would be a guess: an unknown or
kebab-case property; a shorthand of unrelated parts (`border`, `background`, `animation`, `all`);
`!important`; an array, a boolean or `undefined` as a value; a definition that depends on something
unknown when compiling, or on a constant the module changes; a definition that is not at the top
level of a module; a key that does not exist in the styles it is read from.
