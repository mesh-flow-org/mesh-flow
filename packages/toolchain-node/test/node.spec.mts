import path from 'node:path'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { duration, runCheck, sleep, toPrompt } from '@mesh-flow/core'
import { describe, expect, test } from 'vitest'
import { installDependencies } from '../src/install-dependencies.mts'
import { scriptPasses } from '../src/script-passes.mts'
import { runScript } from '../src/script.mts'
import { requireSdk, sdkInstalled } from '../src/sdk-installed.mts'
import { fakeNpm, noNpm } from './support/fake-npm.mts'
import { temporaryDirectory } from './support/temporary-directory.mts'

/** How soon a call that stopped has to settle. */
const promptly = duration.of('2s')

/** Time for the fake `npm` to have started before the call stops. */
const startedTime = duration.of('500ms')

/** For waits in tests that nothing stops. */
const neverAborted = new AbortController().signal

/** A signal nothing aborts, for calls from code outside a run. */
const context = () => ({ abortSignal: new AbortController().signal })

/** A checkout with these files in it, each with `{}` as its content. */
async function checkoutWith(...files: string[]): Promise<{ directory: string }> {
	const directory = await temporaryDirectory()
	for (const file of files) await writeFile(path.join(directory, file), '{}')
	return { directory }
}

/** A checkout whose `package.json` has these scripts, and these files beside it. */
async function checkoutWithScripts(scripts: Readonly<Record<string, string>>, ...files: string[]): Promise<{ directory: string }> {
	const checkout = await checkoutWith(...files)
	await writeFile(path.join(checkout.directory, 'package.json'), JSON.stringify({ scripts }))
	return checkout
}

/** The log file a failed install's result names. */
function logOf(detail: string): string {
	const log = /the output is in (.+)\.$/.exec(detail)?.[1]
	if (log === undefined) throw new Error(`No log in: ${detail}`)
	return log
}

