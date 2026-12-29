/** An IPv6 address in brackets, as a URL's host writes it. */
const bracketedAddress = /^\[(.*)\]$/

/** `host` without the brackets a URL puts around an IPv6 address. */
export function unbracketed(host: string): string {
	return host.replace(bracketedAddress, '$1')
}
