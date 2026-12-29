/** Whether the tarball entry `entry` is the top-level folder `folder` or in it, also when its path starts with `./`. */
export function isInFolder(entry: string, folder: string): boolean {
	return `${entry.replace(/^\.\//, '')}/`.startsWith(`${folder}/`)
}
