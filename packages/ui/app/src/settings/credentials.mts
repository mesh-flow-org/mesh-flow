import { component } from '@rooted/components'
import { z } from 'zod'
import { CredentialForm } from '../_forms/credential-form.mts'
import { CredentialRowForm, editButtonName } from '../_forms/credential-row-form.mts'
import { showFormLightbox } from '../_forms/form-lightbox.mts'
import { generateHint } from '../_forms/form-parts.mts'
import { keepRows, Table } from '../_layout/table.mts'
import { read, type Answer } from '../_shared/api.mts'
import { errorText } from '../_shared/error-text.mts'
import { ListedProvider } from '../_shared/settings.mts'
import styles from './settings.css'
import { SettingsMenu } from './settings-menu.mts'
import { rowKey, shownCredentials, type ShownCredential } from './shown-credentials.mts'

/**
 * The credentials by name, never their values, and the keys of the app's providers: set or replace
 * one from its row in a light box, remove it, or add another one, such as a generated webhook
 * secret. A refresh keeps the rows that didn't change in place. A stored provider key whose provider
 * the config doesn't declare can only be removed. A link to `#<name>` opens that credential's form.
 */
export const CredentialsPage = component({
	name: 'credentials-page',
	styles,
	async onMount({ append, element, create, signal: abortSignal }) {
		const list = element('div', {
			classes: styles.section,
		})

		const newRow = ({ name, stateText, stored, settable }: ShownCredential) =>
			element('tr', {
				id: name,
				children: [
					element('td', {
						children: element('code', {
							textContent: name,
						}),
					}),
					element('td', {
						textContent: stateText,
					}),
					element('td', {
						children: create(CredentialRowForm, {
							name,
							stored,
							settable,
							on: {
								completed() {
									void showAndFocus(name)
								},
							},
						}),
					}),
				],
			})

		// The rows shown now, by what they show: a refresh keeps the rows that didn't change in place, so a
		// row whose Remove is under way isn't rebuilt, and its request isn't aborted, when another one is done.
		let shownRows = new Map<string, HTMLElement>()
		const rowOf = (credential: ShownCredential) => shownRows.get(rowKey(credential)) ?? newRow(credential)
		const body = element('tbody')
		const table = create(Table, {
			headings: ['Name', 'State', ''],
			rows: body,
		})
		// The hidden attribute goes on a plain element: a component's host always shows its children.
		const tableBox = element('div', {
			hidden: true,
			children: table,
		})
		const problems = element('div')
		const empty = element('p', {
			textContent: 'No credentials yet.',
			hidden: true,
		})
		list.replaceChildren(problems, empty, tableBox)

		const showProblems = (...messages: string[]) => {
			problems.replaceChildren(...messages.map((message) => errorText(element, message)))
		}

		const view = (names: Answer<string[]>, providers: Answer<ListedProvider[]>) => {
			if (!names.ok) {
				showProblems(names.error)
				tableBox.hidden = shownRows.size === 0
				return
			}
			// Without the running engine there are no declared providers: the stored credentials still show.
			const shown = shownCredentials(names.value, providers.ok ? providers.value : [])
			shownRows = new Map(shown.map((credential) => [rowKey(credential), rowOf(credential)]))
			keepRows(body, [...shownRows.values()])
			empty.hidden = shown.length > 0
			tableBox.hidden = shown.length === 0
			showProblems(...(providers.ok ? [] : [`Provider keys can't be set now: ${providers.error}`]))
		}

		// Only the latest refresh is shown, so a slower earlier one can't put older rows back.
		let latestRefresh = 0
		async function show(): Promise<void> {
			latestRefresh += 1
			const refresh = latestRefresh
			const [names, providers] = await Promise.all([
				read('/settings/credentials', z.array(z.string()), abortSignal),
				read('/settings/providers', z.array(ListedProvider), abortSignal),
			])
			if (abortSignal.aborted || refresh !== latestRefresh) return
			view(names, providers)
		}

		/** The Set or Replace button of the credential `name`'s row, if it has one. */
		const editButtonOf = (name: string) =>
			list.querySelector<HTMLButtonElement>(`tr[id="${CSS.escape(name)}"] button[name="${editButtonName}"]`)

		/** Shows the credentials again, then puts focus on `name`'s row, which a change rebuilt. */
		const showAndFocus = async (name: string) => {
			await show()
			editButtonOf(name)?.focus()
		}

		/**
		 * Opens the form of the row the address links to, such as `#provider/anthropic`, and takes the
		 * hash off, so the same link opens it again. The hash is used as it is: a credential's name needs
		 * no URL decoding.
		 */
		const openLinked = () => {
			const linked = location.hash.slice(1)
			if (linked === '') return
			history.replaceState(history.state, '', `${location.pathname}${location.search}`)
			editButtonOf(linked)?.click()
		}

		/** Sets a credential that has no row yet, such as a generated webhook secret, in a light box. */
		const addCredential = async () => {
			const isCompleted = await showFormLightbox(
				'Add a credential',
				(completed) => [
					element('p', {
						classes: styles.muted,
						textContent: `For a webhook secret: ${generateHint}`,
					}),
					create(CredentialForm, {
						on: {
							completed,
						},
					}),
				],
				abortSignal,
			)
			if (isCompleted) await show()
		}

		append(
			create(SettingsMenu),
			element('h1', {
				textContent: 'Credentials',
			}),
			element('p', {
				textContent:
					"Tokens and settings connectors look up, such as github/token, webhook secrets, as webhook/<webhook>, and the keys of the app's providers, as provider/<name>. Sealed on this machine; a value never comes back.",
			}),
			list,
			element('button', {
				type: 'button',
				textContent: 'Add a credential',
				on: {
					click() {
						void addCredential()
					},
				},
			}),
		)
		window.addEventListener('hashchange', openLinked, { signal: abortSignal })
		await show()
		openLinked()
	},
})
