import type { ElementFactory } from '@rooted/components/elements'
import { showLightbox } from './lightbox.mts'

/** What the dialog asks. */
export interface Question {
	/** The question, with what saying yes does. */
	readonly message: string
	/** The label of the button that says yes, such as the action's own name, and the box's title. */
	readonly confirmLabel: string
}

/**
 * Asks `question` in a light box, and answers whether the person said yes once it closes: `false`
 * for Cancel, Close, Escape or a click beside it. Aborting `abortSignal`, such as the page's
 * `signal` when the page is left, answers no and takes the question away.
 *
 * ```ts
 * const isConfirmed = await confirmed(element, {
 * 	message: 'This run started on another build. Continue on it?',
 * 	confirmLabel: 'Continue',
 * }, signal)
 * if (isConfirmed) await continueRun()
 * ```
 */
export async function confirmed(element: ElementFactory, question: Question, abortSignal: AbortSignal): Promise<boolean> {
	const answering = new AbortController()
	// The first answer counts: closing the box after a button answers no, which comes too late.
	const { promise: answered, resolve } = Promise.withResolvers<boolean>()
	const answer = (isConfirmed: boolean) => () => {
		resolve(isConfirmed)
		answering.abort()
	}
	await showLightbox(
		{
			heading: `${question.confirmLabel}?`,
			children: [
				element('p', {
					textContent: question.message,
				}),
				element('div', {
					role: 'group',
					children: [
						element('button', {
							type: 'button',
							textContent: 'Cancel',
							on: {
								click: answer(false),
							},
						}),
						element('button', {
							type: 'button',
							textContent: question.confirmLabel,
							on: {
								click: answer(true),
							},
						}),
					],
				}),
			],
		},
		AbortSignal.any([abortSignal, answering.signal]),
	)
	resolve(false)
	return (await answered) && !abortSignal.aborted
}
