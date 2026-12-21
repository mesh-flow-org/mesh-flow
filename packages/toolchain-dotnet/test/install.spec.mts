import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { toPrompt } from '@mesh-flow/core'
import { duration, sleep } from '@mesh-flow/duration'
import { describe, expect, test, vi } from 'vitest'
import { installDependencies } from '../src/packages/install-dependencies.mts'
import { requireSdk, sdkInstalled } from '../src/sdk-installed.mts'
import { fakeDotnet } from './support/fake-dotnet.mts'
import { temporaryDirectory } from './support/temporary-directory.mts'
import { toolContext } from './support/tool-context.mts'

/** How soon a call that stopped has to settle. */
const promptly = duration.of('2s')

/** Time for the fake `dotnet` to have started before the call stops. */
const startedTime = duration.of('500ms')

/** For waits in tests that nothing stops. */
const neverAborted = new AbortController().signal

/** What `dotnet --list-sdks` writes with one SDK. */
const oneSdk = '10.0.100 [/usr/share/dotnet/sdk]\n'

/** A checkout with a solution at its root. */
async function solutionCheckout(): Promise<{ directory: string }> {
	const directory = await temporaryDirectory()
	await writeFile(path.join(directory, 'App.slnx'), '<Solution />')
	return { directory }
}

/** The log file a failed restore's result names. */
function logOf(detail: string): string {
	const log = /the output is in (.+)\.$/.exec(detail)?.[1]
	if (log === undefined) throw new Error(`No log in: ${detail}`)
	return log
}

describe('installDependencies', () => {
	test('restores the checkout, and renders as its sentence in a prompt', async () => {
		// Arrange
		const cli = await fakeDotnet({})
		const checkout = await solutionCheckout()

		// Act
		const result = await installDependencies(checkout, {}, toolContext())

		// Assert
		expect(result.state).toBe('installed')
		expect(result[toPrompt]()).toBe(result.detail)
		expect(await cli.calls()).toEqual([['restore', checkout.directory, '-nologo', '--disable-build-servers']])
	})

	test('restores the target, in its directory', async () => {
		// Arrange
		const cli = await fakeDotnet({})
		const directory = await temporaryDirectory()
		await mkdir(path.join(directory, 'src'))

		// Act
		const result = await installDependencies({ directory }, { target: 'src/App.slnx' }, toolContext())

		// Assert
		expect(result.state).toBe('installed')
		expect(await cli.calls()).toEqual([['restore', path.join(directory, 'src', 'App.slnx'), '-nologo', '--disable-build-servers']])
	})

	test('has nothing to install without a solution or project at the root, and runs nothing', async () => {
		// Arrange
		const cli = await fakeDotnet({})
		const directory = await temporaryDirectory()

		// Act
		const result = await installDependencies({ directory }, {}, toolContext())

		// Assert
		expect(result.state).toBe('nothing to install')
		expect(await cli.calls()).toEqual([])
	})

	test("a failed restore is a result that names the file dotnet's output is in", async () => {
		// Arrange
		await fakeDotnet({ restore: { exitCode: 1, stdout: 'error NU1101: Unable to find package Team.Contracts.' } })
		const checkout = await solutionCheckout()

		// Act
		const result = await installDependencies(checkout, {}, toolContext())

		// Assert
		expect(result.state).toBe('failed')
		expect(await readFile(logOf(result.detail), 'utf8')).toBe('error NU1101: Unable to find package Team.Contracts.')
	})

	test('a restore without dotnet is a failed restore', async () => {
		// Arrange
		vi.stubEnv('PATH', await temporaryDirectory())
		const checkout = await solutionCheckout()

		// Act
		const result = await installDependencies(checkout, {}, toolContext())

		// Assert
		expect(result.state).toBe('failed')
	})

	test('a restore that takes longer than its timeout is stopped, and failed', async () => {
		// Arrange
		await fakeDotnet({ restore: { hang: true } })
		const checkout = await solutionCheckout()
		const timeout = duration.of('500ms')

		// Act
		const result = await installDependencies(checkout, { timeout }, toolContext())

		// Assert
		expect(result.state).toBe('failed')
		expect(await readFile(logOf(result.detail), 'utf8')).toMatch(/^Stopped after 500ms\./)
	})

	test('a stop settles promptly, with its reason, while dotnet never exits', async () => {
		// Arrange
		await fakeDotnet({ restore: { hang: true } })
		const checkout = await solutionCheckout()
		const controller = new AbortController()
		const installing = installDependencies(checkout, { timeout: 'indefinite' }, { abortSignal: controller.signal })
		await sleep(startedTime, neverAborted)
		const stoppedAt = performance.now()

		// Act
		controller.abort(new Error('The run stopped.'))

		// Assert
		await expect(installing).rejects.toThrow('The run stopped.')
		expect(performance.now() - stoppedAt).toBeLessThan(promptly.to('ms'))
	})
})

describe('sdkInstalled', () => {
	test('is true when dotnet lists an SDK', async () => {
		// Arrange
		await fakeDotnet({ '--list-sdks': { stdout: oneSdk } })

		// Act
		const installed = await sdkInstalled(toolContext())

		// Assert
		expect(installed).toBe(true)
	})

	test('is false when dotnet lists none, as with only runtimes', async () => {
		// Arrange
		await fakeDotnet({ '--list-sdks': { stdout: '' } })

		// Act
		const installed = await sdkInstalled(toolContext())

		// Assert
		expect(installed).toBe(false)
	})

	test("is false when there's no dotnet", async () => {
		// Arrange
		vi.stubEnv('PATH', await temporaryDirectory())

		// Act
		const installed = await sdkInstalled(toolContext())

		// Assert
		expect(installed).toBe(false)
	})

	test('a stop rejects with its reason', async () => {
		// Arrange
		await fakeDotnet({ '--list-sdks': { hang: true } })
		const controller = new AbortController()
		const checking = sdkInstalled({ abortSignal: controller.signal })

		// Act
		controller.abort(new Error('The run stopped.'))

		// Assert
		await expect(checking).rejects.toThrow('The run stopped.')
	})
})

describe('requireSdk', () => {
	test('resolves when there is one', async () => {
		// Arrange
		await fakeDotnet({ '--list-sdks': { stdout: oneSdk } })

		// Act
		const requiring = requireSdk(toolContext())

		// Assert
		await expect(requiring).resolves.toBeUndefined()
	})

	test("fails, saying so, when there's none", async () => {
		// Arrange
		vi.stubEnv('PATH', await temporaryDirectory())

		// Act
		const requiring = requireSdk(toolContext())

		// Assert
		await expect(requiring).rejects.toThrow('The sandbox has no')
	})
})