describe('installDependencies', () => {
	test.each([
		{ lockfile: 'package-lock.json', command: ['ci', '--no-audit', '--no-fund'] },
		{ lockfile: undefined, command: ['install', '--no-package-lock', '--no-audit', '--no-fund'] },
	])('installs as the lockfile says: $lockfile', async ({ lockfile, command }) => {
		// Arrange
		const cli = await fakeNpm()
		const checkout = await checkoutWith('package.json', ...(lockfile === undefined ? [] : [lockfile]))

		// Act
		const result = await installDependencies(checkout, {}, context())

		// Assert
		expect(result.state).toBe('installed')
		expect(await cli.calls()).toEqual([command])
	})

	test('installs a pnpm lockfile with the pnpm that packageManager names, through npm exec', async () => {
		// Arrange
		const cli = await fakeNpm()
		const checkout = await checkoutWith('pnpm-lock.yaml')
		await writeFile(path.join(checkout.directory, 'package.json'), JSON.stringify({ packageManager: 'pnpm@10.28.0+sha512.abc' }))

		// Act
		const result = await installDependencies(checkout, {}, context())

		// Assert
		expect(result.state).toBe('installed')
		expect(await cli.calls()).toEqual([['exec', '--yes', '--package=pnpm@10.28.0', '--', 'pnpm', 'install', '--frozen-lockfile']])
	})

	test('installs the project in the directory `project` names', async () => {
		// Arrange
		const cli = await fakeNpm()
		const checkout = await checkoutWith()
		const project = path.join(checkout.directory, 'app')
		await mkdir(project)
		await writeFile(path.join(project, 'package.json'), '{}')
		await writeFile(path.join(project, 'package-lock.json'), '{}')

		// Act
		const result = await installDependencies(checkout, { project: 'app' }, context())

		// Assert
		expect(result.state).toBe('installed')
		expect(result.detail).toContain(project)
		expect(await cli.calls()).toEqual([['ci', '--no-audit', '--no-fund']])
	})

	test('renders as its sentence in a prompt', async () => {
		// Arrange
		await fakeNpm()
		const checkout = await checkoutWith('package.json')

		// Act
		const result = await installDependencies(checkout, {}, context())

		// Assert
		expect(result[toPrompt]()).toBe(result.detail)
		expect(result.detail).toContain(checkout.directory)
	})

	test('has nothing to install without a package.json, and runs nothing', async () => {
		// Arrange
		const cli = await fakeNpm()
		const checkout = await checkoutWith()

		// Act
		const result = await installDependencies(checkout, {}, context())

		// Assert
		expect(result.state).toBe('nothing to install')
		expect(await cli.calls()).toEqual([])
	})

	test.each(['yarn.lock', 'bun.lock', 'bun.lockb'])("doesn't handle %s, and runs nothing", async (lockfile) => {
		// Arrange
		const cli = await fakeNpm()
		const checkout = await checkoutWith('package.json', 'package-lock.json', lockfile)

		// Act
		const result = await installDependencies(checkout, {}, context())

		// Assert
		expect(result.state).toBe('not handled')
		expect(result.detail).toContain(lockfile)
		expect(await cli.calls()).toEqual([])
	})

	test("a failed install is a result that names the file npm's output is in", async () => {
		// Arrange
		await fakeNpm({ ci: { exitCode: 1, stdout: 'npm error code ERESOLVE' } })
		const checkout = await checkoutWith('package.json', 'package-lock.json')

		// Act
		const result = await installDependencies(checkout, {}, context())

		// Assert
		expect(result.state).toBe('failed')
		expect(await readFile(logOf(result.detail), 'utf8')).toBe('npm error code ERESOLVE')
	})

	test('a failed install of the same checkout names the same file, so a prompt with it stays the same', async () => {
		// Arrange
		await fakeNpm({ ci: { exitCode: 1, stdout: 'failed' } })
		const checkout = await checkoutWith('package.json', 'package-lock.json')
		const first = await installDependencies(checkout, {}, context())

		// Act
		const second = await installDependencies(checkout, {}, context())

		// Assert
		expect(second.detail).toBe(first.detail)
	})

	test('an install that takes longer than its timeout is stopped, and failed', async () => {
		// Arrange
		await fakeNpm({ ci: { hang: true } })
		const checkout = await checkoutWith('package.json', 'package-lock.json')
		const timeout = duration.of('500ms')

		// Act
		const result = await installDependencies(checkout, { timeout }, context())

		// Assert
		expect(result.state).toBe('failed')
		expect(await readFile(logOf(result.detail), 'utf8')).toMatch(/^Stopped after 500ms\./)
	})

	test('a stop settles promptly, with its reason, while npm never exits', async () => {
		// Arrange
		await fakeNpm({ ci: { hang: true } })
		const checkout = await checkoutWith('package.json', 'package-lock.json')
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

describe('runScript', () => {
	test('runs the script with npm, passing its arguments after --', async () => {
		// Arrange
		const cli = await fakeNpm({ run: { stdout: 'all tests passed' } })
		const checkout = await checkoutWithScripts({ test: 'vitest run' })

		// Act
		const result = await runScript({ directory: checkout.directory, script: 'test', arguments: ['game.test.ts'] }, context())

		// Assert
		expect(result).toEqual({ succeeded: true, output: 'all tests passed' })
		expect(await cli.calls()).toEqual([['run', 'test', '--', 'game.test.ts']])
	})

	test('runs the script of a pnpm project with the pnpm that packageManager names, through npm exec', async () => {
		// Arrange
		const cli = await fakeNpm()
		const checkout = await checkoutWith('pnpm-lock.yaml')
		const packageJson = { packageManager: 'pnpm@10.28.0', scripts: { lint: 'oxlint' } }
		await writeFile(path.join(checkout.directory, 'package.json'), JSON.stringify(packageJson))

		// Act
		const result = await runScript({ directory: checkout.directory, script: 'lint' }, context())

		// Assert
		expect(result.succeeded).toBe(true)
		expect(await cli.calls()).toEqual([['exec', '--yes', '--package=pnpm@10.28.0', '--', 'pnpm', 'run', 'lint']])
	})

	test('runs with CI set, so a test runner runs once rather than watching', async () => {
		// Arrange
		await fakeNpm({ run: { printVariable: 'CI' } })
		const checkout = await checkoutWithScripts({ test: 'vitest' })

		// Act
		const result = await runScript({ directory: checkout.directory, script: 'test' }, context())

		// Assert
		expect(result.output).toBe('true')
	})

	test('a failed script is a result with its output', async () => {
		// Arrange
		await fakeNpm({ run: { exitCode: 1, stdout: '1 test failed' } })
		const checkout = await checkoutWithScripts({ test: 'vitest run' })

		// Act
		const result = await runScript({ directory: checkout.directory, script: 'test' }, context())

		// Assert
		expect(result).toEqual({ succeeded: false, output: '1 test failed' })
	})

	test("a script the project doesn't have fails, names the ones it has, and runs nothing", async () => {
		// Arrange
		const cli = await fakeNpm()
		const checkout = await checkoutWithScripts({ build: 'tsc', lint: 'oxlint' })

		// Act
		const result = await runScript({ directory: checkout.directory, script: 'test' }, context())

		// Assert
		expect(result.succeeded).toBe(false)
		expect(result.output).toContain('no "test" script. Its scripts: build, lint.')
		expect(await cli.calls()).toEqual([])
	})

	test('fails without a package.json, and runs nothing', async () => {
		// Arrange
		const cli = await fakeNpm()
		const checkout = await checkoutWith()

		// Act
		const result = await runScript({ directory: checkout.directory, script: 'test' }, context())

		// Assert
		expect(result.succeeded).toBe(false)
		expect(result.output).toContain('has no package.json')
		expect(await cli.calls()).toEqual([])
	})

	test('a stop settles promptly, with its reason, while the script never exits', async () => {
		// Arrange
		await fakeNpm({ run: { hang: true } })
		const checkout = await checkoutWithScripts({ test: 'vitest' })
		const controller = new AbortController()
		const running = runScript({ directory: checkout.directory, script: 'test' }, { abortSignal: controller.signal })
		await sleep(startedTime, neverAborted)
		const stoppedAt = performance.now()

		// Act
		controller.abort(new Error('The run stopped.'))

		// Assert
		await expect(running).rejects.toThrow('The run stopped.')
		expect(performance.now() - stoppedAt).toBeLessThan(promptly.to('ms'))
	})
})

describe('scriptPasses', () => {
	test('has no findings when the script passes', async () => {
		// Arrange
		await fakeNpm()
		const checkout = await checkoutWithScripts({ test: 'vitest run' })

		// Act
		const findings = await runCheck(scriptPasses(checkout, 'test'), context())

		// Assert
		expect(findings).toEqual([])
	})

	test('a failed script is a finding with its output', async () => {
		// Arrange
		await fakeNpm({ run: { exitCode: 1, stdout: 'game.test.ts: expected 5 dice' } })
		const checkout = await checkoutWithScripts({ test: 'vitest run' })

		// Act
		const findings = await runCheck(scriptPasses(checkout, 'test'), context())

		// Assert
		expect(findings).toEqual([{ source: 'test', message: 'game.test.ts: expected 5 dice' }])
	})

	test('runs the script of the project in the directory `project` names', async () => {
		// Arrange
		const cli = await fakeNpm()
		const checkout = await checkoutWith()
		await mkdir(path.join(checkout.directory, 'app'))
		await writeFile(path.join(checkout.directory, 'app', 'package.json'), JSON.stringify({ scripts: { test: 'vitest run' } }))

		// Act
		const findings = await runCheck(scriptPasses(checkout, 'test', { project: 'app' }), context())

		// Assert
		expect(findings).toEqual([])
		expect(await cli.calls()).toEqual([['run', 'test']])
	})

	test('a stop rejects with its reason, while the script never exits', async () => {
		// Arrange
		await fakeNpm({ run: { hang: true } })
		const checkout = await checkoutWithScripts({ test: 'vitest' })
		const controller = new AbortController()
		const checking = runCheck(scriptPasses(checkout, 'test'), { abortSignal: controller.signal })
		await sleep(startedTime, neverAborted)

		// Act
		controller.abort(new Error('The run stopped.'))

		// Assert
		await expect(checking).rejects.toThrow('The run stopped.')
	})
})

describe('sdkInstalled', () => {
	test('is true when npm runs', async () => {
		// Arrange
		await fakeNpm()

		// Act
		const installed = await sdkInstalled(context())

		// Assert
		expect(installed).toBe(true)
	})

	test("is false when there's no npm", async () => {
		// Arrange
		await noNpm()

		// Act
		const installed = await sdkInstalled(context())

		// Assert
		expect(installed).toBe(false)
	})

	test('a stop rejects with its reason', async () => {
		// Arrange
		await fakeNpm({ '--version': { hang: true } })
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
		await fakeNpm()

		// Act
		const requiring = requireSdk(context())

		// Assert
		await expect(requiring).resolves.toBeUndefined()
	})

	test("fails, saying so, when there's none", async () => {
		// Arrange
		await noNpm()

		// Act
		const requiring = requireSdk(context())

		// Assert
		await expect(requiring).rejects.toThrow('The sandbox has no')
	})
})
