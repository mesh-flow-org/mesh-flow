import { defineConfig } from 'vitest/config'

export default defineConfig({
	test: {
		include: ['test/**/*.{test,spec}.mts'],
		globalSetup: ['./src/_module/global-setup.mts'],
	},
})
