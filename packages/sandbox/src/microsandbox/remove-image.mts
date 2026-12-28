import { Image, ImageNotFoundError } from 'microsandbox'
import { abortable } from '../abortable.mts'

/**
 * Removes an image when it's there: one already gone, also by a removal at the same time, is fine.
 * One a sandbox still depends on is refused. The caller moves on when `abortSignal` aborts.
 */
export async function removeImageIfThere(reference: string, abortSignal: AbortSignal): Promise<void> {
	try {
		await abortable(Image.remove(reference), abortSignal)
	} catch (error) {
		if (error instanceof ImageNotFoundError) return
		throw error
	}
}
