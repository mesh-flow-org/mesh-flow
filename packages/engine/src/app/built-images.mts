import { readFile } from 'node:fs/promises'
import { replaceFile } from '@mesh-flow/gateway'
import type { BuildNetworkRule } from '@mesh-flow/protocol'
import { z } from 'zod'
import { hasErrorCode, messageOf } from '../errors.mts'

/** An image built from one source: what it's called, the base image digest it was built on, and the network rules. */
const BuiltImage = z.object({
	reference: z.string(),
	baseDigest: z.string().optional(),
	/** The hosts its network rules allowed and denied, as `networkKey` writes them: under others it may have fetched otherwise. */
	network: z.string(),
})
export type BuiltImage = z.infer<typeof BuiltImage>

/** The images built so far, by the hash of their source. */
const BuiltImages = z.record(z.string(), BuiltImage)
export type BuiltImages = z.infer<typeof BuiltImages>

/** Where the images built so far are written, in the folder of the engine's sandbox images. */
export const builtImagesFile = 'built-images.json'

/**
 * The images built so far, by the hash of their source. None when nothing was built yet, or when
 * the record can't be read: it only saves builds, so the images are built again and it's written anew.
 */
export async function readBuiltImages(file: string, log: (message: string) => void, abortSignal: AbortSignal): Promise<BuiltImages> {
	try {
		return BuiltImages.parse(JSON.parse(await readFile(file, { encoding: 'utf8', signal: abortSignal })))
	} catch (error) {
		abortSignal.throwIfAborted()
		if (!hasErrorCode(error, 'ENOENT')) log(`The record of built sandbox images can't be read, so they're built again: ${messageOf(error)}`)
		return {}
	}
}

/** Writes `images` to `file` with `image` added, as what was built from the source with the hash `sourceHash`. */
export async function rememberBuiltImage(
	file: string,
	images: BuiltImages,
	{ sourceHash, image }: { readonly sourceHash: string; readonly image: BuiltImage },
	abortSignal: AbortSignal,
): Promise<void> {
	await replaceFile(file, JSON.stringify({ ...images, [sourceHash]: image }, null, '\t'), { abortSignal })
}

/**
 * What a build's network rules decide, as the text a built image is recorded with: the hosts they
 * allow and deny, sorted and once each, so the same rules in another order or split another way
 * reuse the image, and any change to what they let through builds it again.
 */
export function networkKey(rules: readonly BuildNetworkRule[]): string {
	const hostsOf = (kind: BuildNetworkRule['kind']) =>
		[...new Set(rules.filter((rule) => rule.kind === kind).flatMap((rule) => rule.hosts))].toSorted()
	return JSON.stringify({ allow: hostsOf('allow'), deny: hostsOf('deny') })
}
