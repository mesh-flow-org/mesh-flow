import { createComponent, type ElementFactory } from '@rooted/components/elements'
import { CredentialForm } from './credential-form.mts'
import { showFormLightbox } from './form-lightbox.mts'
import styles from './forms.css'
import { generateHint } from './form-parts.mts'

/**
 * Sets a credential that has no row yet, such as a generated webhook secret, in a light box.
 * Answers whether one was set, once the box closed.
 *
 * ```ts
 * if (await addCredential(element, abortSignal)) await show()
 * ```
 */
export function addCredential(element: ElementFactory, abortSignal: AbortSignal): Promise<boolean> {
	return showFormLightbox(
		'Add a credential',
		(completed) => [
			element('p', {
				classes: styles.hint,
				textContent: `For a webhook secret: ${generateHint}`,
			}),
			createComponent(CredentialForm, {
				on: {
					completed,
				},
			}),
		],
		abortSignal,
	)
}
