import { describe, expect, test } from 'vitest'
import { outputLines, progressEvery } from '../src/output-lines.mts'

/** A clock that stands still until it's moved on. */
function standingClock() {
	let at = new Date('2026-12-30T08:00:00Z')
	return {
		now: () => at,
		moveOn: (milliseconds: number) => {
			at = new Date(at.getTime() + milliseconds)
		},
	}
}

describe('outputLines', () => {
	test('hands on whole lines, also when they come in pieces, and what is left at the end', () => {
		// Arrange
		const seen: string[] = []
		const lines = outputLines((line) => {
			seen.push(line)
		})

		// Act
		lines.write('From origin\n * [new br')
		lines.write('anch] main -> main\r')
		lines.write('\nlast without a break')
		lines.end()

		// Assert
		expect(seen).toEqual(['From origin', ' * [new branch] main -> main', 'last without a break'])
	})

	test('hands on one progress line per interval, and every line after it', () => {
		// Arrange
		const clock = standingClock()
		const seen: string[] = []
		const lines = outputLines((line) => {
			seen.push(line)
		}, clock.now)

		// Act
		lines.write('Receiving objects:  10%\rReceiving objects:  15%\rReceiving objects:  20%\r')
		clock.moveOn(progressEvery.to('ms'))
		lines.write('Receiving objects:  30%\rReceiving objects: 100%, done.\n')

		// Assert
		// 15% came within the interval of 10%; 20% waited for the next chunk to tell it isn't a `\r\n`, and 30% came within its interval.
		expect(seen).toEqual(['Receiving objects:  10%', 'Receiving objects:  20%', 'Receiving objects: 100%, done.'])
	})
})
