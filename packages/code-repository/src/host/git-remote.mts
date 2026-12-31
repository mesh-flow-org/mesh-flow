import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import { oneAtATime, type HostToolContext } from '@mesh-flow/gateway'
import { commandFailed, gitClient, loginRefused, remoteRefused, type GitClient, type GitCommand } from '@mesh-flow/git'
import { withScratchFile } from '../scratch-file.mts'

/** Where the host clones live and how it reaches the code host over git. */
export interface GitRemoteOptions {
	/** The connector's own directory: one bare clone per repository goes in it. */
	readonly directory: string
	/** The URL to clone a repository from, by the name the code host gives it. */
	readonly remoteUrl: (repository: string, context: HostToolContext) => string | Promise<string>
	/**
	 * Where under `directory` a repository's clone goes, as path segments: one per part of its name,
	 * which the connector has checked, so none of them can leave `directory`.
	 */
	readonly cloneSegments: (repository: string) => readonly string[]
	/** Git's environment for a call, which carries the credential, such as `basicAuthHeaderEnvironment`. */
	readonly credentialEnvironment: (context: HostToolContext) => Promise<Readonly<Record<string, string>>>
	/** The code host's name in an error, such as `GitLab`. Default: `the code host`. */
	readonly codeHostName?: string
	/**
	 * The error for a login the code host refused, when the connector has a better one than that the
	 * token is wrong, such as that the user has to sign in again. Default: none, so the refusal says
	 * what to check.
	 */
	readonly loginRefusedError?: (context: HostToolContext) => Promise<Error | undefined>
}

/** A repository's clone on the host, kept between calls, that pushes and fetches with the credential. */
export interface GitRemote {
	/**
	 * Fetches every branch of the repository into its clone, then writes a bundle with the default
	 * branch and `branch`, when one is given and it exists. Resolves to the bundle and what it holds.
	 */
	readonly fetchBundle: (
		repository: string,
		branch: string | undefined,
		context: HostToolContext,
	) => Promise<{ bundle: Buffer; defaultBranch: string; branchExists: boolean }>
	/**
	 * Takes `branch` from a bundle the sandbox made into the clone and pushes it. Resolves to the
	 * branch's commit, which is the bundle's head; anything else fails the call.
	 */
	readonly pushBundle: (repository: string, branch: string, bundle: Buffer, context: HostToolContext) => Promise<string>
}

/** The name of the remote in every clone. */
const origin = 'origin'

/** The refspec that keeps the clone's branches equal to the remote's: a mirror, without a checkout. */
const mirrorRefspec = '+refs/heads/*:refs/heads/*'

/** How long a call waits for the clone before the run's log says it waits for another call. */
const logWaitingAfter = duration.of('1s')

/** What an error calls the code host when the connector doesn't name it. */
const unnamedCodeHost = 'the code host'

