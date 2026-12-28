import { duration } from '@mesh-flow/duration'
import { describe, expect, test } from 'vitest'
import { neverSettles, settlesWithin } from '../src/_module/test-support.mts'

const limit = duration.of('50ms')

describe('settlesWithin', () => {
	test('gives what the work settles to in time', async () => {
		// Act
		const value = await settlesWithin(Promise.resolve('done'), limit)

		// Assert
		expect(value).toBe('done')
	})

	test('passes on the rejection of work that fails in time', async () => {
		// Act
		const settling = settlesWithin(Promise.reject(new Error('broken')), limit)

		// Assert
		await expect(settling).rejects.toThrow('broken')
	})

	test('fails once the limit passes on work that never settles', async () => {
		// Act
		const settling = settlesWithin(neverSettles(), limit)

		// Assert
		await expect(settling).rejects.toThrow('Did not settle within 50ms.')
	})
})
