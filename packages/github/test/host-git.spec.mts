import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import type { HostToolContext } from '@mesh-flow/gateway'
import { settlesWithin, temporaryDirectory, test } from '@mesh-flow/test-support'
import { git, localRemote, neverAnsweringProgram, refusingRemote } from '@mesh-flow/test-support/local-remote'
import { describe, expect, onTestFinished, vi } from 'vitest'
import { gitRemote } from '../src/host/git-remote.mts'
import { testToken } from './support/test-run.mts'

/** What a test's host tool context has besides the token: default a signal that never aborts, run `run-1`, and no log. */
interface ContextOptions {
	readonly abortSignal?: AbortSignal
	readonly runId?: string
	readonly log?: (line: string) => void
}

/** A host tool context whose credential store has the token. */
function context({
	abortSignal = new AbortController().signal,
	runId = 'run-1',
	log = () => undefined,
}: ContextOptions = {}): HostToolContext {
	return {
		abortSignal,
		runId,
		sites: [],
		log,
		credentials: {
			get: (name) => Promise.resolve(name === 'github/token' ? testToken : undefined),
		},
	}
}

/** How long a stopped call may take to settle while git hangs. */
const promptly = duration.of('3s')

/** How long git may take to make the clone and reach the remote: on a Windows runner, a few processes in a row take seconds. */
const reachesRemoteWithin = duration.of('15s')

/** A clone of a bundle, in a fresh directory. */
async function cloneBundle(bundle: Buffer, branch: string): Promise<string> {
	const root = await temporaryDirectory()
	const file = path.join(root, 'clone.bundle')
	await writeFile(file, bundle)
	const checkout = path.join(root, 'checkout')
	await git(root, 'clone', '--quiet', '--branch', branch, file, checkout)
	return checkout
}