/** Clones on the host for every repository, under `options.directory`. */
export function gitRemote(options: GitRemoteOptions): GitRemote {
	const codeHostName = options.codeHostName ?? unnamedCodeHost

	/**
	 * Runs a fetch or push against the remote. A refusal says what to check before what git said:
	 * git's own "could not read Username" or "Repository not found" doesn't say that the token, the
	 * path or the address is wrong. Git's error stays in the message, since the code host may say
	 * more, such as that the branch is protected.
	 */
	async function runAgainstRemote(
		command: GitCommand,
		repository: string,
		operation: 'fetch' | 'push',
		context: HostToolContext,
	): Promise<void> {
		const result = await command.run()
		if (result.ok) return
		const failure = commandFailed(command.commandArguments, result)
		if (!remoteRefused(result)) throw failure
		const loginError = loginRefused(result) ? await options.loginRefusedError?.(context) : undefined
		if (loginError !== undefined) throw loginError
		const access = operation === 'fetch' ? 'read' : 'push to'
		throw new Error(
			`${capitalized(codeHostName)} refused access to ${repository} with the token. Check that the token can ${access} it, ` +
				`that ${repository} is the repository's path on ${codeHostName}, and that the address of ${codeHostName} is right. ` +
				failure.message,
			{ cause: failure },
		)
	}

	/** Makes the clone's branches equal to the remote's. */
	function mirror(git: GitClient, repository: string, context: HostToolContext): Promise<void> {
		return runAgainstRemote(git.fetch(origin, [mirrorRefspec], { prune: true, progress: true }), repository, 'fetch', context)
	}

	function cloneOf(repository: string): string {
		const segments = [...options.cloneSegments(repository)]
		const last = segments.pop()
		if (last === undefined) throw new Error(`${repository} names no clone.`)
		return path.join(options.directory, ...segments, `${last}.git`)
	}

	/**
	 * One call at a time per clone: runs from different workflows share a repository's clone, and a
	 * mirror fetch in the middle of a push would reset the branch the push is about to send.
	 */
	const onClone = oneAtATime()
	/** The run whose call has each clone now, by clone, so a call that waits for it can say which. */
	const holders = new Map<string, string>()
	async function withClone<Result>(
		repository: string,
		context: HostToolContext,
		use: (git: GitClient) => Promise<Result>,
	): Promise<Result> {
		const clone = cloneOf(repository)
		// A call that waits behind another on the clone says so in the run's log, so a wait doesn't look like a hang.
		const waitingNotice = setTimeout(() => {
			const holder = holders.get(clone)
			const whose = holder === undefined ? 'another call' : `a call of ${holder}`
			context.log(`Waiting for ${whose} on the clone of ${repository} to end.`)
		}, logWaitingAfter.to('ms'))
		try {
			return await onClone(clone, context.abortSignal, async () => {
				clearTimeout(waitingNotice)
				holders.set(clone, context.runId)
				try {
					return await use(await openClone(clone, repository, context))
				} finally {
					holders.delete(clone)
				}
			})
		} finally {
			clearTimeout(waitingNotice)
		}
	}

	/** Makes the clone when missing, and sets the remote to where it clones from. */
	async function openClone(clone: string, repository: string, context: HostToolContext): Promise<GitClient> {
		await mkdir(clone, { recursive: true, mode: 0o700 })
		// The credential travels as `GIT_CONFIG_*` environment, so it never shows in a process list.
		const git = gitClient({
			workingDirectory: clone,
			environment: await options.credentialEnvironment(context),
			abortSignal: context.abortSignal,
			output: context.log,
		})
		await git.init({ bare: true, quiet: true })
		const url = await options.remoteUrl(repository, context)
		const remotes = (await git.remotes()).stdout.split('\n').map((line) => line.trim())
		await (remotes.includes(origin) ? git.remoteSetUrl(origin, url) : git.remoteAdd(origin, url))
		return git
	}

	return Object.freeze<GitRemote>({
		fetchBundle: (repository, branch, context) =>
			withClone(repository, context, async (git) => {
				await mirror(git, repository, context)
				await git.remoteSetHead(origin)
				const defaultBranch = await git.defaultBranch(origin)
				const exists = branch !== undefined && branch !== defaultBranch && (await git.hasLocalBranch(branch))
				const references = exists ? [defaultBranch, branch] : [defaultBranch]
				const bundle = await withScratchFile('clone.bundle', async (file) => {
					await git.bundleCreate(file, references, { quiet: true })
					return readFile(file)
				})
				return { bundle, defaultBranch, branchExists: exists || branch === defaultBranch }
			}),
		pushBundle: (repository, branch, bundle, context) =>
			withClone(repository, context, async (git) => {
				// The bundle holds only what the sandbox's checkout had not pushed yet, so the clone needs the rest first.
				await mirror(git, repository, context)
				const head = await withScratchFile('push.bundle', async (file) => {
					await writeFile(file, bundle)
					const expected = await bundleHead(git, file, branch)
					await git.fetch(file, [`+refs/heads/${branch}:refs/heads/${branch}`], { quiet: true })
					return expected
				})
				await runAgainstRemote(
					git.push(origin, [`refs/heads/${branch}:refs/heads/${branch}`], { quiet: true }),
					repository,
					'push',
					context,
				)
				const pushed = (await git.revParse(`refs/heads/${branch}`)).stdout.trim()
				if (pushed !== head) throw new Error(`Pushing ${branch} of ${repository} left it at ${pushed}, not at the bundle's ${head}.`)
				return pushed
			}),
	})
}

/** The commit a bundle says `branch` is at. */
async function bundleHead(git: GitClient, file: string, branch: string): Promise<string> {
	const heads = await git.bundleListHeads(file, `refs/heads/${branch}`)
	const [sha] = heads.stdout.trim().split(/\s+/)
	if (sha === undefined || sha === '') throw new Error(`The bundle holds no ${branch}.`)
	return sha
}

/** `text` with its first letter in upper case, to start a sentence with. */
function capitalized(text: string): string {
	return text.charAt(0).toUpperCase() + text.slice(1)
}
