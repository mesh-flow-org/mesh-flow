import { describe, expect, test } from 'vitest'
import { imageBuildingError, isImageBuilding } from '../src/app/image-building-error.mts'
import { EngineError } from '../src/engine/engine-error.mts'

describe('isImageBuilding', () => {
	test('tells a run refused while the image builds from other refusals', () => {
		// Arrange
		const refusals = [imageBuildingError(), new EngineError('unavailable', 'No key for the model.'), new Error('Other.')]

		// Act
		const building = refusals.map(isImageBuilding)

		// Assert
		expect(building).toEqual([true, false, false])
	})
})
