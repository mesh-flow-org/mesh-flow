/** The name of the sign-in window, so a second click shows the same window instead of another. */
const windowName = 'mesh-flow-sign-in'

/** How big the sign-in window opens, in CSS pixels: room for a service's sign-in form. */
const windowSize = { width: 520, height: 720 }

/**
 * Opens `url` in a small window in the middle of the browser's, and closes it once the person
 * comes back to this page, which they do once they signed in there, or once `abortSignal` aborts,
 * such as when the sign-in is over. Call it from a click: a browser blocks a window that opens
 * without one. Answers whether it opened.
 *
 * The page keeps its handle to the window, and the window gets none to the page. A service whose
 * sign-in page cuts that handle, with a `Cross-Origin-Opener-Policy`, keeps its window open: it
 * then has to be closed by hand.
 *
 * ```ts
 * const isOpen = openSignInWindow(prompt.url, untilOver.signal)
 * ```
 */
export function openSignInWindow(url: string, abortSignal: AbortSignal): boolean {
	if (abortSignal.aborted) return false
	const left = Math.round(window.screenX + (window.outerWidth - windowSize.width) / 2)
	const top = Math.round(window.screenY + (window.outerHeight - windowSize.height) / 2)
	const features = `popup,width=${String(windowSize.width)},height=${String(windowSize.height)},left=${String(left)},top=${String(top)}`
	const signInWindow = window.open(url, windowName, features)
	if (signInWindow === null) return false
	// The service's page has no business with this one.
	signInWindow.opener = null
	const untilClosed = new AbortController()
	const close = () => {
		signInWindow.close()
		untilClosed.abort()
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
	return true
}
