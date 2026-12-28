/** How big a sign-in window opens, in CSS pixels: room for a service's sign-in form. */
const windowSizePx = { width: 520, height: 720 }

/** How far a sign-in window opens from the browser's left edge, in CSS pixels, so the light box with the code stays in sight. */
const windowInsetPx = 24

/** A connector's sign-in window, and the sign-in page it shows once it has one. */
interface SignInWindow {
	readonly window: Window
	url: string | undefined
}

/**
 * The open sign-in window of each connector. Module-level because the connectors page opens one
 * on Sign in and the layout's sign-in light box, a separate component, shows the page in it.
 */
const signInWindows = new Map<string, SignInWindow>()

/** Opens `url` in a small window at the browser's left, named for `connector`. */
function openWindow(connector: string, url: string): Window | undefined {
	const left = Math.round(window.screenX + windowInsetPx)
	const top = Math.round(window.screenY + (window.outerHeight - windowSizePx.height) / 2)
	const features = `popup,width=${String(windowSizePx.width)},height=${String(windowSizePx.height)},left=${String(left)},top=${String(top)}`
	const opened = window.open(url, `mesh-flow-sign-in-${connector}`, features)
	// Some blockers hand back a window that is closed already.
	if (opened === null || opened.closed) return undefined
	return opened
}

/** The open sign-in window of `connector`, if it has one. */
function openWindowOf(connector: string): SignInWindow | undefined {
	const signInWindow = signInWindows.get(connector)
	if (signInWindow === undefined || signInWindow.window.closed) return undefined
	return signInWindow
}

/** Closes `signInWindow` once `abortSignal` aborts, or this page goes away, if it's still `connector`'s. */
function closeOnAbort(connector: string, signInWindow: SignInWindow, abortSignal: AbortSignal): void {
	const untilClosed = new AbortController()
	const close = () => {
		untilClosed.abort()
		if (signInWindows.get(connector) !== signInWindow) return
		signInWindows.delete(connector)
		signInWindow.window.close()
	}
	if (abortSignal.aborted) {
		close()
		return
	}
	abortSignal.addEventListener('abort', close, { once: true, signal: untilClosed.signal })
	window.addEventListener('pagehide', close, { once: true, signal: untilClosed.signal })
}

/**
 * Opens a blank sign-in window for `connector` from the click that starts its sign-in, since a
 * browser only lets a click open a window, and the sign-in page comes later. The first
 * `openSignInWindow` for that connector shows its page there. If `abortSignal` aborts while the
 * window still waits for its page, such as when the sign-in answered, the window closes. A
 * connector with a sign-in window open already gets that one in front instead.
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
	const open = openWindowOf(connector)
	if (open !== undefined) {
		open.window.focus()
		return
	}
	const opened = openWindow(connector, 'about:blank')
	if (opened === undefined) return
	const prepared: SignInWindow = { window: opened, url: undefined }
	signInWindows.set(connector, prepared)
	const untilClosed = new AbortController()
	abortSignal.addEventListener(
		'abort',
		() => {
			untilClosed.abort()
			// One that shows its page by now closes with the sign-in instead.
			if (prepared.url !== undefined || signInWindows.get(connector) !== prepared) return
			signInWindows.delete(connector)
			opened.close()
		},
		{ once: true, signal: untilClosed.signal },
	)
	window.addEventListener(
		'pagehide',
		() => {
			untilClosed.abort()
			opened.close()
		},
		{ once: true, signal: untilClosed.signal },
	)
}

/** Whether `connector` has a sign-in window open, which a click opened. */
export function hasSignInWindow(connector: string): boolean {
	return openWindowOf(connector) !== undefined
}

/**
 * Shows `connector`'s sign-in page `url` in its sign-in window, in front: the one a click
 * prepared, or a new small window, which only a click may open. A window that shows `url`
 * already keeps the person's progress there. The window closes once `abortSignal` aborts, such
 * as when the sign-in is over, or when this page goes away. Answers whether it is open.
 *
 * The window keeps its handle back to this page, since a browser only lets a page close a
 * window that has one. The sign-in page comes from a connector, so it's a page we trust.
 *
 * ```ts
 * const isOpen = openSignInWindow(signIn.connector, prompt.url, untilOver.signal)
 * ```
 */
export function openSignInWindow(connector: string, url: string, abortSignal: AbortSignal): boolean {
	if (abortSignal.aborted) return false
	const open = openWindowOf(connector)
	if (open !== undefined) {
		const isNewPage = open.url !== url
		if (isNewPage) {
			open.window.location.href = url
			open.url = url
			closeOnAbort(connector, open, abortSignal)
		}
		open.window.focus()
		return true
	}
	const opened = openWindow(connector, url)
	if (opened === undefined) return false
	const signInWindow: SignInWindow = { window: opened, url }
	signInWindows.set(connector, signInWindow)
	closeOnAbort(connector, signInWindow, abortSignal)
	return true
}
