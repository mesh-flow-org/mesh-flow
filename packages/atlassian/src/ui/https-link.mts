/**
 * `url` when the card may link to it: an `https:` address. The address comes from the sandbox, so
 * it could be one that runs in the page, such as `javascript:`, or a plain `http:` one, which
 * anyone on the way can answer for.
 */
export function httpsLink(url: string): string | undefined {
	return url.startsWith('https://') ? url : undefined
}
