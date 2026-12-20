import { execFileSync } from 'node:child_process'

import type { Commit } from './title-check.mts'

/**
 * Reads the full messages of the commits in a git revision range, like `main..HEAD`.
 * Merge commits are left out, they don't say anything about the change.
 */
export function readCommits(range: string): Commit[] {
	// Unit and record separators, so a body full of blank lines can't be mistaken for the next commit.
	const output = execFileSync('git', ['log', '--no-merges', '--format=%H%x1f%B%x1e', range], { encoding: 'utf8' })

	return output
		.split('\u001E')
		.map((record) => record.trim())
		.filter(Boolean)
		.map((record) => {
			const [sha = '', message = ''] = record.split('\u001F')
			return { sha, message }
		})
}
