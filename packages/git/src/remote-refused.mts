import type { GitResult } from './run-git.mts'

/**
 * What git and the code hosts write when a remote refuses the login, or won't let it at the
 * repository. Git's own lines are in English whatever the user's language, since `runGit`
 * pins it; the `remote:` lines come from the code host.
 */
const refusedPatterns: readonly RegExp[] = [
	// Git, on a 401: it can't ask anyone for another login (see `runGit`).
	/could not read (?:username|password)/i,
	// Git, when the login it was given is refused.
	/authentication failed/i,
	// Git, on any other refusal over HTTP(S), such as 403 for a token that can't push or 404 for a path it can't see.
	/the requested url returned error: 40[134]/i,
	// GitHub, for a path that doesn't exist or that the token can't see.
	/repository not found/i,
	// GitHub, for a token that can't push.
	/permission to \S+ denied/i,
	// GitLab, for a refused token.
	/http basic: access denied/i,
	// GitLab, for a path that doesn't exist or that the token can't see.
	/could not be found or you don't have permission/i,
	// GitLab, for a token that can't push or read.
	/you are not allowed to (?:push|download)/i,
]

/** What git and GitLab write when a remote refuses the login itself, as on a 401, rather than its access. */
const loginRefusedPatterns: readonly RegExp[] = [
	/could not read (?:username|password)/i,
	/authentication failed/i,
	/the requested url returned error: 401/i,
	/http basic: access denied/i,
]

/**
 * Whether a failed git call failed because the remote refused the login itself, such as a token or
 * a session that ended, rather than what it may reach.
 */
export function loginRefused(result: GitResult): boolean {
	return !result.ok && loginRefusedPatterns.some((pattern) => pattern.test(result.stderr))
}

/**
 * Whether a failed git call failed because the remote refused the login or the repository: a
 * wrong token, a token without the access, a wrong repository path, or a wrong address.
 */
export function remoteRefused(result: GitResult): boolean {
	return !result.ok && refusedPatterns.some((pattern) => pattern.test(result.stderr))
}
