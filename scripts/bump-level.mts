/**
 * Prints the release level of the commits in a range, as rooted's `bump-level` does: `major`,
 * `minor`, `patch` or `none`, by the release rules in `.releaserc.json` (see RELEASING.md). The
 * `pr validate` workflow shows it in the job summary, next to the pull request title.
 * `node scripts/bump-level.mts <from> <to>`; always exits 0.
 */
import { changeLevel } from './commits/change-level.mts'
import { readCommits } from './commits/git-log.mts'

function bumpLevel(messages: readonly string[]): 'major' | 'minor' | 'patch' | 'none' {
	const levels = messages.map(changeLevel)

	if (levels.some((level) => level.breaking)) return 'major'
	if (levels.some((level) => level.type === 'feat')) return 'minor'
	if (levels.some((level) => level.type === 'fix')) return 'patch'
	return 'none'
}

const [from, to] = process.argv.slice(2)
if (from === undefined || to === undefined) throw new Error('Usage: node scripts/bump-level.mts <from> <to>')
const commits = readCommits(`${from}..${to}`)
process.stdout.write(`${bumpLevel(commits.map((commit) => commit.message))}\n`)
