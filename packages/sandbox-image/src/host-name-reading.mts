/**
 * What the first bytes a client sends over a tunnel say about the host it wants: its name, that
 * more bytes are needed to tell, or that they name none.
 */
export type HostNameReading = { readonly name: string } | { readonly incomplete: true } | { readonly none: true }
