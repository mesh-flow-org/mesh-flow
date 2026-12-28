import { createHash } from 'node:crypto'
import { temporaryDirectory } from '@mesh-flow/test-support'
import { describe, expect, test } from 'vitest'
import { installConnectors, type FixtureConnector } from './support/fixture-connector.mts'
import { send, servedUi } from './support/served-ui.mts'

/** A built `./ui` module. The server only passes it on. */
const ui = 'export const ui = {}'

/** The peer versions the test page has. */
const fittingPeers = { '@rooted/components': '1.0.0-beta.17', zod: '^4.6.7' }

/** A UI whose home has `connectors`, and a way to ask it for a path with its cookie. */
async function uiWith(connectors: readonly FixtureConnector[]) {
	const home = await temporaryDirectory()
	const connectorsFrom = await installConnectors(home, connectors)
	const { url, cookie } = await servedUi({ home, connectorsFrom })
	return { url, get: (route: string) => send(url, route, { headers: { cookie } }) }
}

describe('connector views', () => {
	test('lists and serves the views a connector ships, and leaves out one that ships none', async () => {
		// Arrange
		const { get } = await uiWith([{ name: '@mesh-flow/dice', ui, peerDependencies: fittingPeers }, { name: '@mesh-flow/plain' }])

		// Act
		const list = await get('/api/connector-ui')
		const module = await get('/connector-ui/@mesh-flow/dice/ui.mjs')
		const none = await get('/connector-ui/@mesh-flow/plain/ui.mjs')

		// Assert
		expect(JSON.parse(list.body)).toEqual([{ package: '@mesh-flow/dice', url: '/connector-ui/@mesh-flow/dice/ui.mjs' }])
		expect(module).toMatchObject({ status: 200, body: ui })
		expect(module.headers['content-type']).toContain('text/javascript')
		expect(none.status).toBe(404)
	})

	test('keeps views off that were built for another rooted, and says why', async () => {
		// Arrange
		const { get } = await uiWith([{ name: '@mesh-flow/dice', ui, peerDependencies: { '@rooted/components': '1.0.0-beta.16' } }])

		// Act
		const list = await get('/api/connector-ui')
		const module = await get('/connector-ui/@mesh-flow/dice/ui.mjs')

		// Assert
		expect(JSON.parse(list.body)).toEqual([
			{ package: '@mesh-flow/dice', problem: 'It needs @rooted/components 1.0.0-beta.16, and this UI has 1.0.0-beta.17.' },
		])
		expect(module.status).toBe(404)
	})

	test("never runs views of a package that isn't ours", async () => {
		// Arrange
		const { get } = await uiWith([{ name: '@team/dice', ui, peerDependencies: fittingPeers }])

		// Act
		const list = await get('/api/connector-ui')
		const module = await get('/connector-ui/@team/dice/ui.mjs')

		// Assert
		expect(JSON.parse(list.body)).toEqual([])
		expect(module.status).toBe(404)
	})

	test('needs the access cookie', async () => {
		// Arrange
		const { url } = await uiWith([{ name: '@mesh-flow/dice', ui, peerDependencies: fittingPeers }])

		// Act
		const module = await send(url, '/connector-ui/@mesh-flow/dice/ui.mjs')

		// Assert
		expect(module.status).toBe(401)
	})
})

describe('import map', () => {
	test('is the one inline script the page may run', async () => {
		// Arrange
		const map = '{"imports":{"zod":"/assets/zod.js"}}'
		const { url, cookie } = await servedUi({ page: `<!doctype html><script type="importmap">${map}</script>` })

		// Act
		const page = await send(url, '/', { headers: { cookie } })

		// Assert
		const hash = createHash('sha256').update(map).digest('base64')
		expect(page.headers['content-security-policy']).toContain(`script-src 'self' 'sha256-${hash}';`)
	})
})
