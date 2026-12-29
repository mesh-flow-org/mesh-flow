import { duration, type Duration } from '@mesh-flow/duration'
import { parseImageName } from './image-name.mts'
import { messageOf } from './message-of.mts'
import { digestPattern, manifestAccept } from './oci.mts'

/** How long looking up a digest may take before the registry counts as unreachable. */
const lookUpTimeout = duration.of('30s')

/** What {@link baseImageDigest} found: the digest the image's tag points at now, or why it couldn't tell. */
export type BaseImageDigest = { readonly success: true; readonly digest: string } | { readonly success: false; readonly problem: string }

/**
 * The digest a base image's tag points at now, from its registry, so an image built from it is
 * built again once the tag moves, such as `node:26-slim` after a Node.js release. One `HEAD` request,
 * with an anonymous pull token where the registry asks for one. A reference pinned by digest is
 * its own answer. A registry that wants a sign-in, or that can't be reached, is a problem, which
 * the caller decides what to do with. So is a registry that doesn't answer within `timeout`, 30
 * seconds unless given; an abort of `abortSignal` rejects.
 */
export async function baseImageDigest(
	image: string,
	abortSignal: AbortSignal,
	timeout: Duration = lookUpTimeout,
): Promise<BaseImageDigest> {
	const { registry, repository, reference } = parseImageName(image)
	if (digestPattern.test(reference)) return { success: true, digest: reference }
	const url = `https://${registry}/v2/${repository}/manifests/${encodeURIComponent(reference)}`
	const timeoutAbortSignal = timeout.toAbortSignal()
	const lookUpAbortSignal = AbortSignal.any([abortSignal, timeoutAbortSignal])
	try {
		let response = await headManifest(url, lookUpAbortSignal)
		const challenge = response.headers.get('www-authenticate')
		if (response.status === 401 && challenge !== null) {
			const token = await anonymousToken(challenge, lookUpAbortSignal)
			if (token === undefined) return { success: false, problem: `${registry} wants a sign-in to look up ${image}.` }
			response = await headManifest(url, lookUpAbortSignal, token)
		}
		const digest = response.headers.get('docker-content-digest')
		if (!response.ok || digest === null || !digestPattern.test(digest)) {
			return { success: false, problem: `${registry} answered ${String(response.status)} for ${image}, without its digest.` }
		}
		return { success: true, digest }
	} catch (error) {
		abortSignal.throwIfAborted()
		if (timeoutAbortSignal.aborted) {
			return { success: false, problem: `${registry} didn't answer within ${String(timeout)} to look up ${image}.` }
		}
		return {
			success: false,
			problem: `${registry} can't be reached to look up ${image}: ${messageOf(error)}`,
		}
	}
}

/** The only protocol a token realm is asked over. */
const secureRealmProtocol = 'https:'

/** A `HEAD` request for the manifest at `url`, with an anonymous pull token when there is one. */
async function headManifest(url: string, abortSignal: AbortSignal, token?: string): Promise<Response> {
	const authorization: Record<string, string> = token === undefined ? {} : { authorization: `Bearer ${token}` }
	return fetch(url, { method: 'HEAD', headers: { accept: manifestAccept, ...authorization }, signal: abortSignal })
}

/**
 * A pull token from the realm a `WWW-Authenticate: Bearer …` challenge names, without credentials.
 * Only an `https:` realm is asked: the registry names it, and a plain `http:` one could be anything
 * on this machine's network whose answer is then sent on as a token.
 */
async function anonymousToken(challenge: string, abortSignal: AbortSignal): Promise<string | undefined> {
	if (!/^bearer /i.test(challenge)) return undefined
	const parameters = new Map([...challenge.matchAll(/(\w+)="([^"]*)"/g)].map((match) => [match[1] ?? '', match[2] ?? '']))
	const realm = parameters.get('realm')
	if (realm === undefined) return undefined
	const tokenUrl = URL.parse(realm)
	if (tokenUrl?.protocol !== secureRealmProtocol) return undefined
	for (const name of ['service', 'scope']) {
		const value = parameters.get(name)
		if (value !== undefined) tokenUrl.searchParams.set(name, value)
	}
	const response = await fetch(tokenUrl, { signal: abortSignal })
	if (!response.ok) return undefined
	const body: unknown = await response.json()
	if (typeof body !== 'object' || body === null) return undefined
	// Docker Hub answers `token`; the OAuth 2 spec, which some registries follow, `access_token`.
	if ('token' in body && typeof body.token === 'string') return body.token
	if ('access_token' in body && typeof body.access_token === 'string') return body.access_token
	return undefined
}
