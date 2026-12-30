import { loginCommand, SignInNeededError } from '@mesh-flow/gateway'
import { gitlabConnector } from '../site.mts'

/** Why a sign-in is needed when GitLab refuses a session before its end, such as one the user revoked. */
export const sessionRefused = 'GitLab no longer takes the session'

/** The error that makes the run wait for the user to sign in to `site` again, saying `why`. */
export function signInAgainError(site: string, why: string): SignInNeededError {
	return new SignInNeededError(gitlabConnector, {
		message: `${why} at ${site}. Sign in: \`${loginCommand(gitlabConnector, site)}\`.`,
		site,
	})
}
