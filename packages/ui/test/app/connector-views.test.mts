import { connectorUi, type ConnectorUi, type ToolView } from '@mesh-flow/ui/connector'
import { describe, expect, onTestFinished, test, vi } from 'vitest'
import { z } from 'zod'
import { shownViewOf } from '../../app/src/connector-views/shown-view.mts'
import { byTool } from '../../app/src/connector-views/tool-views.mts'
import type { Call } from '../../app/src/runs/run-steps.mts'

/** A stand-in for a rooted component, which can't be made without a DOM. */
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- nothing here mounts it
const view = { name: 'die', onMount() {} } as unknown as ToolView['view']

const dieView: ToolView = { display: z.object({ sides: z.number() }), styles: '.die {}', view }
const ui: ConnectorUi = connectorUi({ rollDie: dieView })
const views = byTool([{ package: '@mesh-flow/dice', ui }])

const succeeded: Call = {
	tool: 'rollDie',
	title: 'Rolled a die',
	status: 'succeeded',
	input: {},
	result: '6',
	display: { sides: 6 },
	error: undefined,
}

describe('connectorUi', () => {
	test("refuses a view that isn't a schema, CSS and a component", () => {
		// Arrange
		// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- what a module built for another version may export
		const unfit = { rollDie: { styles: 1 } } as unknown as { rollDie: ToolView }

		// Act
		const make = () => connectorUi(unfit)

		// Assert
		expect(make).toThrow("These aren't a connector's views")
	})
})

describe('byTool', () => {
	test('uses neither view for a tool that two connectors have one for', () => {
		// Arrange
		const warned = vi.spyOn(console, 'warn').mockReturnValue()
		onTestFinished(() => {
			warned.mockRestore()
		})

		// Act
		const both = byTool([
			{ package: '@mesh-flow/dice', ui: connectorUi({ rollDie: dieView, countDice: dieView }) },
			{ package: '@mesh-flow/games', ui },
		])

		// Assert
		expect([...both.keys()]).toEqual(['countDice'])
		expect(warned).toHaveBeenCalledTimes(2)
	})
})

describe('shownViewOf', () => {
	test("gives the view of the call's tool, with what it shows", () => {
		// Act
		const shown = shownViewOf(succeeded, views)

		// Assert
		expect(shown).toEqual({ view, display: { sides: 6 } })
	})

	test.each<{ call: string; fields: Partial<Call> }>([
		{ call: 'a tool without a view', fields: { tool: 'other' } },
		{ call: 'a display that does not fit', fields: { display: { sides: 'six' } } },
		{ call: 'no display', fields: { display: undefined } },
		{ call: 'a failed call', fields: { status: 'failed', error: 'It rolled off the table.' } },
		{ call: 'a call that goes on', fields: { status: 'running' } },
	])('gives none for $call', ({ fields }) => {
		// Act
		const shown = shownViewOf({ ...succeeded, ...fields }, views)

		// Assert
		expect(shown).toBeUndefined()
	})
})
