import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** What git says about the files of the app's repository, so a mount never packs one it ignores. */
export interface GitFiles {
	/** Whether git ignores `file`, an absolute path in the repository. */
	ignores(file: string): Promise<boolean>
	/** The files in `folder` that git doesn't ignore, tracked or not, as absolute paths. */
	filesIn(folder: string): Promise<readonly string[]>
}

/** Bigger than any listing of a folder's files. */
const maxListingBytes = 256 * 1024 * 1024

/**
 * Asks git in `root` which files it ignores. A mount has to know, or a mounted folder would pack
 * `.env` and `node_modules`, so outside a git repository mounting fails.
 */
export async function gitFiles(root: string, abortSignal: AbortSignal): Promise<GitFiles> {
	const git = (commandArguments: readonly string[]) =>
		run('git', commandArguments, { cwd: root, signal: abortSignal, maxBuffer: maxListingBytes, encoding: 'utf8' })
	await git(['rev-parse', '--show-toplevel']).catch((error: unknown) => {
		throw new Error(`Mounts need the app in a git repository, so git can say which files it ignores: ${root}`, { cause: error })
	})
	return {
		ignores: async (file) => {
			// Exit code 1 is git's way of saying "not ignored".
			return git(['check-ignore', '--quiet', '--', file]).then(
				() => true,
				(error: unknown) => (exitCodeOf(error) === 1 ? false : Promise.reject(error)),
			)
		},
		filesIn: async (folder) => {
			const { stdout } = await git(['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', folder])
			return stdout
				.split('\0')
				.filter((name) => name !== '')
				.map((name) => path.join(root, name))
		},
	}
}

function exitCodeOf(error: unknown): unknown {
	return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}
