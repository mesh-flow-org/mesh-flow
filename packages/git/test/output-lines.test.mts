import { duration } from '@mesh-flow/duration'
import { describe, expect, onTestFinished, test, vi } from 'vitest'
import { lineBreakWait, outputLines, progressEvery } from '../src/output-lines.mts'

/** How far apart the reports of a fast producer come: less than {@link lineBreakWait}. */
const fastReportsEvery = duration.of('20ms')

/** Lines handed on, into `seen`, with the clock and timers faked for the test. */
function followed() {
	vi.useFakeTimers({ now: new Date('2026-12-30T08:00:00Z') })
	onTestFinished(() => {
		vi.useRealTimers()
	})
	const seen: string[] = []
	const lines = outputLines((line) => {
		seen.push(line)
	})
	return { seen, lines }
}

describe('outputLines', () => {
	test('hands on whole lines, also when they come in pieces, and what is left at the end', () => {
		// Arrange
		const { seen, lines } = followed()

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
		const { seen, lines } = followed()

		// Act
		lines.write('Receiving objects:  10%\rReceiving objects:  15%\rReceiving objects:  20%\rReceiving')
		vi.advanceTimersByTime(progressEvery.to('ms'))
		lines.write(' objects:  30%\rReceiving objects: 100%, done.\n')

		// Assert
		// 15% was overwritten by 20% within the interval of 10%, which got out once it was over; 30% gave way to done.
		expect(seen).toEqual(['Receiving objects:  10%', 'Receiving objects:  20%', 'Receiving objects: 100%, done.'])
	})

	test('hands on the last progress report of a process that stalls', () => {
		// Arrange
		const { seen, lines } = followed()

		// Act
		lines.write('Receiving objects:  10%\r')
		vi.advanceTimersByTime(lineBreakWait.to('ms'))
		lines.write('Receiving objects:  45% (450/1000)\r')
		vi.advanceTimersByTime(progressEvery.to('ms'))

		// Assert
		expect(seen).toEqual(['Receiving objects:  10%', 'Receiving objects:  45% (450/1000)'])
	})

	test('hands on a report every interval while reports come faster than a line break is waited for', () => {
		// Arrange
		const { seen, lines } = followed()

		// Act
		for (let percent = 1; percent <= 100; percent++) {
			lines.write(`Receiving objects: ${String(percent)}%\r`)
			vi.advanceTimersByTime(fastReportsEvery.to('ms'))
		}

		// Assert
		// 100 reports 20 ms apart take 2 s: the first gets out after its line break wait, at 3%, and the next a second later, at 53%.
		expect(seen).toEqual(['Receiving objects: 3%', 'Receiving objects: 53%'])
	})

	test('keeps a held report when an empty one comes after it', () => {
		// Arrange
		const { seen, lines } = followed()

		// Act
		lines.write('Receiving objects:  10%\r')
		lines.write('\r')
		vi.advanceTimersByTime(progressEvery.to('ms'))

		// Assert
		expect(seen).toEqual(['Receiving objects:  10%'])
	})

	test('keeps a held report when an empty line comes after it', () => {
		// Arrange
		const { seen, lines } = followed()

		// Act
		lines.write('Receiving objects:  10%\r')
		lines.write('\r\n')
		vi.advanceTimersByTime(progressEvery.to('ms'))

		// Assert
		expect(seen).toEqual(['Receiving objects:  10%'])
	})

	test('hands nothing on after the end', () => {
		// Arrange
		const { seen, lines } = followed()
		lines.write('Receiving objects:  10%\r')

		// Act
		lines.end()
		lines.write('late\n')
		vi.advanceTimersByTime(progressEvery.to('ms'))

		// Assert
		expect(seen).toEqual(['Receiving objects:  10%'])
	})
})
