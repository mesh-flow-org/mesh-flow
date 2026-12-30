import { describe, expect, test, vi } from 'vitest'
import type { DeploymentVersion } from '../src/app/deployment.mts'
import { imageBuildingError } from '../src/app/image-building-error.mts'
import { webhookApi } from '../src/triggers/webhook-api.mts'

const secret = 'correct horse battery staple'
const sandbox = { image: 'node:26-slim', cpus: 1, memoryMb: 512 }

/** A version of the app with one webhook, signed with a secret header. */
const deployed: DeploymentVersion = {
	version: '0123456789ab',
	manifest: {
		entry: 'main.mjs',
		platform: { os: 'linux', cpu: 'x64' },
		description: {
			sandbox: { ...sandbox, registries: [] },
			workflows: [{ name: 'fix-issue', parameters: { type: 'object' } }],
			triggers: [
				{
					kind: 'webhook',
					id: 'fix-issue',
					workflow: 'fix-issue',
					payload: { type: 'object' },
					signature: { scheme: 'secret-header', header: 'x-webhook-secret' },
				},
			],
			tools: [],
			sites: [],
			providers: [],
			models: [],
			ui: {},
		},
		builtAt: '2026-12-28T12:00:00.000Z',
	},
	tarball: '/app/0123456789ab/app.tgz',
	sandbox,
}

describe('webhookApi', () => {
	test('asks the sender to deliver again later while a deploy builds the sandbox image', async () => {
		// Arrange
		const log = vi.fn()
		const api = webhookApi({
			engine: { runWithKey: () => undefined, startRun: () => Promise.reject(imageBuildingError()) },
			current: () => deployed,
			secrets: { get: () => Promise.resolve(secret), set: () => Promise.resolve() },
			log,
		})

		// Act
		const response = await api.request('/webhooks/fix-issue', {
			method: 'POST',
			headers: { 'x-webhook-secret': secret },
			body: JSON.stringify({ issue: 12 }),
		})

		// Assert
		expect(response.status).toBe(503)
		expect(response.headers.get('retry-after')).toBe('120')
		expect(await response.json()).toEqual({ error: 'The engine is building the sandbox image: deliver it again in a few minutes.' })
		expect(log).toHaveBeenCalledWith(expect.stringContaining('The sandbox image is being built for a deploy'))
	})
})