describe('gitRemote', () => {
	test('fetches a repository into a bundle with its default branch, saying the branch is new', async () => {
		// Arrange
		const remote = await localRemote()
		const host = gitRemote({ directory: await temporaryDirectory(), remoteUrl: () => remote.url })

		// Act
		const fetched = await host.fetchBundle('team/app', 'fix/1', context())

		// Assert
		expect(fetched).toMatchObject({ defaultBranch: 'main', branchExists: false })
		const checkout = await cloneBundle(fetched.bundle, 'main')
		expect(await readFile(path.join(checkout, 'README.md'), 'utf8')).toBe('# Example\n')
		expect(
			(await git(checkout, 'branch', '--remotes'))
				.trim()
				.split('\n')
				.map((line) => line.trim()),
		).toEqual(['origin/main'])
	})

	test("writes the git commands of a fetch and git's output to the run's log", async () => {
		// Arrange
		const remote = await localRemote()
		const host = gitRemote({ directory: await temporaryDirectory(), remoteUrl: () => remote.url })
		const lines: string[] = []

		// Act
		await host.fetchBundle(
			'team/app',
			'fix/1',
			context({
				log: (line) => {
					lines.push(line)
				},
			}),
		)

		// Assert
		expect(lines).toContain("$ git fetch --progress --prune origin '+refs/heads/*:refs/heads/*'")
		expect(lines.some((line) => line.includes('[new branch]'))).toBe(true)
		expect(lines.join('\n')).not.toContain(testToken)
	})

	test('pushes the commits of a bundle the sandbox made to the branch, and sees the branch after that', async () => {
		// Arrange
		const remote = await localRemote()
		const host = gitRemote({ directory: await temporaryDirectory(), remoteUrl: () => remote.url })
		const fetched = await host.fetchBundle('team/app', 'fix/1', context())
		const checkout = await cloneBundle(fetched.bundle, 'main')
		await git(checkout, 'checkout', '--quiet', '-b', 'fix/1')
		await mkdir(path.join(checkout, 'src'), { recursive: true })
		await writeFile(path.join(checkout, 'src', 'fix.txt'), 'fixed\n')
		await git(checkout, 'add', '--all')
		await git(checkout, 'commit', '--quiet', '--message', 'Fix it')
		const bundleFile = path.join(checkout, '..', 'push.bundle')
		await git(checkout, 'bundle', 'create', '--quiet', bundleFile, 'origin/main..fix/1')

		// Act
		const head = await host.pushBundle('team/app', 'fix/1', await readFile(bundleFile), context())
		const again = await host.fetchBundle('team/app', 'fix/1', context())

		// Assert
		expect(head).toBe(await remote.head('fix/1'))
		expect(await remote.files('fix/1')).toEqual(['README.md', 'src/fix.txt'])
		expect(again.branchExists).toBe(true)
	})

	test('serves runs that fetch and push the same repository at once, one at a time on its clone', async () => {
		// Arrange
		const remote = await localRemote()
		const branches = ['fix/1', 'fix/2', 'fix/3', 'fix/4', 'fix/5']
		for (const branch of branches) await remote.commit(branch, `${branch.replace('/', '-')}.txt`, 'fixed\n')
		const host = gitRemote({ directory: await temporaryDirectory(), remoteUrl: () => remote.url })
		const fetched = await host.fetchBundle('team/app', 'fix/1', context())
		const checkout = await cloneBundle(fetched.bundle, 'fix/1')
		await writeFile(path.join(checkout, 'later.txt'), 'later\n')
		await git(checkout, 'add', '--all')
		await git(checkout, 'commit', '--quiet', '--message', 'Later')
		const bundleFile = path.join(checkout, '..', 'push.bundle')
		await git(checkout, 'bundle', 'create', '--quiet', bundleFile, 'origin/fix/1..fix/1')
		const other = gitRemote({ directory: await temporaryDirectory(), remoteUrl: () => remote.url })

		// Act: a fresh host clone takes eight fetches at once, and a push lands while another host fetches.
		const fetches = await Promise.allSettled(branches.concat(branches).map((branch) => other.fetchBundle('team/app', branch, context())))
		const [head] = await Promise.all([
			host.pushBundle('team/app', 'fix/1', await readFile(bundleFile), context()),
			host.fetchBundle('team/app', 'fix/2', context()),
			host.fetchBundle('team/app', 'fix/3', context()),
		])

		// Assert
		expect(fetches.map((outcome) => outcome.status)).toEqual(fetches.map(() => 'fulfilled'))
		expect(head).toBe((await git(checkout, 'rev-parse', 'fix/1')).trim())
		expect(await remote.head('fix/1')).toBe(head)
		expect(await remote.files('fix/1')).toEqual(['README.md', 'fix-1.txt', 'later.txt'])
	})

	test('refuses a bundle that does not hold the branch', async () => {
		// Arrange
		const remote = await localRemote()
		const host = gitRemote({ directory: await temporaryDirectory(), remoteUrl: () => remote.url })
		const fetched = await host.fetchBundle('team/app', 'fix/1', context())

		// Act
		const pushing = host.pushBundle('team/app', 'fix/1', fetched.bundle, context())

		// Assert
		await expect(pushing).rejects.toThrow('The bundle holds no fix/1.')
	})

	test('settles promptly when the call is stopped while the remote never answers', async () => {
		// Arrange
		const hanging = await hangingServer()
		const host = gitRemote({ directory: await temporaryDirectory(), remoteUrl: () => `${hanging}/team/app.git` })
		const stop = new AbortController()

		// Act
		const fetching = host.fetchBundle('team/app', 'fix/1', context({ abortSignal: stop.signal }))
		setTimeout(() => {
			stop.abort(new Error('The run was stopped.'))
		}, duration.of('200ms').to('ms'))

		// Assert
		await expect(settlesWithin(fetching, promptly)).rejects.toThrow('The run was stopped.')
	})

	test("says in a run's log which run's call it waits for on a shared clone", async () => {
		// Arrange
		const reached = vi.fn()
		const hanging = await hangingServer(reached)
		const host = gitRemote({ directory: await temporaryDirectory(), remoteUrl: () => `${hanging}/team/app.git` })
		const stop = new AbortController()
		onTestFinished(() => {
			stop.abort(new Error('The test ended.'))
		})
		const lines: string[] = []
		const holding = host.fetchBundle('team/app', 'fix/1', context({ abortSignal: stop.signal, runId: 'run-a' }))
		await vi.waitFor(
			() => {
				expect(reached).toHaveBeenCalled()
			},
			{ timeout: reachesRemoteWithin.to('ms') },
		)

		// Act
		const waiting = host.fetchBundle(
			'team/app',
			'fix/2',
			context({
				abortSignal: stop.signal,
				runId: 'run-b',
				log: (line) => {
					lines.push(line)
				},
			}),
		)

		// Assert
		await vi.waitFor(
			() => {
				expect(lines).toEqual(['Waiting for a call of run-a on the clone of team/app to end.'])
			},
			{ timeout: reachesRemoteWithin.to('ms') },
		)
		stop.abort(new Error('Seen enough.'))
		await expect(holding).rejects.toThrow('Seen enough.')
		await expect(waiting).rejects.toThrow('Seen enough.')
	})

	test('keeps the token out of the arguments and sends it as a header', async () => {
		// Arrange
		const seen: string[] = []
		const server = await hangingServer((authorization) => {
			seen.push(authorization)
		})
		const host = gitRemote({ directory: await temporaryDirectory(), remoteUrl: () => `${server}/team/app.git` })
		const stop = new AbortController()

		// Act
		const fetching = host.fetchBundle('team/app', 'fix/1', context({ abortSignal: stop.signal })).catch(() => undefined)
		await expect.poll(() => seen.length, { timeout: reachesRemoteWithin.to('ms') }).toBeGreaterThan(0)
		stop.abort(new Error('Seen enough.'))
		await fetching

		// Assert
		expect(seen[0]).toBe(`Basic ${Buffer.from(`x-access-token:${testToken}`).toString('base64')}`)
	})

	test("fails at once when GitHub refuses the token, saying what to check, even with an editor's GIT_ASKPASS set", async ({
		abortSignal,
	}) => {
		// Arrange
		vi.stubEnv('GIT_ASKPASS', await neverAnsweringProgram())
		onTestFinished(() => {
			vi.unstubAllEnvs()
		})
		const remote = await refusingRemote()
		const host = gitRemote({ directory: await temporaryDirectory(), remoteUrl: () => `${remote}/team/app.git` })

		// Act
		const fetching = host.fetchBundle('team/app', 'fix/1', context({ abortSignal }))

		// Assert
		await expect(settlesWithin(fetching, reachesRemoteWithin)).rejects.toThrow(
			"GitHub refused access to team/app with the token. Check that the token can read it, that team/app is the repository's path on GitHub, and that the address of GitHub is right. `git ",
		)
	})

	test('fails a push GitHub refuses, saying the token has to be able to push', async ({ abortSignal }) => {
		// Arrange
		const remote = await pushRefusingRemote()
		const host = gitRemote({ directory: await temporaryDirectory(), remoteUrl: () => `${remote}/team/app.git` })
		const bundle = await bundleOf('fix/1')

		// Act
		const pushing = host.pushBundle('team/app', 'fix/1', bundle, context({ abortSignal }))

		// Assert
		await expect(settlesWithin(pushing, reachesRemoteWithin)).rejects.toThrow(
			"GitHub refused access to team/app with the token. Check that the token can push to it, that team/app is the repository's path on GitHub, and that the address of GitHub is right. `git ",
		)
	})

	test("keeps git's own error for a failure that is no refusal", async ({ abortSignal }) => {
		// Arrange
		const remote = await failingRemote()
		const host = gitRemote({ directory: await temporaryDirectory(), remoteUrl: () => `${remote}/team/app.git` })

		// Act
		const fetching = host.fetchBundle('team/app', 'fix/1', context({ abortSignal }))

		// Assert
		await expect(settlesWithin(fetching, reachesRemoteWithin)).rejects.toThrow(
			/^`git fetch .*` failed \(exit 128\): .*The requested URL returned error: 500$/,
		)
	})
})

