/**
 * Fails when a PR title says less than its commits do: a missing `!` when a commit is breaking,
 * or a type that ranks below one of the commits (a `fix` or `docs` title over a `feat` commit).
 * See `checkTitle` for the rules.
 *
 * Reads the title from `PR_TITLE` and the commit range from `BASE_SHA` and `HEAD_SHA`.
 * The title comes in through the environment so the workflow never pastes it into a shell script.
 */
import { readCommits } from './commits/git-log.mts'
import { checkTitle } from './commits/title-check.mts'

const { PR_TITLE: title, BASE_SHA: base, HEAD_SHA: head } = process.env
if (!title || !base || !head) {
	console.error('PR_TITLE, BASE_SHA and HEAD_SHA all need to be set.')
	process.exit(1)
}

const problems = checkTitle(title, readCommits(`${base}..${head}`))
if (problems.length > 0) {
	// Workflow commands are read from stdout only.
	console.log(`::error title=PR title::"${title}" doesn't cover its commits, see the log for which ones.`)
	console.error(problems.join('\n\n'))
	process.exit(1)
}

console.log(`"${title}" covers all its commits.`)
