import { connectorUi, type ConnectorUi, type ToolView } from '@mesh-flow/ui/connector'
import { describe, expect, onTestFinished, test, vi } from 'vitest'
import { z } from 'zod'
import { callViews } from '../../app/src/connector-views/call-views.mts'
import { byTool } from '../../app/src/connector-views/tool-views.mts'
import type { Call } from '../../app/src/runs/run-steps.mts'

/** A stand-in for a rooted component, which can't be made without a DOM. */
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- nothing here mounts it
const view = { name: 'die', onMount() {} } as unknown as ToolView['view']

const dieView: ToolView = { display: z.object({ sides: z.number() }), styles: '.die {}', view }
const ui: ConnectorUi = connectorUi({ rollDie: dieView })
const toolViews = byTool([{ package: '@mesh-flow/dice', ui }])

/** Silences the console's warnings for one test, and counts them. */
function silencedWarnings() {
	const warned = vi.spyOn(console, 'warn').mockReturnValue()
	onTestFinished(() => {
		warned.mockRestore()
	})
	return warned
}

const succeeded: Call = {
	tool: 'rollDie',
	title: 'Rolled a die',
	status: 'succeeded',
	input: {},
	result: '6',
	display: { sides: 6 },
	displayLeftOut: false,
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
		const warned = silencedWarnings()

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

describe('callViews', () => {
	test("gives the view of the call's tool, with what it shows", () => {
		// Act
		const shown = callViews(toolViews).viewOf('1-1', succeeded)

		// Assert
		expect(shown).toEqual({ view, display: { sides: 6 } })
	})

	test.each<{ call: string; fields: Partial<Call> }>([
		{ call: 'a tool without a view', fields: { tool: 'other' } },
		{ call: 'a failed call', fields: { status: 'failed', error: 'It rolled off the table.' } },
		{ call: 'a call that goes on', fields: { status: 'running' } },
	])('gives none for $call', ({ fields }) => {
		// Act
		const shown = callViews(toolViews).viewOf('1-1', { ...succeeded, ...fields })

		// Assert
		expect(shown).toBeUndefined()
	})

	test.each<{ call: string; schema?: ToolView['display']; fields: Partial<Call>; reason: string }>([
		{ call: 'a display that does not fit', fields: { display: { sides: 'six' } }, reason: 'expected number' },
		{ call: 'no display', fields: { display: undefined }, reason: 'expected object' },
		{ call: 'a display that was too long', fields: { display: undefined, displayLeftOut: true }, reason: 'too long' },
		{
			call: 'a schema that throws',
			schema: z.string().transform((address) => new URL(address).href),
			fields: { display: 'not a url' },
			reason: 'Invalid URL',
		},
	])('gives none for $call, and says why once', ({ schema = dieView.display, fields, reason }) => {
		// Arrange
		const warned = silencedWarnings()
		const views = callViews(new Map([['rollDie', { ...dieView, display: schema }]]))
		const call = { ...succeeded, ...fields }

		// Act
		const shown = [views.viewOf('1-1', call), views.viewOf('1-1', call)]

		// Assert
		expect(shown).toEqual([undefined, undefined])
		expect(warned).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(reason))
	})

	test('gives none any more for a call whose view failed, and still one for another call', () => {
		// Arrange
		const views = callViews(toolViews)

		// Act
		views.giveUp('1-1')

		// Assert
		expect(views.viewOf('1-1', succeeded)).toBeUndefined()
		expect(views.viewOf('1-2', succeeded)).toBeDefined()
	})
})
