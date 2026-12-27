import { createComponent } from '@rooted/components/elements'
import { CredentialForm } from './credential-form.mts'
import { showFormLightbox } from './form-lightbox.mts'
import { generateHint } from './form-parts.mts'

/**
 * Sets a credential that has no row yet, such as a generated webhook secret, in a light box.
 * Answers whether one was set, once the box closed.
 *
 * ```ts
 * if (await addCredential(abortSignal)) await show()
 * ```
 */
export function addCredential(abortSignal: AbortSignal): Promise<boolean> {
	return showFormLightbox(
		'Add a credential',
		(completed) => [
			createComponent(CredentialForm, {
				hint: `For a webhook secret: ${generateHint}`,
				on: {
					completed,
				},
			}),
		],
		abortSignal,
	)
}
