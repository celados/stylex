---
type: Reference
title: "@celados/stylex patches"
description: Every change @celados/stylex makes to upstream @stylexjs/stylex, why, and when it goes.
---

# Patches

Upstream: `@stylexjs/stylex` `0.19.1` (`upstream.json`). Remove a patch when the pinned upstream
version carries the fix, and release a new `-celados.<n>` (or return applications to upstream).

| File | Change | Upstream |
| --- | --- | --- |
| `lib/cjs/stylex.js`, `lib/es/stylex.mjs` | `attrs()` keeps a dynamic custom property's name: it kebab-cased `--x-maxHeight` while the compiled rule reads `var(--x-maxHeight)`, so every multi-word dynamic style was dropped | [facebook/stylex#1711](https://github.com/facebook/stylex/pull/1711) |
