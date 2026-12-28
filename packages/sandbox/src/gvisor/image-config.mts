import { z } from 'zod'

/** What a process in an unpacked image starts with, from its config. */
export interface ImageStart {
	/** `KEY=value` entries, `PATH` among them. */
	readonly environment: readonly string[]
	readonly workingDirectory: string
}

/**
 * An image config, as Docker Hub serves it and an OCI archive holds it, read as what a process
 * starts with. Configs leave `WorkingDir` out, or set it to `''`, when it's the root.
 */
export const ImageConfig = z
	.object({
		config: z.object({ Env: z.array(z.string()).nullish(), WorkingDir: z.string().nullish() }).nullish(),
	})
	.transform(({ config }): ImageStart => ({
		environment: config?.Env ?? [],
		workingDirectory: config?.WorkingDir === undefined || config.WorkingDir === null || config.WorkingDir === '' ? '/' : config.WorkingDir,
	}))
