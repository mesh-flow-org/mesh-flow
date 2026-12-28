import { Image, ImageNotFoundError } from 'microsandbox'

/** Removes an image when it's there: one already gone, also by a removal at the same time, is fine. */
export async function removeImageIfThere(reference: string): Promise<void> {
	try {
		await Image.remove(reference)
	} catch (error) {
		if (error instanceof ImageNotFoundError) return
		throw error
	}
}
