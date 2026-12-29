import { constants } from 'node:fs'
import { chmod, mkdir, readdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { appImageDockerfile, appMountsFolder } from '@mesh-flow/protocol'
import { describe, expect, onTestFinished } from 'vitest'
import { uploadApp } from '../src/app/upload-app.mts'
import { withPackedApp } from '../src/cli/with-packed-app.mts'
import { hostBackend } from './support/host-backend.mts'
import { temporaryDirectory, test } from '@mesh-flow/test-support'
import { builtApp, runtimeScript } from './support/test-app.mts'

/** Read, write and enter for the owner, read and enter for the rest. */
const ownerAll = 0o755

describe.skipIf(process.platform !== 'linux')('uploadApp', () => {
	test('unpacks into a folder whose parent the image does not have, like /mesh-flow/app', async ({ abortSignal }) => {
		// Arrange
		const root = await temporaryDirectory()
		const sandbox = await hostBackend(root).create({ image: 'host', cpus: 1, memoryMb: 256 }, abortSignal)
		const folder = await builtApp({ ask: runtimeScript(`mailbox.send({ type: 'succeeded' })`) })

		// Act
		await withPackedApp(folder, (tarball) => uploadApp(sandbox, tarball, '/sandbox/mesh-flow/app', abortSignal), abortSignal)

		// Assert
		const files = path.join(root, sandbox.id, 'files', 'mesh-flow')
		expect(await readdir(files)).toEqual(['app'])
		const unpacked = await readdir(path.join(files, 'app'))
		expect(unpacked).toContain('mesh-flow.json')
		expect(unpacked).not.toContain('.app.tgz.b64')
	})
	test('leaves out what a Dockerfile sandbox is built from', async ({ abortSignal }) => {
		// Arrange
		const root = await temporaryDirectory()
		const sandbox = await hostBackend(root).create({ image: 'host', cpus: 1, memoryMb: 256 }, abortSignal)
		const folder = await builtApp({ ask: runtimeScript(`mailbox.send({ type: 'succeeded' })`) })
		await mkdir(path.dirname(path.join(folder, appImageDockerfile)), { recursive: true })
		await writeFile(path.join(folder, appImageDockerfile), 'FROM node:26-slim\n')

		// Act
		await withPackedApp(folder, (tarball) => uploadApp(sandbox, tarball, '/sandbox/mesh-flow/app', abortSignal), abortSignal)

		// Assert
		const unpacked = await readdir(path.join(root, sandbox.id, 'files', 'mesh-flow', 'app'))
		expect(unpacked).toContain('mesh-flow.json')
		expect(unpacked).not.toContain(path.dirname(appImageDockerfile))
	})
	test('makes what the app mounts read only', async ({ abortSignal }) => {
		// Arrange
		const root = await temporaryDirectory()
		const sandbox = await hostBackend(root).create({ image: 'host', cpus: 1, memoryMb: 256 }, abortSignal)
		const folder = await builtApp({ ask: runtimeScript(`mailbox.send({ type: 'succeeded' })`) })
		const mounted = path.join(folder, appMountsFolder, '0123456789ab', 'schemas')
		await mkdir(mounted, { recursive: true })
		await writeFile(path.join(mounted, 'table.json'), '{}')

		// Act
		await withPackedApp(folder, (tarball) => uploadApp(sandbox, tarball, '/sandbox/mesh-flow/app', abortSignal), abortSignal)

		// Assert
		const unpacked = path.join(root, sandbox.id, 'files', 'mesh-flow', 'app')
		const mounts = path.join(unpacked, appMountsFolder)
		// Writable again afterwards, or the temporary folder couldn't be removed.
		onTestFinished(() => restoreWrite(mounts))
		const file = path.join(mounts, '0123456789ab', 'schemas', 'table.json')
		await expect(writeAccess(file)).resolves.toBe(false)
		await expect(writeAccess(path.join(mounts, '0123456789ab', 'schemas'))).resolves.toBe(false)
		await expect(writeAccess(path.join(unpacked, 'mesh-flow.json'))).resolves.toBe(true)
	})
})

/** Whether the mode lets the owner write. The mode, not `access`: root may write either way. */
async function writeAccess(file: string): Promise<boolean> {
	return ((await stat(file)).mode & constants.S_IWUSR) !== 0
}

/** Gives the owner write access to `folder` and what's in it again. */
async function restoreWrite(folder: string): Promise<void> {
	await chmod(folder, ownerAll)
	for (const name of await readdir(folder, { recursive: true })) await chmod(path.join(folder, name), ownerAll)
}
