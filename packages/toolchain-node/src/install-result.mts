import { toPrompt } from '@mesh-flow/core'

/** How an install went. */
export type InstallState = 'installed' | 'nothing to install' | 'failed' | 'not handled'

/** How an install went, as the install tool hands it back: plain data, so a run's events hold it. */
export interface InstallOutcome {
	readonly state: InstallState
	/** A sentence that says so, for a developer's prompt. */
	readonly detail: string
}

/** How the install went, and in a prompt, a sentence that says so. */
export interface InstallResult extends InstallOutcome {
	[toPrompt](): string
}

/** The outcome as a result, which renders as its sentence in a prompt. */
export function resultOf(outcome: InstallOutcome): InstallResult {
	return Object.freeze({ state: outcome.state, detail: outcome.detail, [toPrompt]: () => outcome.detail })
}
