import { SignInNeededError } from '@mesh-flow/gateway'
import { gitlabConnector } from '../site.mts'

/** The error that makes the run wait for the user to sign in to `site` again, saying `why`. */
export function signInAgainError(site: string, why: string): SignInNeededError {
	return new SignInNeededError(gitlabConnector, {
		message: `${why} at ${site}. Sign in: \`mesh-flow login ${gitlabConnector} ${site}\`.`,
		site,
	})
}
