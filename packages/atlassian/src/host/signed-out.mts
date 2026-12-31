import { isApiError } from 'jira.js'

/** The answers of a site that doesn't take the credentials: who they are is no one it knows. */
const signedOutStatuses: readonly number[] = [401, 403]

/**
 * Asks a site who the credentials are, with `whoAmI`, and is false when it answers as to someone
 * signed out. Any other failure is thrown.
 */
export async function orWhenSignedOut(whoAmI: () => Promise<boolean>): Promise<boolean> {
	try {
		return await whoAmI()
	} catch (error) {
		if (isApiError(error) && signedOutStatuses.includes(error.status)) return false
		throw error
	}
}
