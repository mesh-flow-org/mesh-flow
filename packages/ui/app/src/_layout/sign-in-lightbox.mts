import { component, optional } from '@rooted/components'
import { z } from 'zod'
import { read } from '../_shared/api.mts'
import { onChange } from '../_shared/live-events.mts'
import { refresher } from '../_shared/refresher.mts'
import { SignInState, type SignInPrompt } from '../_shared/settings.mts'
import { signInKey, signInName } from '../_shared/sign-in-target.mts'
import { isWebAddress, signInPromptLine } from '../_shared/sign-in-prompt.mts'
import { closeUnusedSignInWindow, hasSignInWindow, onSignInWindowPrepared, openSignInWindow } from '../_shared/sign-in-window.mts'
import { showLightbox } from './lightbox.mts'

/** A sign-in that handed out a code: where to go and what to enter. */
type PromptedSignIn = SignInState & { readonly prompt: SignInPrompt }

/** Tells one handed-out code from another: a new code for the same sign-in is a new prompt. */
function promptKey(signIn: PromptedSignIn): string {
	return `${signInKey(signIn)}\n${signIn.prompt.code}`
}

/** Whether the sign-in handed out a code to enter. */
function isPrompted(signIn: SignInState): signIn is PromptedSignIn {
	return signIn.prompt !== undefined
}

/**
 * On every page: once a connector's sign-in hands out a code, such as AWS's device authorization,
 * a light box says where to sign in and with which code, with a button that opens the sign-in page
 * in a small window, and closes by itself, with that window, once that sign-in is over. A window
 * the Sign in click opened shows the page at once. One closed by hand stays closed for that code
 * until Sign in is clicked again, and leaves its window to the person; the connectors page still
 * lists it.
 */
export const SignInLightbox = component({
	name: 'sign-in-lightbox',
	onMount({ element, signal: abortSignal }) {
		/** The codes whose box was closed by hand, by sign-in. */
		const closedByHand = new Map<string, Set<string>>()
		const isClosedByHand = (signIn: PromptedSignIn) => closedByHand.get(signInKey(signIn))?.has(signIn.prompt.code) === true
		let shown: { readonly key: string; readonly untilOver: AbortController } | undefined

		const show = async (signIn: PromptedSignIn) => {
			const key = promptKey(signIn)
			const windowKey = signInKey(signIn)
			const untilOver = new AbortController()
			const thisOne = { key, untilOver }
			shown = thisOne
			const blocked = element('p', {
				role: 'alert',
				hidden: true,
				textContent: 'The browser blocked the sign-in window: open the link instead.',
			})
			// The box, and the window with it, close once the sign-in is over; a box closed by hand leaves the window.
			const untilOverAbortSignal = AbortSignal.any([abortSignal, untilOver.signal])
			const hasWebAddress = isWebAddress(signIn.prompt.url)
			const openButton = element('button', {
				type: 'button',
				textContent: 'Open the sign-in page',
				on: {
					click() {
						const isOpen = openSignInWindow(windowKey, signIn.prompt, untilOverAbortSignal)
						blocked.hidden = isOpen
					},
				},
			})
			// A window a click on Sign in opened shows this sign-in's page at once, or closes when there is none to show.
			if (hasWebAddress) {
				if (hasSignInWindow(windowKey)) openSignInWindow(windowKey, signIn.prompt, untilOverAbortSignal)
			} else {
				closeUnusedSignInWindow(windowKey)
			}
			await showLightbox(
				{
					heading: `Sign in to ${signInName(signIn)}`,
					children: [
						optional(
							hasWebAddress,
							element('p', {
								children: openButton,
							}),
						),
						element('p', {
							children: signInPromptLine(element, signIn.prompt),
						}),
						blocked,
						optional(
							hasWebAddress,
							element('p', {
								textContent: 'The sign-in window and this box close once you signed in.',
							}),
						),
					],
				},
				untilOverAbortSignal,
			)
			if (!untilOver.signal.aborted) {
				const codes = closedByHand.get(windowKey) ?? new Set<string>()
				codes.add(signIn.prompt.code)
				closedByHand.set(windowKey, codes)
			}
			// A box that is over already made way for the next one, which may be shown by now.
			if (shown === thisOne) shown = undefined
		}

		const check = async () => {
			const signIns = await read('/engine/sign-ins', z.array(SignInState), abortSignal)
			if (!signIns.ok || abortSignal.aborted) return
			const prompted = signIns.value.filter(isPrompted)
			const shownKey = shown?.key
			if (shown !== undefined && prompted.some((signIn) => promptKey(signIn) === shownKey)) return
			// Over, if one was shown, such as for a new code from the same sign-in, which this same check shows next.
			const over = shown
			shown = undefined
			const next = prompted.find((signIn) => !isClosedByHand(signIn))
			// The next box comes first, so it takes over a sign-in window that the box that's over would close.
			if (next !== undefined) void show(next)
			over?.untilOver.abort()
		}

		const refresh = refresher(check, abortSignal)
		// Sign in clicked again asks to see the box again, even for a code whose box was closed by hand.
		onSignInWindowPrepared((key) => {
			closedByHand.delete(key)
			refresh()
		}, abortSignal)
		onChange((change) => {
			if (change.kind !== 'run') refresh()
		}, abortSignal)
		refresh()
	},
})
