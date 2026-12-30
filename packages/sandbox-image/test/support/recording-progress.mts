import type { Progress, ProgressListener } from '../../src/progress.mts'

/** A progress listener that keeps every update it hears, in order. */
export function recordingProgress(): { readonly updates: Progress[]; readonly progress: ProgressListener } {
	const updates: Progress[] = []
	return {
		updates,
		progress: (update) => {
			updates.push(update)
		},
	}
}
