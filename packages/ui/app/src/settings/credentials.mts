import { component, cssClass, optional } from '@rooted/components'
import { z } from 'zod'
import { CredentialForm } from '../_forms/credential-form.mts'
import { CredentialRowForm } from '../_forms/credential-row-form.mts'
import { showLightbox } from '../_layout/lightbox.mts'
import { keepRows, Table } from '../_layout/table.mts'
import { read, type Answer } from '../_shared/api.mts'
import { errorText } from '../_shared/error-text.mts'
import { readMissing, settingsChanged } from '../_shared/missing-settings.mts'
import { ListedProvider, type MissingSetting } from '../_shared/settings.mts'
import styles from './settings.css'
import { SettingsMenu } from './settings-menu.mts'
import { rowKey, shownCredentials, type ShownCredential } from './shown-credentials.mts'

/**
 * The credentials by name, never their values, and the keys of the app's providers: set or replace
 * one from its row in a light box, remove it, or add another one, such as a generated webhook
 * secret. What the app still needs before a run can start is marked, at the top, with rows for
 * those not set yet. A refresh keeps the rows that didn't change in place. A stored provider key
 * whose provider the config doesn't declare can only be removed. A link to `#<name>` opens that
 * credential's form.
 */
export const CredentialsPage = component({
	name: 'credentials-page',
	styles,
	async onMount({ append, element, create, signal: abortSignal }) {
		const list = element('div', {
			classes: styles.section,
		})

		const changed = () => {
			settingsChanged()
			void show()
		}

		const newRow = (credential: ShownCredential) =>
			element('tr', {
				id: credential.name,
				classes: cssClass(credential.isMissing, styles.missing),
				children: [
					element('td', {
						children: [
							element('code', {
								textContent: credential.name,
							}),
							optional(
								credential.isMissing,
								element('div', {
									classes: styles.muted,
									textContent: 'Needed before a run can start',
								}),
							),
						],
					}),
					element('td', {
						textContent: credential.stateText,
					}),
					element('td', {
						children: create(CredentialRowForm, {
							name: credential.name,
							stored: credential.stored,
							settable: credential.settable,
							example: credential.example,
							on: {
								completed: changed,
							},
						}),
					}),
				],
			})

		// The rows shown now, by what they show: a refresh keeps the rows that didn't change in place, so a
		// row being typed in or sent from isn't rebuilt, and its request isn't aborted, when another one is done.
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
		const neededCount = element('p', {
			classes: styles.needed,
			role: 'status',
			hidden: true,
		})
		list.replaceChildren(problems, neededCount, empty, tableBox)

		const showProblems = (...messages: string[]) => {
			problems.replaceChildren(...messages.map((message) => errorText(element, message)))
		}

		const showNeeded = (shown: readonly ShownCredential[]) => {
			const count = shown.filter(({ isMissing }) => isMissing).length
			neededCount.hidden = count === 0
			neededCount.textContent = `The app still needs ${String(count)} of these before a run can start: they're marked, at the top.`
		}

		const view = (names: Answer<string[]>, providers: Answer<ListedProvider[]>, missing: Answer<MissingSetting[]>) => {
			if (!names.ok) {
				showProblems(names.error)
				tableBox.hidden = shownRows.size === 0
				return
			}
			// Without the running engine there are no declared providers: the stored credentials still show.
			const shown = shownCredentials(names.value, providers.ok ? providers.value : [], missing.ok ? missing.value : [])
			showNeeded(shown)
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
			const [names, providers, missing] = await Promise.all([
				read('/settings/credentials', z.array(z.string()), abortSignal),
				read('/settings/providers', z.array(ListedProvider), abortSignal),
				readMissing(abortSignal),
			])
			if (abortSignal.aborted || refresh !== latestRefresh) return
			view(names, providers, missing)
		}

		/**
		 * Opens the form of the row the address links to, such as `#provider/anthropic`. The hash is
		 * used as it is: a credential's name needs no URL decoding.
		 */
		const openLinked = () => {
			const linked = location.hash.slice(1)
			if (linked === '') return
			list.querySelector<HTMLButtonElement>(`tr[id="${CSS.escape(linked)}"] button[name="edit"]`)?.click()
		}

		/** Sets a credential that has no row yet, such as a generated webhook secret, in a light box. */
		const addCredential = async () => {
			const untilSent = new AbortController()
			await showLightbox(
				{
					heading: 'Add a credential',
					children: [
						element('p', {
							classes: styles.muted,
							textContent:
								"For a webhook secret, Generate makes one: copy it into the webhook's settings on the other side before you set it.",
						}),
						create(CredentialForm, {
							on: {
								completed() {
									untilSent.abort()
									changed()
								},
							},
						}),
					],
				},
				AbortSignal.any([abortSignal, untilSent.signal]),
			)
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
