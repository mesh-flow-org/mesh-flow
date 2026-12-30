import { describe, expect, test } from 'vitest'
import { loginRefused, remoteRefused } from '../src/remote-refused.mts'
import type { GitResult } from '../src/run-git.mts'

/** A failed fetch that wrote `stderr`. */
function failedWith(stderr: string): GitResult {
	return { ok: false, exitCode: 128, stdout: '', stderr, command: ['git', 'fetch', 'origin'] }
}

describe('remoteRefused', () => {
	test.each([
		['git, on a 401', "fatal: could not read Username for 'https://gitlab.example.com': terminal prompts disabled"],
		['git, on a 401 on Windows', "fatal: could not read Username for 'https://gitlab.example.com': No such file or directory"],
		['git, for a refused login', "fatal: Authentication failed for 'https://github.com/team/app.git/'"],
		['git, on a 403', "fatal: unable to access 'https://github.com/team/app.git/': The requested URL returned error: 403"],
		[
			'GitHub, for a path it has no repository at',
			"remote: Repository not found.\nfatal: repository 'https://github.com/team/app.git/' not found",
		],
		['GitHub, for a token that cannot push', 'remote: Permission to team/app.git denied to x-access-token.'],
		['GitLab, for a refused token', 'remote: HTTP Basic: Access denied. The provided password or token is incorrect.'],
		[
			'GitLab, for a path it has no project at',
			"remote: The project you were looking for could not be found or you don't have permission to view it.",
		],
		['GitLab, for a token that cannot push', 'remote: You are not allowed to push code to this project.'],
	])('says so for what %s writes', (_source, stderr) => {
		// Act
		const refused = remoteRefused(failedWith(stderr))

		// Assert
		expect(refused).toBe(true)
	})

	test('says no for a failure that is not a refusal', () => {
		// Act
		const refused = remoteRefused(
			failedWith("fatal: unable to access 'https://github.com/team/app.git/': Could not resolve host: github.com"),
		)

		// Assert
		expect(refused).toBe(false)
	})

	test('says no for a call that succeeded, whatever it wrote', () => {
		// Act
		const refused = remoteRefused({ ...failedWith('remote: Repository not found.'), ok: true, exitCode: 0 })

		// Assert
		expect(refused).toBe(false)
	})
})

describe('loginRefused', () => {
	test.each([
		['git, on a 401', "fatal: could not read Username for 'https://gitlab.example.com': terminal prompts disabled"],
		['git, for a refused login', "fatal: Authentication failed for 'https://gitlab.example.com/team/app.git/'"],
		['GitLab, for a refused token', 'remote: HTTP Basic: Access denied. The provided password or token is incorrect.'],
	])('says so for what %s writes', (_source, stderr) => {
		// Act
		const refused = loginRefused(failedWith(stderr))

		// Assert
		expect(refused).toBe(true)
	})

	test.each([
		['git, on a 403', "fatal: unable to access 'https://gitlab.example.com/team/app.git/': The requested URL returned error: 403"],
		['GitLab, for a token that cannot push', 'remote: You are not allowed to push code to this project.'],
	])('says no for a refusal of what the login may reach, such as what %s writes', (_source, stderr) => {
		// Act
		const refused = loginRefused(failedWith(stderr))

		// Assert
		expect(refused).toBe(false)
	})
})
