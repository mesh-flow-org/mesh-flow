import { readFile } from 'node:fs/promises'
import { expect, test } from 'vitest'
import { stubs } from '../src/stubs.mts'

test('every view is of one of our host tools, so a renamed tool fails here and not silently in the run view', async () => {
	// Arrange
	// Read rather than imported: the views need a browser.
	const source = await readFile(new URL('../src/ui/connector-ui.mts', import.meta.url), 'utf8')

	// Act
	const viewed = [...source.matchAll(/^\t(?<tool>\w+): \{$/gm)].map((match) => match.groups?.['tool'])

	// Assert
	expect(viewed.length).toBeGreaterThan(0)
	expect(Object.values(stubs).map((stub) => stub.name)).toEqual(expect.arrayContaining(viewed))
})
