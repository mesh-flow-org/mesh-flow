/**
 * One step of a {@link Dockerfile}, in the order the file has them. A `run` is a shell command as
 * text, or a program and its arguments when the file writes it as a JSON array. The values of
 * `workdir`, `user`, `env` and `arg` are as written, with their quotes and escapes, for the build to
 * read as it expands their variables.
 */
export type DockerfileStep =
	| { readonly kind: 'run'; readonly command: string | readonly string[]; readonly line: number }
	| { readonly kind: 'copy'; readonly sources: readonly string[]; readonly destination: string; readonly line: number }
	| { readonly kind: 'workdir'; readonly path: string; readonly line: number }
	| { readonly kind: 'user'; readonly user: string; readonly line: number }
	| { readonly kind: 'env'; readonly variables: Readonly<Record<string, string>>; readonly line: number }
	| { readonly kind: 'arg'; readonly name: string; readonly defaultValue: string | undefined; readonly line: number }

/**
 * A Dockerfile in the subset every sandbox backend builds the same: one stage, from one base image,
 * with its steps. Line numbers count from 1.
 */
export interface Dockerfile {
	/** The image the `FROM` names, such as `node:26-bookworm`. */
	readonly base: string
	/** Its steps after the `FROM`, in order. */
	readonly steps: readonly DockerfileStep[]
}
