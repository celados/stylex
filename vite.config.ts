import { ignore, tsrsDts, withHarness } from '@celados/harness'
import { defineConfig } from 'vite-plus'

// Lint, format and staged checks: `harness @skill` explains the presets
// (solid, convex, react, ...), rules({ ..., reason }) and ignore().
export default defineConfig(
	withHarness(
		{
			pack: {
				entry: {
					stylex: 'src/stylex.ts',
					vite: 'src/vite.ts',
					compiler: 'src/compiler.ts',
				},
				format: 'esm',
				platform: 'node',
				dts: await tsrsDts(),
				clean: true,
				deps: { neverBundle: [/^vite/, /^rolldown/] },
			},
		},
		ignore(
			'legacy/**',
			'src/types/css.ts',
			'src/types/stylex.ts',
			'src/types/vars.ts',
			'src/compiler/property-table.ts',
		),
	),
)