/** A bundle with `branch` at a commit of its own, made in a repository of its own. */
async function bundleOf(branch: string): Promise<Buffer> {
	const root = await temporaryDirectory()
	await git(root, 'init', '--quiet', '--initial-branch', branch)
	await writeFile(path.join(root, 'README.md'), '# Example\n')
	await git(root, 'add', 'README.md')
	await git(root, 'commit', '--quiet', '--message', 'Start')
	const file = path.join(root, 'push.bundle')
	await git(root, 'bundle', 'create', '--quiet', file, branch)
	return readFile(file)
}

/** What a smart HTTP server sends for a fetch from a repository without refs. */
const emptyUploadPackAdvertisement = [
	packetLine('# service=git-upload-pack\n'),
	'0000',
	packetLine(`${'0'.repeat(40)} capabilities^{}\0ofs-delta\n`),
	'0000',
].join('')

/**
 * An HTTP server for a repository with no branches, which lets the token fetch but answers a
 * push with 403, as GitHub does for a token that can only read.
 */
function pushRefusingRemote(): Promise<string> {
	return listening((request, response) => {
		if (request.url?.includes('service=git-upload-pack') === true) {
			response.writeHead(200, { 'Content-Type': 'application/x-git-upload-pack-advertisement' })
			response.end(emptyUploadPackAdvertisement)
			return
		}
		response.writeHead(403).end()
	})
}

/** An HTTP server that answers every request with 500. */
function failingRemote(): Promise<string> {
	return listening((_request, response) => {
		response.writeHead(500).end()
	})
}

/** `text` as one line of git's packet format: its length, in four hex digits counting themselves, then the text. */
function packetLine(text: string): string {
	return `${(Buffer.byteLength(text) + 4).toString(16).padStart(4, '0')}${text}`
}

/** The base URL of an HTTP server that answers every request with `answer`. Closed when the test finishes. */
async function listening(answer: (request: IncomingMessage, response: ServerResponse) => void): Promise<string> {
	const server: Server = createServer(answer)
	await new Promise<void>((resolve) => {
		server.listen(0, '127.0.0.1', resolve)
	})
	onTestFinished(
		() =>
			new Promise<void>((resolve) => {
				server.close(() => {
					resolve()
				})
				server.closeAllConnections()
			}),
	)
	const address = server.address()
	if (address === null || typeof address === 'string') throw new Error('No port.')
	return `http://127.0.0.1:${String(address.port)}`
}

/** An HTTP server that takes every request and never answers it, reporting the `Authorization` header it saw. */
async function hangingServer(onRequest: (authorization: string) => void = () => undefined): Promise<string> {
	const server: Server = createServer((request) => {
		onRequest(request.headers.authorization ?? '')
	})
	await new Promise<void>((resolve) => {
		server.listen(0, '127.0.0.1', resolve)
	})
	onTestFinished(
		() =>
			new Promise<void>((resolve) => {
				server.close(() => {
					resolve()
				})
				server.closeAllConnections()
			}),
	)
	const address = server.address()
	if (address === null || typeof address === 'string') throw new Error('No port.')
	return `http://127.0.0.1:${String(address.port)}`
}
