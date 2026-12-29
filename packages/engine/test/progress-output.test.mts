import { duration, type Duration } from '@mesh-flow/duration'
import { test } from '@mesh-flow/test-support'
import { describe, expect, onTestFinished, vi } from 'vitest'
import { progressOutput, type ProgressStream } from '../src/cli/progress-output.mts'

/** Clears the line in a terminal, as the output does before it draws a line again. */
const clearLine = '\r\u001B[2K'

/** A stream that keeps what is written to it, `columns` wide when it's a terminal. */
function recordingStream(columns?: number): ProgressStream & { readonly text: () => string } {
	const written: string[] = []
	return {
		write: (text: string) => written.push(text),
		...(columns === undefined ? {} : { columns }),
		text: () => written.join(''),
	}
}

/** A clock that starts at a fixed moment and moves only when `advance` says so, timers with it. */
function fakeClock(): { readonly now: () => Date; readonly advance: (by: Duration) => void } {
	vi.useFakeTimers({ now: new Date('2026-12-29T21:00:00Z') })
	onTestFinished(() => {
		vi.useRealTimers()
	})
	return {
		now: () => new Date(),
		advance: (by) => {
			vi.advanceTimersByTime(by.to('ms'))
		},
	}
}

/** What pretty-bytes shows as `1 GB`. */
const bytesPerGigabyte = 1_000_000_000

describe('progressOutput in a terminal', () => {
	test('draws a task as a bar that moves, and ends it with a line that says how long it took', () => {
		// Arrange
		const { now, advance } = fakeClock()
		const stream = recordingStream(120)
		const { progress } = progressOutput({ stream, interactive: true, now })

		// Act
		progress({ task: 'Packing the root filesystem', doneBytes: 0, totalBytes: bytesPerGigabyte, state: 'running' })
		advance(duration.of('12s'))
		progress({ task: 'Packing the root filesystem', doneBytes: bytesPerGigabyte / 2, totalBytes: bytesPerGigabyte, state: 'running' })
		advance(duration.of('29s'))
		progress({ task: 'Packing the root filesystem', doneBytes: bytesPerGigabyte, state: 'done' })

		// Assert
		const text = stream.text()
		expect(text).toContain(`${clearLine}Packing the root filesystem  [==========>         ]  50%  500 MB of 1 GB  12s`)
		expect(text.endsWith(`${clearLine}Packing the root filesystem: done, 1 GB in 41s.\n`)).toBe(true)
	})

	test('writes a line of the log above the bar, and draws the bar again below it', () => {
		// Arrange
		const { now } = fakeClock()
		const stream = recordingStream(120)
		const { log, progress } = progressOutput({ stream, interactive: true, now })
		progress({ task: 'Importing the image', doneBytes: 0, state: 'running' })

		// Act
		log('Loaded connector github.')

		// Assert
		expect(stream.text().endsWith(`${clearLine}Loaded connector github.\n${clearLine}Importing the image  0s`)).toBe(true)
	})

	test('moves the time on while no update comes', () => {
		// Arrange
		const { now, advance } = fakeClock()
		const stream = recordingStream(120)
		const { progress } = progressOutput({ stream, interactive: true, now })
		progress({ task: 'Importing the image', doneBytes: 0, state: 'running' })

		// Act
		advance(duration.of('3s'))

		// Assert
		expect(stream.text().endsWith(`${clearLine}Importing the image  3s`)).toBe(true)
	})

	test('cuts the bar to one short of the width of the terminal', () => {
		// Arrange
		const { now } = fakeClock()
		const stream = recordingStream(16)
		const { progress } = progressOutput({ stream, interactive: true, now })

		// Act
		progress({ task: 'Importing the image', doneBytes: 0, state: 'running' })

		// Assert
		expect(stream.text()).toBe(`${clearLine}Importing the i`)
	})

	test('gives the bar to a task that still runs when the one on it ends', () => {
		// Arrange
		const { now, advance } = fakeClock()
		const stream = recordingStream(120)
		const { progress } = progressOutput({ stream, interactive: true, now })
		progress({ task: 'Importing the image', doneBytes: 0, state: 'running' })
		advance(duration.of('2s'))
		progress({ task: 'Hashing the layer', doneBytes: 0, state: 'running' })

		// Act
		progress({ task: 'Hashing the layer', doneBytes: 0, state: 'done' })
		advance(duration.of('1s'))

		// Assert
		expect(stream.text().endsWith(`${clearLine}Importing the image  3s`)).toBe(true)
	})

	test("draws the whole bar in a terminal that doesn't say how wide it is", () => {
		// Arrange
		const { now } = fakeClock()
		const stream = recordingStream(0)
		const { progress } = progressOutput({ stream, interactive: true, now })

		// Act
		progress({ task: 'Importing the image', doneBytes: 0, state: 'running' })

		// Assert
		expect(stream.text()).toBe(`${clearLine}Importing the image  0s`)
	})

	test('says a task that failed stopped, and leaves no bar of it', () => {
		// Arrange
		const { now, advance } = fakeClock()
		const stream = recordingStream(120)
		const { log, progress } = progressOutput({ stream, interactive: true, now })
		progress({ task: 'Hashing the layer', doneBytes: 0, totalBytes: bytesPerGigabyte, state: 'running' })
		advance(duration.of('5s'))

		// Act
		progress({ task: 'Hashing the layer', doneBytes: bytesPerGigabyte / 4, state: 'failed' })
		log('The build failed.')

		// Assert
		expect(stream.text().endsWith(`${clearLine}Hashing the layer: stopped after 5s.\nThe build failed.\n`)).toBe(true)
	})
})

