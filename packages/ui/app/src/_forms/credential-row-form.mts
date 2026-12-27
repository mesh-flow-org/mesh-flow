import { choice, component, optional } from '@rooted/components'
import { send, type Answer } from '../_shared/api.mts'
import { credentialPath, NoContent, providerKeyPath, providerOfCredential } from '../_shared/settings.mts'
import { CredentialValueForm } from './credential-value-form.mts'
import { showFormLightbox } from './form-lightbox.mts'
import styles from './forms.css'
import { formStatus, type FormEvents } from './form-parts.mts'

/** The `name` of a row's Set or Replace button, which a link to the row presses to open its form. */
export const editButtonName = 'edit'

/** Which credential the row is of, what it can do, and what happens after. */
export interface CredentialRowFormOptions {
	/** The credential to set, replace or remove. */
	readonly name: string
	/** Whether it's stored now: then it's replaced rather than set, and can be removed. */
	readonly stored: boolean
	/**
	 * Whether a value can be sent: not for a provider's key without a provider the config declares,
	 * which would have no origin to tie it to. Such a key can still be removed.
	 */
	readonly settable: boolean
	/** A value of the right shape, for a setting rather than a secret, or `''` for a secret: see `CredentialValueForm`. */
	readonly example: string
	/** Hears `completed` once the credential is set, replaced or removed. */
	readonly on?: FormEvents | undefined
}

/** Removes a credential's value. A provider's key goes through its provider, as it's sent. */
function removeValue(name: string, abortSignal: AbortSignal): Promise<Answer<unknown>> {
	const provider = providerOfCredential(name)
	if (provider === undefined) return send('DELETE', credentialPath(name), {}, NoContent, abortSignal)
	return send('DELETE', providerKeyPath(provider), {}, NoContent, abortSignal)
}

/**
 * A credential row's buttons: Set or Replace opens its value form in a light box, which closes once
 * the value is sent, and Remove removes it straight away.
 */
export const CredentialRowForm = component<CredentialRowFormOptions>({
	name: 'credential-row-form',
	styles,
	onMount({ append, element, create, options, signal: abortSignal }) {
		const { name, stored, settable, example, on } = options
		const action = choice(stored, 'Replace', 'Set')
		const status = formStatus(element)

		const edit = async () => {
			const isCompleted = await showFormLightbox(
				`${action} ${name}`,
				(completed) => [
					create(CredentialValueForm, {
						name,
						stored,
						example,
						on: {
							completed,
						},
					}),
				],
				abortSignal,
			)
			if (isCompleted) on?.completed?.()
		}

		const editButton = element('button', {
			type: 'button',
			name: editButtonName,
			textContent: action,
			aria: {
				label: `${action} ${name}`,
			},
			on: {
				click() {
					void edit()
				},
			},
		})

		const removeButton = element('button', {
			type: 'button',
			textContent: 'Remove',
			aria: {
				label: `Remove ${name}`,
			},
			on: {
				click() {
					void remove()
				},
			},
		})

		// The row's buttons are off while it removes, so a second click can't race the first.
		const rowButtons = [editButton, removeButton]
		const remove = async () => {
			status.textContent = ''
			for (const button of rowButtons) button.disabled = true
			const answer = await removeValue(name, abortSignal)
			for (const button of rowButtons) button.disabled = false
			if (abortSignal.aborted) return
			if (!answer.ok) {
				status.textContent = answer.error
				return
			}
			on?.completed?.()
		}

		append(
			element('div', {
				classes: styles.row,
				children: [optional(settable, editButton), optional(stored, removeButton), status],
			}),
		)
	},
})
