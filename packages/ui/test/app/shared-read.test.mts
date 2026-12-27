import { describe, expect, test } from 'vitest'
import type { Answer } from '../../app/src/_shared/api.mts'
import { sharedRead } from '../../app/src/_shared/shared-read.mts'

/** A read that answers only when told, counting how often it started and whether it was stopped. */
function heldRead() {
	const started: { readonly abortSignal: AbortSignal; readonly answer: (value: Answer<number>) => void }[] = []
	const readOnce = (abortSignal: AbortSignal) => {
		const { promise, resolve } = Promise.withResolvers<Answer<number>>()
		started.push({ abortSignal, answer: resolve })
		return promise
	}
	return { started, readOnce }
}

describe('sharedRead', () => {
	test('shares one read between callers that ask while it is under way', async () => {
		// Arrange
		const { started, readOnce } = heldRead()
		const shared = sharedRead(readOnce)

		// Act
		const answers = Promise.all([shared.read(AbortSignal.timeout(60_000)), shared.read(AbortSignal.timeout(60_000))])
		started[0]?.answer({ ok: true, value: 1 })

		// Assert
		expect(await answers).toEqual([
			{ ok: true, value: 1 },
			{ ok: true, value: 1 },
		])
		expect(started).toHaveLength(1)
	})

	test('reads afresh once forgotten, and once the read is over', async () => {
		// Arrange
		const { started, readOnce } = heldRead()
		const shared = sharedRead(readOnce)

		// Act
		const first = shared.read(AbortSignal.timeout(60_000))
		shared.forget()
		const second = shared.read(AbortSignal.timeout(60_000))
		started[0]?.answer({ ok: true, value: 1 })
		started[1]?.answer({ ok: true, value: 2 })
		await Promise.all([first, second])
		const third = shared.read(AbortSignal.timeout(60_000))
		started[2]?.answer({ ok: true, value: 3 })

		// Assert
		expect(await second).toEqual({ ok: true, value: 2 })
		expect(await third).toEqual({ ok: true, value: 3 })
		expect(started).toHaveLength(3)
	})

	test('answers an aborted caller at once, and stops the read once nobody waits on it', async () => {
		// Arrange
		const { started, readOnce } = heldRead()
		const shared = sharedRead(readOnce)
		const leaving = new AbortController()
		const staying = new AbortController()

		// Act
		const left = shared.read(leaving.signal)
		const stays = shared.read(staying.signal)
		leaving.abort()
		const leftAnswer = await left
		const stoppedWhileOneWaits = started[0]?.abortSignal.aborted
		staying.abort()
		await stays

		// Assert
		expect(leftAnswer.ok).toBe(false)
		expect(stoppedWhileOneWaits).toBe(false)
		expect(started[0]?.abortSignal.aborted).toBe(true)
	})

	test('starts a read of its own for a caller that comes once everyone left the last one', async () => {
		// Arrange
		const { started, readOnce } = heldRead()
		const shared = sharedRead(readOnce)
		const leaving = new AbortController()

		// Act
		const left = shared.read(leaving.signal)
		leaving.abort()
		await left
		const fresh = shared.read(AbortSignal.timeout(60_000))
		started[1]?.answer({ ok: true, value: 2 })

		// Assert
		expect(await fresh).toEqual({ ok: true, value: 2 })
		expect(started).toHaveLength(2)
	})
})
