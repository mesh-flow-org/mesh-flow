import { component } from '@rooted/components'
import { z } from 'zod'
import { read } from '../_shared/api.mts'
import { engineStatus, type EngineStatus } from '../_shared/engine-status.mts'
import { onChange } from '../_shared/live-events.mts'
import styles from './engine-banner.css'

/** What `/engine/app/building` answers: the build under way, as `ImageBuilding` in `@mesh-flow/engine` has it, or `null`. */
const ImageBuilding = z.object({ since: z.string() }).nullable()

/**
 * Says so when no engine is running, as runs and triggers need one, when this page has no access
 * any more, or while a deploy builds the sandbox image, when runs wait.
 */
export const EngineBanner = component({
	name: 'engine-banner',
	styles,
	onMount({ append, element, signal: abortSignal }) {
		const banner = (before: string, command: string, after: string) =>
			append(
				element('p', {
					classes: styles.banner,
					role: 'status',
					hidden: true,
					children: [
						before,
						element('code', {
							textContent: command,
						}),
						after,
					],
				}),
			)
		const stopped = banner(
			'No engine is running. Runs and triggers need one: start it with ',
			'mesh-flow serve',
			'. Settings work without it.',
		)
		const noAccess = banner('This page has no access any more. Open the address ', 'mesh-flow ui', ' printed.')
		const building = banner('Building the sandbox image for ', 'mesh-flow deploy', ". Runs start and continue once it's ready.")
		building.setAttribute('aria-busy', 'true')
		const show = (status: EngineStatus) => {
			stopped.hidden = status !== 'stopped'
			noAccess.hidden = status !== 'no-access'
		}
		// Each read counts, so an answer that comes after a newer one doesn't undo it.
		let reads = 0
		const readBuilding = async () => {
			const thisRead = ++reads
			if (engineStatus.value !== 'running') {
				building.hidden = true
				return
			}
			const answer = await read('/engine/app/building', ImageBuilding, abortSignal)
			if (thisRead === reads) building.hidden = !answer.ok || answer.value === null
		}
		show(engineStatus.value)
		void readBuilding()
		engineStatus.on('change', abortSignal, ({ detail }) => {
			show(detail.state)
			void readBuilding()
		})
		onChange((change) => {
			if (change.kind === 'building' || change.kind === 'all') void readBuilding()
		}, abortSignal)
	},
})
