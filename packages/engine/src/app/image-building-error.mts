import { EngineError } from '../engine/engine-error.mts'

/** The refusal of a run that would start or continue while a deploy builds the sandbox image it may need. */
class ImageBuildingError extends EngineError {
	constructor() {
		super('unavailable', 'The sandbox image is being built for a deploy: runs start and continue again once it is ready.')
		this.name = 'ImageBuildingError'
	}
}

/** The refusal of a run that would start or continue while a deploy builds the sandbox image. */
export function imageBuildingError(): EngineError {
	return new ImageBuildingError()
}

/** Whether `error` refused a run because a deploy builds the sandbox image. */
export function isImageBuilding(error: unknown): boolean {
	return error instanceof ImageBuildingError
}
