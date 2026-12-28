/** `url` when it's a web page to link to, and not something that would run in the page, such as `javascript:`. */
export function webLink(url: string): string | undefined {
	return url.startsWith('https://') ? url : undefined
}
