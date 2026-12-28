/** The name of the sign-in window, so a second click shows the same window instead of another. */
const windowName = 'mesh-flow-sign-in'

/** How big the sign-in window opens, in CSS pixels: room for a service's sign-in form. */
const windowSize = { width: 520, height: 720 }

/** A blank sign-in window opened by a click, for the connector whose sign-in page it waits for. */
let prepared: { readonly connector: string; readonly signInWindow: Window } | undefined

/** Opens `url` in a small window in the middle of the browser's, with no handle back to this page. */
function openWindow(url: string): Window | undefined {
	const left = Math.round(window.screenX + (window.outerWidth - windowSize.width) / 2)
	const top = Math.round(window.screenY + (window.outerHeight - windowSize.height) / 2)
	const features = `popup,width=${String(windowSize.width)},height=${String(windowSize.height)},left=${String(left)},top=${String(top)}`
	const signInWindow = window.open(url, windowName, features)
	if (signInWindow === null) return undefined
	// The service's page has no business with this one.
	signInWindow.opener = null
	return signInWindow
}

/** Closes `signInWindow` once the person comes back to this page, or once `abortSignal` aborts. */
function closeWhenOver(signInWindow: Window, abortSignal: AbortSignal): void {
	const untilClosed = new AbortController()
	const close = () => {
		signInWindow.close()
		untilClosed.abort()
	}
	if (abortSignal.aborted) {
		close()
		return
	}
	abortSignal.addEventListener('abort', close, { once: true, signal: untilClosed.signal })
	// The window takes focus as it opens: this page getting it back means the person came back.
	let hasLeft = !document.hasFocus()
	window.addEventListener(
		'blur',
		() => {
			hasLeft = true
		},
		{ signal: untilClosed.signal },
	)
	window.addEventListener(
		'focus',
		() => {
			if (hasLeft) close()
		},
		{ signal: untilClosed.signal },
	)
}

/**
 * Opens a blank sign-in window for `connector`'s sign-in from a click that starts it, since a
 * browser only lets a click open a window, and the sign-in page comes later. The first
 * `openSignInWindow` for that connector shows its page there. Unused once `abortSignal` aborts,
 * such as when the sign-in answered, it's closed.
 *
 * ```ts
 * const untilAnswered = new AbortController()
 * prepareSignInWindow(connector, untilAnswered.signal)
 * await signIn(connector)
 * untilAnswered.abort()
 * ```
 */
export function prepareSignInWindow(connector: string, abortSignal: AbortSignal): void {
	if (abortSignal.aborted) return
	const signInWindow = openWindow('about:blank')
	if (signInWindow === undefined) return
	const thisOne = { connector, signInWindow }
	prepared = thisOne
	abortSignal.addEventListener(
		'abort',
		() => {
			if (prepared !== thisOne) return
			prepared = undefined
			signInWindow.close()
		},
		{ once: true },
	)
}

/** Whether a click opened a sign-in window for `connector` that waits for its page. */
export function hasPreparedSignInWindow(connector: string): boolean {
	return prepared?.connector === connector && !prepared.signInWindow.closed
}

/**
 * Shows `connector`'s sign-in page `url` in the window a click prepared for it, or in a new small
 * window in the middle of the browser's, which only a click may open. It closes once the person
 * comes back to this page, which they do once they signed in there, or once `abortSignal`
 * aborts, such as when the sign-in is over. Answers whether it opened.
 *
 * The page keeps its handle to the window, and the window gets none to the page. A service whose
 * sign-in page cuts that handle, with a `Cross-Origin-Opener-Policy`, keeps its window open: it
 * then has to be closed by hand.
 *
 * ```ts
 * const isOpen = openSignInWindow(signIn.connector, prompt.url, untilOver.signal)
 * ```
 */
export function openSignInWindow(connector: string, url: string, abortSignal: AbortSignal): boolean {
	if (abortSignal.aborted) return false
	const ready = hasPreparedSignInWindow(connector) ? prepared?.signInWindow : undefined
	prepared = undefined
	if (ready !== undefined) ready.location.href = url
	const signInWindow = ready ?? openWindow(url)
	if (signInWindow === undefined) return false
	closeWhenOver(signInWindow, abortSignal)
	return true
}
