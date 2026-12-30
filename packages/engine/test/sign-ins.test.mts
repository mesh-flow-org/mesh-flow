import { duration } from '@mesh-flow/duration'
import { describe, expect, onTestFinished, vi } from 'vitest'
import type { SignInContext } from '../src/connectors/load-connectors.mts'
import { openSignIns, type SignIns, type SignInsOptions } from '../src/engine/sign-ins.mts'
import { approvableSignIn, prompt } from './support/approvable-sign-in.mts'
import { test } from '@mesh-flow/test-support'

/** How long a sign-in nobody waits for goes on in these tests. */
const shortIdle = duration.of('50ms')

/** Sign-ins over `options`, closed when the test ends, so a sign-in a test left idle doesn't go on. */
function testSignIns(options: SignInsOptions): SignIns {
	const signIns = openSignIns(options)
	onTestFinished(() => {
		signIns.close()
	})
	return signIns
}

describe('sign-ins', () => {
	test('shares one sign-in between everyone who waits for it, and shows where to sign in', async ({ abortSignal }) => {
		// Arrange
		const { signIn, approve } = approvableSignIn()
		const signIns = testSignIns({ connectors: [{ name: 'cloud', signIn }] })

		// Act
		const waits = [signIns.waitFor({ connector: 'cloud' }, abortSignal), signIns.waitFor({ connector: 'cloud' }, abortSignal)]
		const shown = signIns.list()
		approve()
		await Promise.all(waits)

		// Assert
		expect(signIn).toHaveBeenCalledTimes(1)
		expect(shown).toEqual([
			{ connector: 'cloud', prompt: { url: prompt.url, code: prompt.code, expiresAt: prompt.expiresAt.toISOString() } },
		])
		expect(signIns.list()).toEqual([])
	})

	test('says when a sign-in starts, shows its code and ends, until the listener stops', async ({ abortSignal }) => {
		// Arrange
		const { signIn, approve } = approvableSignIn()
		const signIns = testSignIns({ connectors: [{ name: 'cloud', signIn }] })
		const listening = new AbortController()
		const heard: string[] = []
		signIns.onChange(({ connector }) => {
			heard.push(connector)
		}, listening.signal)

		// Act
		const waiting = signIns.waitFor({ connector: 'cloud' }, abortSignal)
		await vi.waitFor(() => {
			expect(signIns.list()[0]?.prompt).toBeDefined()
		})
		approve()
		await waiting
		const heardWhileListening = heard.length
		listening.abort()
		const stopWaiting = new AbortController()
		const again = signIns.waitFor({ connector: 'cloud' }, stopWaiting.signal)
		await vi.waitFor(() => {
			expect(signIns.list()).toHaveLength(1)
		})
		stopWaiting.abort()
		await again.catch(() => undefined)

		// Assert
		// Started, showed a code, ended.
		expect(heard).toEqual(['cloud', 'cloud', 'cloud'])
		expect(heard).toHaveLength(heardWhileListening)
	})

	test('tries again after a failed try, and says why it failed meanwhile', async ({ abortSignal }) => {
		// Arrange
		const { signIn: approvable, approve } = approvableSignIn()
		const signIn = vi
			.fn<(context: SignInContext) => Promise<void>>()
			.mockRejectedValueOnce(new Error('The code ran out.'))
			.mockImplementation(approvable)
		const signIns = testSignIns({ connectors: [{ name: 'cloud', signIn }], retryWaits: [duration.of('100ms')] })

		// Act
		const waiting = signIns.waitFor({ connector: 'cloud' }, abortSignal)
		const failed = await vi.waitFor(() => {
			const listed = signIns.list()
			expect(listed[0]?.error).toBeDefined()
			return listed
		})
		await vi.waitFor(() => {
			expect(signIn).toHaveBeenCalledTimes(2)
		})
		approve()
		await waiting

		// Assert
		expect(failed).toEqual([{ connector: 'cloud', error: 'The code ran out.' }])
	})

	test('waits longer after each try that fails before a code, and starts over once a try got one', async ({ abortSignal }) => {
		// Arrange
		const retryWaits = [duration.of('50ms'), duration.of('100ms'), duration.of('200ms')] as const
		/** Timers may fire up to a millisecond early. */
		const timerSlack = duration.of('1ms')
		const triesBeforeCode = 3
		const triedAt: number[] = []
		const signIn = vi.fn((context: SignInContext) => {
			triedAt.push(Date.now())
			// The try after those gets a code, which runs out; the one after it is approved.
			if (triedAt.length === triesBeforeCode + 1) context.show(prompt)
			return triedAt.length === triesBeforeCode + 2 ? Promise.resolve() : Promise.reject(new Error('The service is down.'))
		})
		const signIns = testSignIns({ connectors: [{ name: 'cloud', signIn }], retryWaits })

		// Act
		await signIns.waitFor({ connector: 'cloud' }, abortSignal)

		// Assert
		const waited = triedAt.slice(1).map((at, index) => at - (triedAt[index] ?? at))
		expect(waited[0]).toBeGreaterThanOrEqual(retryWaits[0].to('ms') - timerSlack.to('ms'))
		expect(waited[1]).toBeGreaterThanOrEqual(retryWaits[1].to('ms') - timerSlack.to('ms'))
		expect(waited[2]).toBeGreaterThanOrEqual(retryWaits[2].to('ms') - timerSlack.to('ms'))
		expect(waited[3]).toBeLessThan(retryWaits[2].to('ms'))
	})

	test('stops the sign-in a while after nobody waits for it any more', async () => {
		// Arrange
		const { signIn, contexts } = approvableSignIn()
		const signIns = testSignIns({ connectors: [{ name: 'cloud', signIn }], idle: shortIdle })
		const first = new AbortController()
		const second = new AbortController()

		// Act
		const waits = [signIns.waitFor({ connector: 'cloud' }, first.signal), signIns.waitFor({ connector: 'cloud' }, second.signal)]
		first.abort(new Error('The first run stopped.'))
		second.abort(new Error('The second run stopped.'))
		const outcomes = await Promise.allSettled(waits)
		const stillUnderWay = !(contexts[0]?.abortSignal.aborted ?? true)

		// Assert
		expect(stillUnderWay).toBe(true)
		expect(outcomes.map((outcome) => outcome.status)).toEqual(['rejected', 'rejected'])
		await vi.waitFor(() => {
			expect(contexts[0]?.abortSignal.aborted).toBe(true)
		})
		expect(signIns.list()).toEqual([])
	})

	test('keeps the code of a sign-in nobody waited for a moment, for a package manager that tries again', async ({ abortSignal }) => {
		// Arrange
		const { signIn, approve } = approvableSignIn()
		const signIns = testSignIns({ connectors: [{ name: 'cloud', signIn }] })
		const timedOut = new AbortController()

		// Act
		const first = signIns.waitFor({ connector: 'cloud' }, timedOut.signal)
		timedOut.abort(new Error('The package manager timed out.'))
		await first.catch(() => undefined)
		const again = signIns.waitFor({ connector: 'cloud' }, abortSignal)
		approve()
		await again

		// Assert
		expect(signIn).toHaveBeenCalledTimes(1)
	})

	test('stops a sign-in nobody waits for at once when it closes', async () => {
		// Arrange
		const { signIn, contexts } = approvableSignIn()
		const signIns = testSignIns({ connectors: [{ name: 'cloud', signIn }] })
		const stopped = new AbortController()
		const waiting = signIns.waitFor({ connector: 'cloud' }, stopped.signal)
		stopped.abort(new Error('The run stopped.'))
		await waiting.catch(() => undefined)

		// Act
		signIns.close()

		// Assert
		expect(contexts[0]?.abortSignal.aborted).toBe(true)
		expect(signIns.list()).toEqual([])
	})

	test('refuses a connector that does not sign in', async ({ abortSignal }) => {
		// Arrange
		const signIns = testSignIns({ connectors: [{ name: 'tracker' }] })

		// Act
		const waiting = signIns.waitFor({ connector: 'tracker' }, abortSignal)

		// Assert
		expect(signIns.has({ connector: 'tracker' })).toBe(false)
		await expect(waiting).rejects.toThrow('no connector tracker that signs in')
	})

	test('refuses a sign-in without a site to a connector that signs in to one site at a time, and says to name it', async ({
		abortSignal,
	}) => {
		// Arrange
		const { signIn } = approvableSignIn()
		const signIns = testSignIns({
			connectors: [{ name: 'forge', signIn, sites: [{ url: 'https://forge.example.com', clientId: 'forge-app' }] }],
		})

		// Act
		const waiting = signIns.waitFor({ connector: 'forge' }, abortSignal)

		// Assert
		expect(signIns.has({ connector: 'forge' })).toBe(false)
		// Invalid, not not-found: `mesh-flow login` signs in on its own only when the engine lacks the connector.
		await expect(waiting).rejects.toMatchObject({
			code: 'invalid',
			message: 'forge signs in to one site at a time: name it, `mesh-flow login forge <site>`.',
		})
		expect(signIn).not.toHaveBeenCalled()
	})

	test('refuses to start a sign-in to a site the app declares without a client ID, which takes a token', async ({ abortSignal }) => {
		// Arrange
		const { signIn } = approvableSignIn()
		const signIns = testSignIns({ connectors: [{ name: 'forge', signIn }] })
		const tokenSite = 'https://tokens.example.org'

		// Act
		const waiting = signIns.waitFor({ connector: 'forge', site: tokenSite }, abortSignal, [{ connector: 'forge', url: tokenSite }])

		// Assert
		await expect(waiting).rejects.toThrow(`no connector forge that signs in to ${tokenSite}`)
		expect(signIn).not.toHaveBeenCalled()
	})

	test('signs in to each site of a connector on its own, with the site in the sign-in', async ({ abortSignal }) => {
		// Arrange
		const first = approvableSignIn()
		const second = approvableSignIn()
		const signIn = vi
			.fn<(context: SignInContext) => Promise<void>>()
			.mockImplementationOnce(first.signIn)
			.mockImplementationOnce(second.signIn)
		const signIns = testSignIns({ connectors: [{ name: 'forge', signIn }] })
		const companyForge = { connector: 'forge', site: 'https://forge.example.com' }
		const otherForge = { connector: 'forge', site: 'https://forge.example.org' }
		const declared = [
			{ connector: 'forge', url: companyForge.site, clientId: 'company-app' },
			{ connector: 'forge', url: otherForge.site, clientId: 'other-app' },
		]

		// Act
		const waits = [signIns.waitFor(companyForge, abortSignal, declared), signIns.waitFor(otherForge, abortSignal, declared)]
		await vi.waitFor(() => {
			expect(signIns.list().filter(({ prompt: shown }) => shown !== undefined)).toHaveLength(2)
		})
		const listed = signIns.list().map(({ connector, site }) => ({ connector, site }))
		first.approve()
		second.approve()
		await Promise.all(waits)

		// Assert
		expect(signIn.mock.calls.map(([context]) => context.site)).toEqual([
			{ url: companyForge.site, clientId: 'company-app' },
			{ url: otherForge.site, clientId: 'other-app' },
		])
		expect(listed).toEqual([companyForge, otherForge])
	})

	test('signs in only to a site the connector names, or one the app declares, with a client ID', () => {
		// Arrange
		const { signIn } = approvableSignIn()
		const ownSite = 'https://forge.example.com'
		const declaredSite = 'https://forge.example.org'
		const tokenSite = 'https://tokens.example.org'
		const signIns = testSignIns({ connectors: [{ name: 'forge', signIn, sites: [{ url: ownSite, clientId: 'forge-app' }] }] })
		const declared = [
			{ connector: 'forge', url: declaredSite, clientId: 'forge-app' },
			{ connector: 'forge', url: tokenSite },
		]

		// Act
		const own = signIns.has({ connector: 'forge', site: ownSite })
		const declaredByApp = signIns.has({ connector: 'forge', site: declaredSite }, declared)
		const undeclared = signIns.has({ connector: 'forge', site: declaredSite })
		const ofAnother = signIns.has({ connector: 'forge', site: declaredSite }, [
			{ connector: 'tracker', url: declaredSite, clientId: 'forge-app' },
		])
		const withToken = signIns.has({ connector: 'forge', site: tokenSite }, declared)

		// Assert
		expect([own, declaredByApp, undeclared, ofAnother, withToken]).toEqual([true, true, false, false, false])
	})

	test("signs in to a site of the connector's own with the connector's client ID, whatever the app declares for it", async ({
		abortSignal,
	}) => {
		// Arrange
		const { signIn: approvable, approve } = approvableSignIn()
		const signIn = vi.fn(approvable)
		const ownSite = { url: 'https://forge.example.com', clientId: 'forge-app' }
		const signIns = testSignIns({ connectors: [{ name: 'forge', signIn, sites: [ownSite] }] })
		const declared = [{ connector: 'forge', url: ownSite.url, clientId: 'team-app' }]

		// Act
		const waiting = signIns.waitFor({ connector: 'forge', site: ownSite.url }, abortSignal, declared)
		await vi.waitFor(() => {
			expect(signIn).toHaveBeenCalled()
		})
		approve()
		await waiting

		// Assert
		expect(signIn.mock.calls.map(([context]) => context.site)).toEqual([ownSite])
	})
})
