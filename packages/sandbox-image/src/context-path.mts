/** Each folder the path `relative` is in and then `relative` itself, such as `a`, `a/b` and `a/b/c`. */
export function foldersAndSelf(relative: string): string[] {
	const parts = relative.split('/')
	return parts.map((_part, index) => parts.slice(0, index + 1).join('/'))
}

/** Whether `relative` is the folder `folder` or in it, at any depth: `''` is the whole context. */
export function isInFolder(relative: string, folder: string): boolean {
	return folder === '' || relative === folder || relative.startsWith(`${folder}/`)
}
