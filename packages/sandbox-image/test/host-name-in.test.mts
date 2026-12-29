import { once } from 'node:events'
import { createServer } from 'node:net'
import { connect } from 'node:tls'
import { test } from '@mesh-flow/test-support'
import { describe, expect, onTestFinished } from 'vitest'
import { hostNameIn } from '../src/host-name-in.mts'

/** The first bytes a TLS client sends for `serverName`: its ClientHello, as Node.js writes it. */
async function clientHelloFor(serverName: string): Promise<Buffer> {
	const { promise, resolve } = Promise.withResolvers<Buffer>()
	const server = createServer((socket) => {
		socket.once('data', (bytes: Buffer) => {
			socket.destroy()
			resolve(bytes)
		})
	})
	server.listen(0, '127.0.0.1')
	await once(server, 'listening')
	onTestFinished(() => {
		server.close()
	})
	const address = server.address()
	if (address === null || typeof address === 'string') throw new Error('The server listens on no TCP port.')
	const client = connect({ host: '127.0.0.1', port: address.port, servername: serverName })
	client.on('error', () => undefined)
	onTestFinished(() => {
		client.destroy()
	})
	return await promise
}

/** Fewer bytes than a ClientHello's record header and handshake header. */
const cutShortLength = 20

describe('hostNameIn', () => {
	test('reads the server name of a TLS ClientHello', async () => {
		// Arrange
		const bytes = await clientHelloFor('registry.npmjs.org')

		// Act
		const reading = hostNameIn(bytes)

		// Assert
		expect(reading).toEqual({ name: 'registry.npmjs.org' })
	})

	test('needs more bytes for a ClientHello cut short', async () => {
		// Arrange
		const bytes = await clientHelloFor('registry.npmjs.org')

		// Act
		const reading = hostNameIn(bytes.subarray(0, cutShortLength))

		// Assert
		expect(reading).toEqual({ incomplete: true })
	})

	test('reads the Host of a plain HTTP request, without its port', () => {
		// Arrange
		const bytes = Buffer.from('GET /debian/ HTTP/1.1\r\nUser-Agent: apt\r\nhost: deb.debian.org:80\r\n\r\n')

		// Act
		const reading = hostNameIn(bytes)

		// Assert
		expect(reading).toEqual({ name: 'deb.debian.org' })
	})

	test('needs more bytes for an HTTP head that has not ended', () => {
		// Arrange
		const bytes = Buffer.from('GET /debian/ HTTP/1.1\r\nHost: deb')

		// Act
		const reading = hostNameIn(bytes)

		// Assert
		expect(reading).toEqual({ incomplete: true })
	})

	test('needs more bytes for an HTTP request cut off anywhere in its request line', () => {
		// Arrange
		const request = 'GET /debian/dists/bookworm/InRelease HTTP/1.1\r\n'
		const cuts = Array.from({ length: request.length }, (_, length) => Buffer.from(request.slice(0, length + 1)))

		// Act
		const readings = cuts.map((bytes) => hostNameIn(bytes))

		// Assert
		expect(readings.every((reading) => 'incomplete' in reading)).toBe(true)
	})

	test('skips a header line without a colon', () => {
		// Arrange
		const bytes = Buffer.from('GET /debian/ HTTP/1.1\r\nHosts\r\nHost: deb.debian.org\r\n\r\n')

		// Act
		const reading = hostNameIn(bytes)

		// Assert
		expect(reading).toEqual({ name: 'deb.debian.org' })
	})

	test('takes no server name that would break a line of the log', async () => {
		// Arrange
		const bytes = await clientHelloFor('a.example.org')
		bytes.write('\n', bytes.indexOf('a.example.org') + 1)

		// Act
		const reading = hostNameIn(bytes)

		// Assert
		expect(reading).toEqual({ none: true })
	})

	test('takes no Host that would break a line of the log', () => {
		// Arrange
		const bytes = Buffer.from('GET / HTTP/1.1\r\nHost: a.example\nReached b.example\r\n\r\n')

		// Act
		const reading = hostNameIn(bytes)

		// Assert
		expect(reading).toEqual({ none: true })
	})

	test('finds no name in another protocol', () => {
		// Arrange
		const bytes = Buffer.from('SSH-2.0-OpenSSH_9.9\r\n')

		// Act
		const reading = hostNameIn(bytes)

		// Assert
		expect(reading).toEqual({ none: true })
	})
})
