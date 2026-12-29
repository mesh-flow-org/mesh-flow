import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { duration } from '@mesh-flow/duration'
import { temporaryDirectory, test } from '@mesh-flow/test-support'
import { describe, expect } from 'vitest'
import { buildImageWith, findImageBuilder } from '../src/cli-image-builder.mts'

/** A build pulls its base image, which can take minutes on a cold cache. */
const buildTimeout = duration.of('5m')

/** Whether Docker answers here, as on the Linux CI runners. */
function dockerAnswers(): boolean {
	try {
		execFileSync('docker', ['version', '--format', '{{.Server.Version}}'], { stdio: 'ignore' })
		return true
	} catch {
		return false
	}
}

describe.skipIf(!dockerAnswers())('buildImageWith', () => {
	test(
		'builds the Dockerfile with Docker into an OCI archive',
		async ({ abortSignal }) => {
			// Arrange
			const directory = await temporaryDirectory()
			const context = path.join(directory, 'context')
			await mkdir(context)
			await writeFile(path.join(context, 'greeting.txt'), 'hello\n')
			const dockerfile = path.join(directory, 'Dockerfile')
			await writeFile(dockerfile, 'FROM busybox:1.37\nCOPY greeting.txt /greeting.txt\n')
			const archive = path.join(directory, 'image.tar')
			const lines: string[] = []

			// Act
			const tool = await findImageBuilder(abortSignal)
			await buildImageWith({ tool: tool ?? 'docker', dockerfile, context, archive, log: (line) => lines.push(line), abortSignal })

			// Assert
			expect(tool).toBe('docker')
			const listing = execFileSync('tar', ['-tf', archive], { encoding: 'utf8' }).split('\n')
			expect(listing).toContain('index.json')
			expect(lines.length).toBeGreaterThan(0)
		},
		buildTimeout.to('ms'),
	)

	test(
		'fails with what the build printed last',
		async ({ abortSignal }) => {
			// Arrange
			const directory = await temporaryDirectory()
			const dockerfile = path.join(directory, 'Dockerfile')
			await writeFile(dockerfile, 'FROM busybox:1.37\nRUN echo broken-step && exit 3\n')

			// Act
			const building = buildImageWith({
				tool: 'docker',
				dockerfile,
				context: directory,
				archive: path.join(directory, 'image.tar'),
				log: () => undefined,
				abortSignal,
			})

			// Assert
			await expect(building).rejects.toThrow(/exited with 1:[\s\S]*broken-step/)
		},
		buildTimeout.to('ms'),
	)
})
