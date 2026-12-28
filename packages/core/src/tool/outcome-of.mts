import type { ToolOutcome } from './tool.mts'

/** What a tool says about its calls for the run view. */
interface ShownCall<Input, Output> {
	readonly describe?: (input: Input, output: Output) => string
	readonly display?: (input: Input, output: Output) => unknown
}

/**
 * What a call returned, with the line its tool's `describe` gives and the data its `display` gives.
 * One that throws only loses its own part: the call did its work, so it doesn't fail for how it
 * looks in the run view, which falls back to the tool's name, and to the call's input and result.
 */
export function outcomeOf<Input, Output>(
	{ describe, display }: ShownCall<Input, Output>,
	input: Input,
	output: Output,
): ToolOutcome<Output> {
	return {
		output,
		title: unlessItThrows(() => describe?.(input, output)),
		display: unlessItThrows(() => display?.(input, output)),
	}
}

function unlessItThrows<Result>(work: () => Result): Result | undefined {
	try {
		return work()
	} catch {
		return undefined
	}
}
