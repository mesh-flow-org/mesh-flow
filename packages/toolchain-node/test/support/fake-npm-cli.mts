// A stand-in for the `npm` CLI, which `fakeNpm` runs with `node`: it answers each command as the
// answers in FAKE_NPM_ANSWERS say, and logs every call.
import { appendFileSync, readFileSync } from 'node:fs'
import { z } from 'zod'

const Answer = z.object({
	stdout: z.string().optional(),
	exitCode: z.number().optional(),
	hang: z.boolean().optional(),
	printVariable: z.string().optional(),
})
const Answers = z.record(z.string(), Answer)

const commandArguments = process.argv.slice(2)
const [command = ''] = commandArguments
appendFileSync(z.string().parse(process.env.FAKE_NPM_LOG), `${JSON.stringify(commandArguments)}\n`)
const answers = Answers.parse(JSON.parse(readFileSync(z.string().parse(process.env.FAKE_NPM_ANSWERS), 'utf8')))
const answer = answers[command] ?? { exitCode: 0 }
/**
 * Any interval keeps the process alive until it is killed: in milliseconds, since node runs this
 * script on its own, without the workspace's packages.
 */
const keepAliveInterval = 1000

if (answer.hang === true) setInterval(() => undefined, keepAliveInterval)
else {
	process.stdout.write(answer.stdout ?? '')
	if (answer.printVariable !== undefined) process.stdout.write(process.env[answer.printVariable] ?? '')
	process.exitCode = answer.exitCode ?? 0
}
