/** The executable bits of a file's mode, for its owner, its group and the rest. */
const anyExecute = 0o111

/** The mode of a file that isn't executable: everyone reads it. */
const regularMode = 0o644

/** The mode of an executable file: everyone reads and runs it. */
const executableMode = 0o755

/** The mode of a folder in the build context: everyone reads what's in it. */
export const contextFolderMode = 0o755

/** A file's mode as git keeps it, `0o755` when any execute bit is set, else `0o644`, whatever the umask it was made under. */
export function contextFileMode(mode: number): number {
	return (mode & anyExecute) === 0 ? regularMode : executableMode
}
