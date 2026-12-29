import { Image } from 'microsandbox'
import { abortable } from '../abortable.mts'
import type { BackendLifetime } from '../backend-lifetime.mts'
import { namesReference } from '../built-image.mts'

/** Whether the image store has `reference`. Close waits for the SDK's listing; the caller moves on when `abortSignal` aborts. */
export async function hasImage(reference: string, lifetime: BackendLifetime, abortSignal: AbortSignal): Promise<boolean> {
	const images = await abortable(lifetime.keep(Image.list()), abortSignal)
	return images.some((image) => namesReference(image.reference, reference))
}
