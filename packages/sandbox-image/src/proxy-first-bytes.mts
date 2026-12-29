import type { Duplex } from 'node:stream'
import { duration } from '@mesh-flow/duration'
import { hostNameIn } from './host-name-in.mts'

/** How long a client may take to name its host over a tunnel to an address. */
const firstBytesTimeout = duration.of('10s')

/**
 * How many bytes a client may send over a tunnel to an address before it names its host: the
 * largest TLS record, 16 KiB and its 5-byte header, which holds a whole ClientHello.
 */
const maximumFirstBytes = 16 * 1024 + 5

/** The host a client named in its first bytes, with those bytes, or why it named none. */
export type FirstBytesNaming = { readonly name: string; readonly firstBytes: Buffer } | { readonly problem: string }

/**
 * Reads what a client sends first over a tunnel that is already open, until it names its host in
 * a TLS ClientHello or an HTTP `Host`. The client is paused once it has, so the bytes read are
 * sent on before anything after them. Aborting `abortSignal` stops the reading.
 */
export async function nameInFirstBytes(client: Duplex, head: Buffer, abortSignal: AbortSignal): Promise<FirstBytesNaming> {
	const { promise, resolve } = Promise.withResolvers<FirstBytesNaming>()
	let received = head
	const finish = (naming: FirstBytesNaming) => {
		clearTimeout(timer)
		abortSignal.removeEventListener('abort', onAbort)
		client.off('data', onData)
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
		finish({ problem: 'the proxy stopped.' })
	}
	const timer = setTimeout(() => {
		finish({ problem: `it named no host within ${firstBytesTimeout.toString()}.` })
	}, firstBytesTimeout.to('ms'))
	abortSignal.addEventListener('abort', onAbort, { once: true })
	client.on('data', onData)
	read()
	return await promise
}
