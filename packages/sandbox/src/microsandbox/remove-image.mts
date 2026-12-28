import { Image, ImageNotFoundError } from 'microsandbox'
import { abortable } from '../abortable.mts'
import type { BackendLifetime } from '../backend-lifetime.mts'

/**
 * Removes an image when it's there: one already gone, also by a removal at the same time, is fine.
 * One a sandbox still depends on is refused. Close waits for the SDK's removal; the caller moves on
 * when `abortSignal` aborts.
 */
export async function removeImageIfThere(reference: string, lifetime: BackendLifetime, abortSignal: AbortSignal): Promise<void> {
	try {
		await abortable(lifetime.keep(Image.remove(reference)), abortSignal)
	} catch (error) {
		if (error instanceof ImageNotFoundError) return
		throw error
	}
}
