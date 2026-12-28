import type { IndexedHeading } from '@mesh-flow/protocol'

/**
 * Finds the headings a line falls under, or nothing above the first one. Lines are asked for in
 * order, so it only ever moves forward through `headings`, which are in the order of their lines.
 */
export function headingsByLine(headings: readonly IndexedHeading[]): (line: number) => string | undefined {
	let above = 0
	return (line) => {
		while ((headings[above]?.line ?? Infinity) <= line) above += 1
		return headings[above - 1]?.path
	}
}
