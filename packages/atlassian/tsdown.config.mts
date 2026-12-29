import { defineConfig, type UserConfig } from 'tsdown'

const shared: UserConfig = {
	format: ['esm'],
	treeshake: { moduleSideEffects: 'no-external' },
	dts: true,
	clean: true,
	sourcemap: true,
}

export default defineConfig([
	{
		...shared,
		// Every file in `src/_module` is one public entry point, named after the file.
		entry: ['src/_module/*.mts', '!src/_module/ui.mts'],
		platform: 'node',
	},
	{
		...shared,
		// The views the UI loads in the browser: one file, with rooted and zod left to the UI's import map.
		entry: ['src/_module/ui.mts'],
		platform: 'browser',
		// `.mjs`, as the other build has it.
		fixedExtension: true,
		tsconfig: 'src/ui/tsconfig.json',
		// What the page itself is built for.
		target: 'esnext',
	},
])
