import { showLightbox } from '../_layout/lightbox.mts'

/**
 * Shows a form in a light box until the person closes it, `abortSignal` aborts, or the form calls
 * the `completed` it's handed, which closes the box. Answers whether the form completed, once the
 * box closed and focus went back where it was.
 *
 * ```ts
 * const isCompleted = await showFormLightbox('Add a credential', (completed) => [
 * 	create(CredentialForm, {
 * 		on: {
 * 			completed,
 * 		},
 * 	}),
 * ], abortSignal)
 * if (isCompleted) await show()
 * ```
 */
export async function showFormLightbox(
	heading: string,
	form: (completed: () => void) => readonly (Node | string)[],
	abortSignal: AbortSignal,
): Promise<boolean> {
	const untilCompleted = new AbortController()
	const completed = () => {
		untilCompleted.abort()
	}
	await showLightbox(
		{
			heading,
			children: form(completed),
		},
		AbortSignal.any([abortSignal, untilCompleted.signal]),
	)
	return untilCompleted.signal.aborted
}
