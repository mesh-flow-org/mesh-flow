import { component } from '@rooted/components'
import { z } from 'zod'
import { read } from '../_shared/api.mts'
import { onChange } from '../_shared/live-events.mts'
import { refresher } from '../_shared/refresher.mts'
import { SignInState } from '../_shared/settings.mts'
import { signInLink } from '../_shared/sign-in-prompt.mts'
import { showLightbox } from './lightbox.mts'

/** A sign-in that handed out a code: where to go and what to enter. */
type PromptedSignIn = SignInState & { readonly prompt: NonNullable<SignInState['prompt']> }

/** Tells one handed-out code from another: a new code for the same connector is a new prompt. */
function promptKey({ connector, prompt }: PromptedSignIn): string {
	return `${connector}\n${prompt.code}`
}

function isPrompted(signIn: SignInState): signIn is PromptedSignIn {
	return signIn.prompt !== undefined
}

/**
 * On every page: once a connector's sign-in hands out a code, such as AWS's device authorization,
 * a light box says where to sign in and with which code, and closes by itself once that sign-in is
 * over. One closed by hand stays closed for that code; the connectors page still lists it.
 */
export const SignInLightbox = component({
	name: 'sign-in-lightbox',
	onMount({ element, signal: abortSignal }) {
		const closedByHand = new Set<string>()
		let shown: { readonly key: string; readonly over: AbortController } | undefined

		const show = async (signIn: PromptedSignIn) => {
			const key = promptKey(signIn)
			const over = new AbortController()
			shown = { key, over }
			await showLightbox(
				{
					heading: `Sign in to ${signIn.connector}`,
					children: [
						element('p', {
							children: [
								'Open ',
								signInLink(element, signIn.prompt.url),
								' and enter ',
								element('code', {
									textContent: signIn.prompt.code,
								}),
								`, before ${new Date(signIn.prompt.expiresAt).toLocaleTimeString()}.`,
							],
						}),
						element('p', {
							textContent: 'This closes by itself once you signed in.',
						}),
					],
				},
				AbortSignal.any([abortSignal, over.signal]),
			)
			if (!over.signal.aborted) closedByHand.add(key)
			shown = undefined
		}

		const check = async () => {
			const signIns = await read('/engine/sign-ins', z.array(SignInState), abortSignal)
			if (!signIns.ok || abortSignal.aborted) return
			const prompted = signIns.value.filter(isPrompted)
			if (shown !== undefined && !prompted.some((signIn) => promptKey(signIn) === shown?.key)) shown.over.abort()
			if (shown !== undefined) return
			const next = prompted.find((signIn) => !closedByHand.has(promptKey(signIn)))
			if (next !== undefined) void show(next)
		}

		const refresh = refresher(check, abortSignal)
		onChange((change) => {
			if (change.kind !== 'run') refresh()
		}, abortSignal)
		refresh()
	},
})
