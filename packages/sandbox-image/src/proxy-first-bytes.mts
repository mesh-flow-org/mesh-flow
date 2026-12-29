import type { Duplex } from 'node:stream'
import { duration } from '@mesh-flow/duration'
import { hostNameIn } from './host-name-in.mts'
import { maximumRecordLength, recordHeaderLength } from './server-name-in.mts'

/** How long a client may take to name its host over a tunnel to an address. */
const firstBytesTimeout = duration.of('10s')

/**
 * How many bytes a client may send over a tunnel to an address before it names its host: the
 * largest TLS record and its header, which holds a whole ClientHello.
 */
const maximumFirstBytes = maximumRecordLength + recordHeaderLength

/** Why a tunnel's first bytes weren't read: the proxy or the client went away. */
const stopped = { problem: 'the tunnel was closed.' } as const

/** The host a client named in its first bytes, with those bytes, or why it named none. */
export type FirstBytesNaming = { readonly name: string; readonly firstBytes: Buffer } | { readonly problem: string }

/**
 * Reads what a client sends first over a tunnel that is already open, until it names its host in
 * a TLS ClientHello or an HTTP `Host`. The client is paused once it has, so the bytes read are
 * sent on before anything after them. Aborting `abortSignal` stops the reading.
 */
export async function nameInFirstBytes(client: Duplex, head: Buffer, abortSignal: AbortSignal): Promise<FirstBytesNaming> {
	if (abortSignal.aborted) return stopped
	const { promise, resolve } = Promise.withResolvers<FirstBytesNaming>()
	let received = head
	const finish = (naming: FirstBytesNaming) => {
		clearTimeout(timer)
		abortSignal.removeEventListener('abort', onAbort)
		client.off('data', onData)
		client.off('end', onEnd)
		client.pause()
		resolve(naming)
	}
	const read = () => {
		const reading = hostNameIn(received)
		if ('name' in reading) finish({ name: reading.name, firstBytes: received })
		else if ('none' in reading || received.length >= maximumFirstBytes) finish({ problem: 'it named no host, as TLS or plain HTTP would.' })
	}
	const onData = (chunk: Buffer) => {
		received = Buffer.concat([received, chunk])
		read()
	}
	const onAbort = () => {
		finish(stopped)
	}
	// A client that sends nothing more won't name its host later either.
	const onEnd = () => {
		finish({ problem: 'it named no host before it stopped sending.' })
	}
	const timer = setTimeout(() => {
		finish({ problem: `it named no host within ${firstBytesTimeout.toString()}.` })
	}, firstBytesTimeout.to('ms'))
	abortSignal.addEventListener('abort', onAbort, { once: true })
	client.on('data', onData)
	client.once('end', onEnd)
	read()
	if (client.readableEnded) onEnd()
	return await promise
}
