import { z } from 'zod'
import { WorkflowsDescription } from './workflows-description.mts'

/** The file in a built app that says what it is: an {@link AppManifest}. */
export const appManifestFile = 'mesh-flow.json'

/**
 * The folder in a built app that holds what it mounts (`mount`, imported Markdown), one folder per
 * content hash, and next to it `<hash>.headings.json` when the mount has Markdown with headings. The
 * engine makes it read only once the app is unpacked in the sandbox.
 */
export const appMountsFolder = 'mounts'

/**
 * The folder in a built app that holds what a Dockerfile sandbox is built from: the Dockerfile as
 * {@link appImageDockerfile} and the files its `COPY` steps take under {@link appImageContext}. The
 * engine builds the image from it and leaves it out of the version it keeps, so no run gets it.
 */
export const appImageFolder = 'image'

/** The Dockerfile of a Dockerfile sandbox, in a built app. */
export const appImageDockerfile = `${appImageFolder}/Dockerfile`

/** The build context of a Dockerfile sandbox, in a built app: only the files its `COPY` steps take. */
export const appImageContext = `${appImageFolder}/context`

/** What a built app's Dockerfile sandbox is built from, in {@link appImageFolder}. */
export const AppImageSource = z.object({
	/** The SHA-256, in hex, of the Dockerfile and the files of its build context. */
	hash: z.string().regex(/^[0-9a-f]{64}$/),
})
export type AppImageSource = z.infer<typeof AppImageSource>

/** The platform a built app's native dependencies were installed for, as Node names it. */
export const AppPlatform = z.object({
	os: z.literal('linux'),
	cpu: z.enum(['x64', 'arm64']),
})
export type AppPlatform = z.infer<typeof AppPlatform>

/**
 * What `mesh-flow build` writes next to a built app, and what the engine reads from a deployed one:
 * the file to start with `node`, the platform it was built for, and what the app declares. The
 * engine never runs the app to learn it.
 */
export const AppManifest = z.object({
	/** The built entry file, relative to the app's folder. */
	entry: z.string().min(1),
	platform: AppPlatform,
	description: WorkflowsDescription,
	/** What its sandbox image is built from, for an app whose sandbox is a Dockerfile. */
	imageSource: AppImageSource.optional(),
	/** When it was built, as an ISO time. */
	builtAt: z.iso.datetime(),
})
export type AppManifest = z.infer<typeof AppManifest>
