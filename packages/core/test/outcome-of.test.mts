import { describe, expect, test } from 'vitest'
import { outcomeOf } from '../src/tool/outcome-of.mts'

/** A tool's `describe`: says what the call gave. */
const saysWhatItGave = (input: string, output: number) => `${input} gave ${String(output)}`

/** A tool's `display`: the fields a view shows. */
const picksFields = (input: string, output: number) => ({ word: input, number: output })

/** A `describe` or `display` with a bug in it. */
const throwsInstead = (): string => {
	throw new Error('nothing to show')
}

describe('outcomeOf', () => {
	test('gives the output, the line of describe and the data of display', () => {
		// Act
		const outcome = outcomeOf({ describe: saysWhatItGave, display: picksFields }, 'four', 4)

		// Assert
		expect(outcome).toEqual({ output: 4, title: 'four gave 4', display: { word: 'four', number: 4 } })
	})

	test('gives only the output without a describe and a display', () => {
		// Act
		const outcome = outcomeOf({}, 'four', 4)

		// Assert
		expect(outcome).toEqual({ output: 4, title: undefined, display: undefined })
	})

	test('loses only the title when describe throws', () => {
		// Act
		const outcome = outcomeOf({ describe: throwsInstead, display: picksFields }, 'four', 4)

		// Assert
		expect(outcome).toEqual({ output: 4, title: undefined, display: { word: 'four', number: 4 } })
	})

	test('loses only the display when display throws', () => {
		// Act
		const outcome = outcomeOf({ describe: saysWhatItGave, display: throwsInstead }, 'four', 4)

		// Assert
		expect(outcome).toEqual({ output: 4, title: 'four gave 4', display: undefined })
	})

	// Vitest fails the run on an unhandled rejection, which would end the process of a real run.
	test.each([
		{ ending: 'resolves', display: () => Promise.resolve({ word: 'four' }) },
		{ ending: 'rejects', display: () => Promise.reject(new Error('nothing to show')) },
	])('leaves out the display when it gives a promise that $ending', ({ display }) => {
		// Act
		const outcome = outcomeOf({ describe: saysWhatItGave, display }, 'four', 4)

		// Assert
		expect(outcome).toEqual({ output: 4, title: 'four gave 4', display: undefined })
	})
})