describe('progressOutput where nothing is drawn again, as in CI', () => {
	test('writes a line as a task starts, one every interval while it runs, and one when it ends', () => {
		// Arrange
		const { now, advance } = fakeClock()
		const stream = recordingStream()
		const { progress } = progressOutput({ stream, interactive: false, lineEvery: duration.of('10s'), now })

		// Act
		progress({ task: 'Packing the root filesystem', doneBytes: 0, totalBytes: bytesPerGigabyte, state: 'running' })
		advance(duration.of('4s'))
		progress({ task: 'Packing the root filesystem', doneBytes: bytesPerGigabyte / 4, totalBytes: bytesPerGigabyte, state: 'running' })
		advance(duration.of('6s'))
		progress({ task: 'Packing the root filesystem', doneBytes: bytesPerGigabyte / 2, totalBytes: bytesPerGigabyte, state: 'running' })
		advance(duration.of('10s'))
		progress({ task: 'Packing the root filesystem', doneBytes: bytesPerGigabyte, state: 'done' })

		// Assert
		expect(stream.text()).toBe(
			[
				'Packing the root filesystem.',
				'Packing the root filesystem: 25%, 250 MB of 1 GB, 10s.',
				'Packing the root filesystem: 50%, 500 MB of 1 GB, 20s.',
				'Packing the root filesystem: done, 1 GB in 20s.',
				'',
			].join('\n'),
		)
	})

	test("shows only what's done once a task passes its estimated total, and never a percentage of 100 before it ends", () => {
		// Arrange
		const { now, advance } = fakeClock()
		const stream = recordingStream()
		const { progress } = progressOutput({ stream, interactive: false, lineEvery: duration.of('10s'), now })
		progress({ task: 'Packing', doneBytes: 0, totalBytes: bytesPerGigabyte, state: 'running' })

		// Act
		progress({ task: 'Packing', doneBytes: bytesPerGigabyte, totalBytes: bytesPerGigabyte, state: 'running' })
		advance(duration.of('10s'))
		progress({ task: 'Packing', doneBytes: bytesPerGigabyte * 2, totalBytes: bytesPerGigabyte, state: 'running' })
		advance(duration.of('10s'))

		// Assert
		expect(stream.text().split('\n').slice(1, 3)).toEqual(['Packing: 99%, 1 GB of 1 GB, 10s.', 'Packing: 2 GB, 20s.'])
	})

	test('writes a line for a task that starts while another runs once its own interval has passed', () => {
		// Arrange
		const { now, advance } = fakeClock()
		const stream = recordingStream()
		const { progress } = progressOutput({ stream, interactive: false, lineEvery: duration.of('10s'), now })
		progress({ task: 'Importing the image', doneBytes: 0, state: 'running' })
		advance(duration.of('9s'))
		progress({ task: 'Hashing the layer', doneBytes: 0, state: 'running' })

		// Act
		advance(duration.of('10s'))

		// Assert
		expect(stream.text()).toContain('Hashing the layer: 10s.\n')
		expect(
			stream
				.text()
				.split('\n')
				.filter((line) => line.startsWith('Importing the image: ')),
		).toEqual(['Importing the image: 10s.'])
	})

	test('writes the log as it comes, with no codes for a terminal', () => {
		// Arrange
		const { now } = fakeClock()
		const stream = recordingStream()
		const { log, progress } = progressOutput({ stream, interactive: false, now })
		progress({ task: 'Importing the image', doneBytes: 0, state: 'running' })

		// Act
		log('Loaded connector github.')
		progress({ task: 'Importing the image', doneBytes: 0, state: 'done' })

		// Assert
		expect(stream.text()).toBe('Importing the image.\nLoaded connector github.\nImporting the image: done in 0s.\n')
	})
})
