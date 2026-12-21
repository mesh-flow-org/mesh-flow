/** What the toolchain works on: a checkout, such as a connector's, by where it is on disk. */
export interface NodeCheckout {
	/** The checkout on disk, as an absolute path. */
	readonly directory: string
}
