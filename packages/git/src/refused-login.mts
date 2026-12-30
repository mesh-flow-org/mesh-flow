import type { GitResult } from './run-git.mts'

/**
 * What git writes when a remote refused the login. Git can't ask anyone for another (see
 * `runGit`), so it says it couldn't read one, or that the one it sent failed.
 */
const refusedLoginPattern = /could not read (?:username|password)|authentication failed|http basic: access denied/i

/** Whether a failed git call failed because the remote refused the login. */
export function refusedLogin(result: GitResult): boolean {
	return !result.ok && refusedLoginPattern.test(result.stderr)
}
