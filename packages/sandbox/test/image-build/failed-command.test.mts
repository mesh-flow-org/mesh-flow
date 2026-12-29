import { test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { failedCommandMessage } from '../../src/image-build/failed-command.mts'

/** How many of a failed command's last lines its error shows. */
const shownLines = 20

/** More lines than that. */
const writtenLines = 25

describe('failedCommandMessage', () => {
	test('shows the exit code and the last lines the command wrote', () => {
		// Arrange
		const written = Array.from({ length: writtenLines }, (_line, index) => `line ${String(index + 1)}`).join('\n')

		// Act
		const message = failedCommandMessage(3, `${written}\n`)

		// Assert
		expect(message.split('\n')).toEqual(['it exited with 3:', ...written.split('\n').slice(-shownLines)])
	})

	test('ends with a full stop when the command wrote nothing', () => {
		// Act
		const message = failedCommandMessage(1, '\n')

		// Assert
		expect(message).toBe('it exited with 1.')
	})
})
