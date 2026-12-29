/** The path of a tarball's entry, without the `./` it may start with. */
export function entryPath(entry: string): string {
	return entry.replace(/^\.\//, '')
}

/** Whether a tarball's entry is its top-level folder `folder`, or in it. */
export function isInFolder(entry: string, folder: string): boolean {
	return `${entryPath(entry)}/`.startsWith(`${folder}/`)
}
