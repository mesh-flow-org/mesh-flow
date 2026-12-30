import { duration, sleep } from '@mesh-flow/duration'
import { component, optional } from '@rooted/components'
import { z } from 'zod'
import { Table } from '../_layout/table.mts'
import { read, send, type Answer } from '../_shared/api.mts'
import { errorText } from '../_shared/error-text.mts'
import { onChange } from '../_shared/live-events.mts'
import { refresher } from '../_shared/refresher.mts'
import { ConnectorPackage, ShownConnector, type ShownSession } from '../_shared/settings.mts'
import { signInKey, signInName, type SignInTarget } from '../_shared/sign-in-target.mts'
import { prepareSignInWindow } from '../_shared/sign-in-window.mts'
import { MissingHere } from './missing-here.mts'
import styles from './settings.css'
import { SettingsMenu } from './settings-menu.mts'
import { SignInsUnderWay } from './sign-ins.mts'

/** What the session column says. */
function sessionText(session: ShownSession | undefined): string {
	if (session === undefined) return ''
	if (session.status === 'sign-in-needed') return 'Sign-in needed'
	if (session.status === 'failed') return `Can't tell: ${session.reason}`
	if (session.expiresAt === undefined) return 'Signed in'
	return `Signed in until ${new Date(session.expiresAt).toLocaleString()}`
}

/** The first moment one of `connectors`' sessions ends, by what they say, if any says so. */
function firstEnd(connectors: readonly ShownConnector[]): Date | undefined {
	const sessions = connectors.flatMap(({ session, sites = [] }) => [session, ...sites.map((site) => site.session)])
	const ends = sessions.flatMap((session) =>
		session?.status === 'signed-in' && session.expiresAt !== undefined ? [new Date(session.expiresAt)] : [],
	)
	return ends.reduce<Date | undefined>((first, end) => (first === undefined || end < first ? end : first), undefined)
}

/**
 * The connector packages the engine loads, and with a running engine, the connectors it loaded,
 * whether each is signed in, and their sign-ins: start one, and see where to sign in and with
 * which code below. The sessions follow the engine's changes, and a session's end where the
 * connector says when it is.
 */
export const ConnectorsPage = component({
	name: 'connectors-page',
	styles,
	async onMount({ append, element, create, signal: abortSignal }) {
		const packages = element('div', {
			classes: styles.section,
		})
		const loaded = element('div', {
			classes: styles.section,
		})
		const status = element('p', {
			role: 'status',
		})

		const signIn = async (target: SignInTarget) => {
			const targetName = signInName(target)
			status.textContent = `Waiting for you to sign in to ${targetName}: the code shows below.`
			// The click may open the sign-in window, which shows the sign-in page once the code is there.
			const untilAnswered = new AbortController()
			prepareSignInWindow(signInKey(target), AbortSignal.any([abortSignal, untilAnswered.signal]))
			const answer = await send(
				'POST',
				`/engine/sign-ins/${encodeURIComponent(target.connector)}`,
				target.site === undefined ? {} : { site: target.site },
				z.object({ signedIn: z.string() }),
				abortSignal,
			).finally(() => {
				untilAnswered.abort()
			})
			if (abortSignal.aborted) return
			status.textContent = answer.ok ? `Signed in to ${targetName}.` : answer.error
		}

		const packagesView = (listed: Answer<ConnectorPackage[]>) => {
			if (!listed.ok) return errorText(element, listed.error)
			if (listed.value.length === 0)
				return element('p', {
					textContent: 'No connector packages yet.',
				})
			return create(Table, {
				headings: ['Package'],
				rows: listed.value.map(({ package: name }) =>
					element('tr', {
						children: element('td', {
							children: element('code', {
								textContent: name,
							}),
						}),
					}),
				),
			})
		}

		/** A row of a connector, or of one of its sites, with its session and a button to sign in. */
		const sessionRow = (target: SignInTarget, from: string, signsIn: boolean, session: ShownSession | undefined) =>
			element('tr', {
				children: [
					element('td', {
						textContent: signInName(target),
					}),
					element('td', {
						children: element('code', {
							textContent: from,
						}),
					}),
					element('td', {
						classes: session?.status === 'failed' ? styles.muted : undefined,
						textContent: sessionText(session),
					}),
					element('td', {
						children: optional(
							signsIn,
							element('button', {
								type: 'button',
								textContent: session?.status === 'signed-in' ? 'Sign in again' : 'Sign in',
								on: {
									click() {
										void signIn(target)
									},
								},
							}),
						),
					}),
				],
			})

		const loadedRows = ({ name, package: from, signsIn, session, sites }: ShownConnector) =>
			sites === undefined
				? [sessionRow({ connector: name }, from, signsIn, session)]
				: sites.map((site) => sessionRow({ connector: name, site: site.url }, from, signsIn && site.signsIn, site.session))

		const loadedView = (connectors: Answer<ShownConnector[]>) => {
			if (!connectors.ok)
				return element('p', {
					classes: styles.muted,
					textContent: connectors.error,
				})
			if (connectors.value.length === 0)
				return element('p', {
					textContent: 'The engine loaded no connectors.',
				})
			return create(Table, {
				headings: ['Name', 'Package', 'Session', ''],
				rows: connectors.value.flatMap(loadedRows),
			})
		}

		const showPackages = async () => {
			packages.replaceChildren(packagesView(await read('/settings/connectors', z.array(ConnectorPackage), abortSignal)))
		}
		/** Stops the wait for the next session's end, once the table is drawn anew. */
		let untilEnd: AbortController | undefined
		const showLoaded = async () => {
			const connectors = await read('/engine/connectors', z.array(ShownConnector), abortSignal)
			loaded.replaceChildren(loadedView(connectors))
			untilEnd?.abort()
			const end = connectors.ok ? firstEnd(connectors.value) : undefined
			const now = new Date()
			if (end === undefined || end < now) return
			untilEnd = new AbortController()
			// The engine says nothing when a session runs out on its own: look again once it should have.
			void sleep(duration.between(now, end), AbortSignal.any([abortSignal, untilEnd.signal])).then(refreshLoaded, () => undefined)
		}
		const refreshLoaded = refresher(showLoaded, abortSignal)

		append(
			create(SettingsMenu),
			element('h1', {
				textContent: 'Connectors',
			}),
			create(MissingHere, {
				page: 'connectors',
			}),
			element('p', {
				children: [
					'A connector is a package installed where the engine runs: add one with ',
					element('code', {
						textContent: 'mesh-flow connector add <package>',
					}),
					' and start the engine again.',
				],
			}),
			element('h2', {
				textContent: 'Packages',
			}),
			packages,
			element('h2', {
				textContent: 'Loaded by the engine',
			}),
			loaded,
			status,
			create(SignInsUnderWay),
		)
		// A sign-in that ends may have started a session; a run's own changes say nothing about one.
		onChange((change) => {
			if (change.kind !== 'run') refreshLoaded()
		}, abortSignal)
		refreshLoaded()
		await showPackages()
	},
})
