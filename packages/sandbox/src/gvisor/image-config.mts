import { imageStartOf, type ImageStart } from '@mesh-flow/sandbox-image'
import { z } from 'zod'

/**
 * An image config, as Docker Hub serves it and an OCI archive holds it, read as what a process
 * starts with.
 */
export const ImageConfig = z
	.object({
		config: z.object({ Env: z.array(z.string()).nullish(), WorkingDir: z.string().nullish(), User: z.string().nullish() }).nullish(),
	})
	.transform(({ config }): ImageStart =>
		imageStartOf({ environment: config?.Env, workingDirectory: config?.WorkingDir, user: config?.User }),
	)
