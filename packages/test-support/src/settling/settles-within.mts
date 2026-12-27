import type { Duration } from '@mesh-flow/duration'

/**
 * What `work` settles to, as long as it settles within `limit`; otherwise fails right then, so a
 * shutdown that hangs fails on its own line instead of on the test's timeout.
 *
 * @example
 * test('settles promptly while the model never answers', async () => {
 * 	…
 * 	// Act
 * 	run.controller.abort(new Error('stop'))
 * 	const outcome = await settlesWithin(run.outcome, promptly)
 *
 * 	// Assert
 * 	expect(outcome.status).toBe('failed')
 * })
 */
export async function settlesWithin<Work extends PromiseLike<unknown>>(work: Work, limit: Duration): Promise<Awaited<Work>> {
	let timer: NodeJS.Timeout | undefined
	const late = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			reject(new Error(`Did not settle within ${limit.toString()}.`))
		}, limit.to('ms'))
	})
	try {
		return await Promise.race([work, late])
	} finally {
		clearTimeout(timer)
	}
}
