/** What a process in an image starts with, from its config. */
export interface ImageStart {
	/** `KEY=value` entries, `PATH` among them. */
	readonly environment: readonly string[]
	/** The folder a process starts in. */
	readonly workingDirectory: string
	/** Who a process in it runs as, as `USER` names it. Default: root. */
	readonly user?: string
}

/** An image config's fields for how a process starts, as registries, archives and tools give them. */
export interface ImageConfigFields {
	readonly environment?: readonly string[] | null | undefined
	readonly workingDirectory?: string | null | undefined
	readonly user?: string | null | undefined
}

/**
 * What a process starts with, from an image config's fields. Configs leave `WorkingDir` out, or set
 * it to `''`, when it's the root, and `User` when it's root.
 */
export function imageStartOf(fields: ImageConfigFields): ImageStart {
	const workingDirectory = fields.workingDirectory ?? ''
	const user = fields.user ?? ''
	return {
		environment: fields.environment ?? [],
		workingDirectory: workingDirectory === '' ? '/' : workingDirectory,
		...(user === '' ? {} : { user }),
	}
}
