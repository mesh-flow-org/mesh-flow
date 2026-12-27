import { choice, component, optional } from '@rooted/components'
import { send, type Answer } from '../_shared/api.mts'
import { credentialPath, isWebhookCredential, NoContent, providerKeyPath, providerOfCredential } from '../_shared/settings.mts'
import styles from './forms.css'
import { formStatus, submitActions, type FormEvents } from './form-parts.mts'
import { formText } from './form-text.mts'
import { randomSecret } from './random-secret.mts'
import { submitForm } from './submit-form.mts'

/** Which credential the form sets, and what happens after. */
export interface CredentialValueFormOptions {
	/** The credential to set or replace. */
	readonly name: string
	/** Whether it's stored now: then it's replaced rather than set. */
	readonly stored: boolean
	/**
	 * A value of the right shape, such as `https://example.atlassian.net`, or `''`. A credential with
	 * one is a setting rather than a secret, so its value is shown as it's typed.
	 */
	readonly example: string
	/** `completed` once the value is sent. */
	readonly on?: FormEvents | undefined
}

/**
 * Sends a credential's value. A provider's key goes through its provider, which ties it to the
 * origin the config sends it to.
 */
function sendValue(name: string, value: string, abortSignal: AbortSignal): Promise<Answer<unknown>> {
	const provider = providerOfCredential(name)
	if (provider === undefined) return send('PUT', credentialPath(name), { value }, NoContent, abortSignal)
	return send('PUT', providerKeyPath(provider), { key: value }, NoContent, abortSignal)
}

/**
 * Sets or replaces the value of the credential `name`, which goes in and never comes back. A webhook
 * secret can be generated, shown once, to copy into the webhook's settings on the other side.
 */
export const CredentialValueForm = component<CredentialValueFormOptions>({
	name: 'credential-value-form',
	styles,
	onMount({ append, element, options, signal }) {
		const { name, stored, example, on } = options
		const valueType = choice(example === '', 'password', 'text')
		const action = choice(stored, 'Replace', 'Set')
		const status = formStatus(element)
		const value = element('input', {
			name: 'value',
			type: valueType,
			required: true,
			autocomplete: 'off',
			autofocus: true,
			placeholder: example,
			aria: {
				label: `Value of ${name}`,
			},
		})
		const generate = element('button', {
			type: 'button',
			textContent: 'Generate',
			on: {
				click() {
					value.type = 'text'
					value.value = randomSecret()
				},
			},
		})
		append(
			element('form', {
				classes: styles.form,
				children: [
					element('p', {
						classes: styles.fixed,
						children: [
							'Credential ',
							element('code', {
								textContent: name,
							}),
						],
					}),
					optional(
						isWebhookCredential(name),
						element('p', {
							classes: styles.hint,
							textContent: "Generate makes one: copy it into the webhook's settings on the other side before you set it.",
						}),
					),
					element('label', {
						children: [choice(stored, 'New value', 'Value'), value],
					}),
					choice(isWebhookCredential(name), submitActions(element, action, generate), submitActions(element, action)),
					status,
				],
				on: {
					submit: submitForm({
						status,
						abortSignal: signal,
						send: (sent, abortSignal) => sendValue(name, formText(sent, 'value'), abortSignal),
						completed() {
							value.type = valueType
							on?.completed?.()
						},
					}),
				},
			}),
		)
	},
})
