import { choice, cssClass, optional } from '@rooted/components'
import { createComponent, type ElementFactory } from '@rooted/components/elements'
import { CredentialRowForm } from '../_forms/credential-row-form.mts'
import styles from './settings.css'
import type { ShownCredential } from './shown-credentials.mts'

/** What a credential's row tells the page it's on. */
export interface CredentialRowEvents {
	/** Once its credential was set, replaced or removed. */
	readonly changed: () => void
}

/**
 * The table row of one credential: its name, marked when the app still needs it, with why when it's
 * stored, its state, and its buttons. The row's `id` is the credential's name, so a link to
 * `#<name>` finds it.
 */
export function credentialRow(element: ElementFactory, credential: ShownCredential, on: CredentialRowEvents): HTMLTableRowElement {
	return element('tr', {
		id: credential.name,
		classes: cssClass(credential.needed, styles.neededRow),
		children: [
			element('td', {
				children: [
					element('code', {
						textContent: credential.name,
					}),
					optional(
						credential.needed,
						element('div', {
							classes: styles.muted,
							textContent: choice(credential.stored, credential.neededBecause, 'Needed before a run can start'),
						}),
					),
				],
			}),
			element('td', {
				textContent: credential.stateText,
			}),
			element('td', {
				children: createComponent(CredentialRowForm, {
					name: credential.name,
					stored: credential.stored,
					settable: credential.settable,
					example: credential.example,
					on: {
						completed: on.changed,
					},
				}),
			}),
		],
	})
}
