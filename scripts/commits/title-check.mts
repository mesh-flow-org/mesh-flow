import { changeLevel, rank, type TypeLevel } from './change-level.mts'

export type Commit = {
	readonly sha: string
	readonly message: string
}

function header(commit: Commit): string {
	return `${commit.sha.slice(0, 7)} ${commit.message.trim().split('\n')[0]}`
}

const suggestedType: Record<TypeLevel, string> = {
	none: 'chore',
	fix: 'fix',
	feat: 'feat',
}

/**
 * Checks that a PR title says at least as much as the commits under it.
 *
 * PRs get squash merged with the title as the commit header, so whatever the title leaves out is
 * gone from the release and its notes. Two rules, checked separately:
 *
 * - If any commit is breaking, the title needs a `!`.
 * - The title's type has to rank at least as high as every commit's type: `feat`, then
 *   `fix`/`perf`, then the rest.
 *
 * A title that ranks higher than its commits is fine, that's the author's call.
 * Only the title is read, so a `BREAKING CHANGE:` footer in the PR description doesn't count as the `!`.
 *
 * Returns one message per broken rule, empty when the title is fine.
 */
export function checkTitle(title: string, commits: readonly Commit[]): string[] {
	const titleLevel = changeLevel(title)
	const problems: string[] = []

	const breaking = commits.filter((commit) => changeLevel(commit.message).breaking)
	if (breaking.length > 0 && !titleLevel.breaking) {
		problems.push(
			['These commits are breaking, so the title needs a `!` before the colon:', ...breaking.map((commit) => `  ${header(commit)}`)].join(
				'\n',
			),
		)
	}

	const outranking = commits.filter((commit) => rank(changeLevel(commit.message).type) > rank(titleLevel.type))
	if (outranking.length > 0) {
		const highest = outranking
			.map((commit) => changeLevel(commit.message).type)
			.reduce((left, right) => (rank(right) > rank(left) ? right : left))
		problems.push(
			[
				`These commits rank higher than the title's type, use \`${suggestedType[highest]}\` (or higher) instead:`,
				...outranking.map((commit) => `  ${header(commit)}`),
			].join('\n'),
		)
	}

	return problems
}
