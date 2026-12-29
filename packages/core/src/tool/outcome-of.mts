import type { ToolOutcome } from './tool.mts'

/** What a tool says about its calls for the run view. */
interface ShownCall<Input, Output> {
	readonly describe?: (input: Input, output: Output) => string
	readonly display?: (input: Input, output: Output) => unknown
}

/**
 * What a call returned, with the line its tool's `describe` gives and the data its `display` gives.
 * One that throws only loses its own part, since the call did its work: without a title the run view
 * shows the tool's name, and without a display the call's input and result.
 */
export function outcomeOf<Input, Output>(
	{ describe, display }: ShownCall<Input, Output>,
	input: Input,
	output: Output,
): ToolOutcome<Output> {
	return {
		output,
		title: unlessItThrows(() => describe?.(input, output)),
		display: unlessPromised(unlessItThrows(() => display?.(input, output))),
	}
}

/**
 * `value`, unless it's the promise of an async `display`, which the event can't wait for. A rejection
 * of it is dropped, since nobody else handles it and it would end the process.
 */
function unlessPromised(value: unknown): unknown {
	if (!(value instanceof Promise)) return value
	value.catch(() => undefined)
	return undefined
}

function unlessItThrows<Result>(work: () => Result): Result | undefined {
	try {
		return work()
	} catch {
		return undefined
	}
}
