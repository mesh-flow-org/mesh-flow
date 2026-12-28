import { EngineError } from '../engine/engine-error.mts'

/** Why a run doesn't start or continue now: a deploy is building the sandbox image it may need. */
const imageBuildingMessage = 'The sandbox image is being built for a deploy: runs start and continue again once it is ready.'

/** The refusal of a run that would start or continue while a deploy builds the sandbox image. */
export function imageBuildingError(): EngineError {
	return new EngineError('unavailable', imageBuildingMessage)
}

/** Whether `error` refused a run because a deploy builds the sandbox image. */
export function isImageBuilding(error: unknown): boolean {
	return error instanceof EngineError && error.code === 'unavailable' && error.message === imageBuildingMessage
}
