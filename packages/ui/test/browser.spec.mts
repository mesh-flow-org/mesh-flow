import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { duration } from '@mesh-flow/duration'
import { chromium, type Browser, type Page } from 'playwright-core'
import { describe, expect, onTestFinished, test as baseTest } from 'vitest'
import { serveUiFrom } from '../src/_module/server.mts'
import { temporaryDirectory } from '@mesh-flow/test-support'
import { builtConnector, installConnectors, type FixtureConnector } from './support/fixture-connector.mts'
import { takeScreenshot } from './support/screenshot.mts'
import { serveSignInPage } from './support/sign-in-page.mts'
import {
	inputTokensPerRequest,
	standInEngine,
	standInModel,
	standInRunId,
	standInSchedule,
	type StandInEngine,
	type StandInOptions,
} from './support/stand-in-engine.mts'
import { stepTimeout } from './support/step-timeout.mts'

/** The page as `pnpm build` makes it: this test runs against the real one. */
const builtPage = fileURLToPath(new URL('../dist/app', import.meta.url))

/**
 * How long starting the browser may take: less than the 30 s `hookTimeout` in vitest.config.mts,
 * so a slow start fails as a launch error, not a hook timeout, and leaves no browser behind that
 * nobody closes.
 */
const launchTimeout = duration.of('25s')

/** How long a late answer takes at most to reach the page, once it's let go. */
const lateAnswerArrival = duration.of('300ms')

/** Launches a browser: the one at `CHROMIUM_PATH`, or else the installed Chrome, as CI runners have. */
function openBrowser(): Promise<Browser> {
	const executablePath = process.env.CHROMIUM_PATH
	return chromium.launch({
		timeout: launchTimeout.to('ms'),
		...(executablePath === undefined ? { channel: 'chrome' } : { executablePath }),
	})
}

/**
 * The tests' `test`, with the one browser they share: each test opens a context of its own in it.
 * It starts once for the file, and closes after the file's last test.
 */
const test = baseTest.extend('browser', { scope: 'file' }, async ({}, { onCleanup }) => {
	const browser = await openBrowser()
	onCleanup(() => browser.close())
	return browser
})

/** The built page, served against a stand-in engine, in a new browser page. Opening `url` signs the page in. */
async function openUi(
	browser: Browser,
	options: StandInOptions & { readonly installed?: readonly FixtureConnector[] } = {},
): Promise<{ page: Page; url: string; engine: StandInEngine }> {
	if (!existsSync(builtPage)) throw new Error('Build the page first: pnpm --filter @mesh-flow/ui build')
	const home = await temporaryDirectory()
	const engine = await standInEngine(home, options)
	const connectorsFrom = await installConnectors(home, options.installed ?? [])
	const stopping = new AbortController()
	const served = await serveUiFrom(builtPage, { home, keychain: false, port: 0, connectorsFrom, abortSignal: stopping.signal })
	onTestFinished(async () => {
		stopping.abort()
		await served.closed
	})
	const context = await browser.newContext()
	onTestFinished(() => context.close())
	const page = await context.newPage()
	// Fail on the step that hangs, not on the test's own timeout.
	page.setDefaultTimeout(stepTimeout.to('ms'))
	return { page, url: served.url, engine }
}

/** A connector's `./ui` as built: rooted and zod by name, which the page's import map points at its own copies. */
const diceUi = `
import { component } from '@rooted/components'
import { z } from 'zod'

const display = z.object({ sides: z.number() })
const DieCard = component({
	name: 'die-card',
	onMount({ append, element, create, options }) {
		append(
			element('p', {
				classes: 'dice-die-card',
				textContent: 'A die with ' + options.display.sides + ' sides',
			}),
			create(DieFooter),
		)
	},
})
const DieFooter = component({
	name: 'die-footer',
	onMount({ append, element }) {
		append(
			element('small', {
				textContent: 'Fair.',
			}),
		)
	},
})
const Broken = component({
	name: 'broken-card',
	onMount({ append, element }) {
		append(
			element('p', {
				textContent: 'Half a card',
			}),
		)
		throw new Error('This card is broken.')
	},
})
const Slow = component({
	name: 'slow-card',
	async onMount({ append, element, signal }) {
		const answer = await fetch('/api/slow', { signal })
		append(
			element('p', {
				classes: 'dice-die-card',
				textContent: await answer.text(),
			}),
		)
	},
})
const styles = '.dice-die-card { font-weight: 700; }'
export const ui = {
	rollDie: { display, styles, view: DieCard },
	loseDie: { display, styles, view: Broken },
	weighDie: { display, styles, view: Slow },
}
`

/** An installed connector with {@link diceUi}, for any rooted the page may have. */
const dice = { name: '@mesh-flow/dice', ui: diceUi, peerDependencies: { '@rooted/components': '>=1.0.0-beta.1', zod: '^4.0.0' } }

const eventAt = '2026-11-23T08:00:00.000Z'

/** A host tool's call from code that hasn't ended: a clone that is still going. */
const cloneCall = { id: '1-1', type: 'tool-call', at: eventAt, tool: 'gitlabClone', from: 'code', input: { repository: 'team/app' } }

/** Where a box on the page ends, on the right. */
function rightOf(box: { readonly x: number; readonly width: number } | null): number {
	if (box === null) throw new Error("It isn't on the page")
	return box.x + box.width
}

/** The events of a call from code of `tool`, which gave `display`, in `attempt` of the run. */
function callEvents(position: number, tool: string, display: unknown, { title = `Called ${tool}`, attempt = '1' } = {}) {
	const id = `${attempt}-${String(position)}`
	return [
		{ id, type: 'tool-call', at: eventAt, tool, from: 'code', input: { tool } },
		{ id: `${id}0`, type: 'tool-call-succeeded', at: eventAt, parentId: id, title, result: `result of ${tool}`, display },
	]
}

/** The accessible name of what has focus on `page` now: its `aria-label`, else its text. */
function focusedName(page: Page): Promise<string | null> {
	return page.evaluate<string | null>("document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? null")
}

/** The page's top left corner, which a light box in the middle never covers. */
const besideTheBox = { x: 5, y: 5 }

/** The code an AWS device sign-in hands out, and where to enter it. */
const awsPrompt = { url: 'https://device.sso.example.com/', code: 'ABCD-EFGH', expiresAt: '2026-11-23T08:10:00.000Z' }

/** A connector that signs in, and has to. */
const awsConnector = { name: 'aws', package: '@mesh-flow/aws', signsIn: true, session: { status: 'sign-in-needed' } } as const

/** Counts the windows `page` opens from now on. */
function countWindowsOpened(page: Page): { readonly windowsOpened: number } {
	const counted = { windowsOpened: 0 }
	page.on('popup', () => {
		counted.windowsOpened++
	})
	return counted
}

/** The Sign in button of the aws connector's row on the connectors page. */
function signInButton(page: Page) {
	return page.getByRole('row', { name: /aws/ }).getByRole('button', { name: 'Sign in', exact: true })
}

/** As `follow-bottom.mts` has it: how close to the bottom counts as at the bottom. */
const bottomSlackPx = 48

/** Whether the page is scrolled to its bottom, as the run view follows it: run in the page. */
const atBottom = `window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - ${String(bottomSlackPx)}`

/**
 * Whether the page is scrolled down to its bottom, as opposed to fitting the window while it's
 * still being drawn, where a scroll to the top scrolls nothing: run in the page.
 */
const scrolledToBottom = `window.scrollY > 0 && ${atBottom}`

/** Scrolls the page to its top: run in the page. */
const scrollToTop = 'window.scrollTo(0, 0)'

/** Scrolls the page to its bottom, as someone would by hand: run in the page. */
const scrollToBottom = 'window.scrollTo(0, document.documentElement.scrollHeight)'

describe.skipIf(process.platform === 'win32')('the page', () => {
	// Starts the browser before the tests, not in the first one: on a busy CI runner starting it
	// took a good part of that test's time, and a file fixture starts in the first test that uses it.
	test.beforeAll(({ browser }) => {
		void browser
	})

	test('starts a run through the wizard, and answers its question as it comes in', async ({ browser }) => {
		// Arrange
		const { page, url } = await openUi(browser)
		// Short, so the run's steps don't fit.
		await page.setViewportSize({ width: 1000, height: 300 })

		// Act
		await page.goto(url)
		await page.getByText('The app still needs 2 settings before a run can start.').waitFor()
		await takeScreenshot(page, 'home-missing-settings')
		const newRunWhileMissing = await page.getByRole('button', { name: 'New run' }).isDisabled()
		// The start page still sets what's missing on the way.
		await page.goto(new URL('/start/', url).href)
		await page.getByRole('link', { name: 'fix-issue: starts fix-issue' }).click()
		await page.getByLabel('API key of anthropic').waitFor()
		await takeScreenshot(page, 'start-missing-settings')
		await page.getByLabel('API key of anthropic').fill('sk-test')
		await page.getByRole('button', { name: 'Set key' }).click()
		await page.getByLabel('API key of anthropic').waitFor({ state: 'detached' })
		await page.getByLabel('Value').fill('ghp_test')
		await page.getByRole('button', { name: 'Set' }).click()
		await page.getByLabel('number').fill('63')
		const pinnedRepository = await page.locator('form p', { hasText: 'repository:' }).textContent()
		const repositoryFields = await page.getByLabel('repository').count()
		await page.getByRole('button', { name: 'Start' }).click()
		await page.getByText('Which die is wrong?').first().waitFor()
		await takeScreenshot(page, 'run-question')
		const startedBar = await page.getByText('Collected issue octo/dice#63').isVisible()
		const shownMarkup = await page.locator('main').textContent()
		const madeElements = await page.locator('main script, main img').count()
		const ranScript = await page.evaluate(() => 'injected' in globalThis)
		// The input is read on its own, after the run shows.
		const shownInput = await page.locator('h2:text-is("Input") + pre').textContent()
		const liveUsage = await page.getByRole('row', { name: standInModel }).textContent()
		const liveHeading = await page.getByRole('heading', { name: 'Usage so far' }).count()
		// The steps don't fit, so the page has followed them down, to the question below them.
		await expect.poll(() => page.evaluate(atBottom)).toBe(true)
		const questionBox = await page.getByLabel('answer').boundingBox()
		const viewport = page.viewportSize()
		const questionInView =
			questionBox !== null && viewport !== null && questionBox.y >= 0 && questionBox.y + questionBox.height <= viewport.height
		await page.getByLabel('answer').fill('the red one')
		await page.getByRole('button', { name: 'Answer' }).click()

		// Assert
		expect(newRunWhileMissing).toBe(true)
		expect(pinnedRepository).toBe('repository: octo/dice')
		expect(repositoryFields).toBe(0)
		expect(startedBar).toBe(true)
		expect(shownMarkup).toContain('<script>window.injected = true</script>')
		expect(shownMarkup).toContain('<img src=x onerror="window.injected = true">')
		expect(madeElements).toBe(0)
		expect(ranScript).toBe(false)
		expect(questionInView).toBe(true)
		await expect.poll(() => page.locator('dd').first().textContent()).toBe('succeeded')
		await expect.poll(() => page.getByRole('status').filter({ hasText: 'Live' }).count()).toBe(1)
		await expect.poll(() => page.getByRole('heading', { name: 'Usage', exact: true }).count()).toBe(1)
		expect(JSON.parse(shownInput ?? 'null')).toEqual({ issue: { repository: 'octo/dice', number: 63 } })
		expect(liveHeading).toBe(1)
		expect(liveUsage).toContain(String(inputTokensPerRequest))
		expect(await page.getByRole('row', { name: standInModel }).textContent()).toContain(String(2 * inputTokensPerRequest))
	})

	test('takes the bar to the credentials with what is missing marked, then shows the triggers', async ({ browser }) => {
		// Arrange
		const { page, url } = await openUi(browser)
		const dialog = page.getByRole('dialog')
		const markedRows = page.locator('main tr', { hasText: 'Needed before a run can start' })

		// Act
		await page.goto(url)
		await page.getByRole('link', { name: 'Set them up' }).click()
		await page.getByText('The app still needs 2 of these before a run can start').waitFor()
		const landedOn = new URL(page.url()).pathname
		const menuCount = await page
			.getByRole('navigation', { name: 'Settings' })
			.getByRole('link', { name: /Credentials/ })
			.textContent()
		const marked = await markedRows.locator('code').allTextContents()
		await takeScreenshot(page, 'settings-credentials-missing')
		await page.getByRole('button', { name: 'Set provider/anthropic' }).click()
		await dialog.getByLabel('Value of provider/anthropic').fill('sk-test')
		await dialog.getByRole('button', { name: 'Set', exact: true }).click()
		await page.getByRole('button', { name: 'Set github/token' }).click()
		await dialog.getByLabel('Value of github/token').fill('ghp_test')
		await dialog.getByRole('button', { name: 'Set', exact: true }).click()
		await expect.poll(() => markedRows.count()).toBe(0)
		await page.getByRole('navigation', { name: 'Settings' }).getByRole('link', { name: 'Credentials', exact: true }).waitFor()
		await page.getByRole('link', { name: 'Runs' }).click()
		const newRun = page.getByRole('button', { name: 'New run' })
		await newRun.waitFor()
		const barCount = await page.getByText('The app still needs').count()
		const newRunEnabled = await newRun.isEnabled()
		await newRun.click()
		await page.getByRole('link', { name: 'fix-issue: starts fix-issue' }).waitFor()
		const newRunGoesTo = new URL(page.url()).pathname
		await page.getByRole('link', { name: 'Triggers' }).click()
		await page.getByText(standInSchedule).waitFor()
		await takeScreenshot(page, 'triggers')
		const startLinks = await page.getByRole('link', { name: 'Start' }).count()
		const webhookDetail = await page.getByRole('row', { name: /issue-opened/ }).textContent()

		// Assert
		expect(landedOn).toBe('/settings/credentials/')
		expect(menuCount).toBe('Credentials2 missing')
		expect(marked).toEqual(['github/token', 'provider/anthropic'])
		expect(barCount).toBe(0)
		expect(newRunEnabled).toBe(true)
		expect(newRunGoesTo).toBe('/start/')
		expect(startLinks).toBe(2)
		expect(webhookDetail).toContain('No secret: set webhook/issue-opened under credentials')
	})

	test('marks what the app needs on the page that sets it, and counts it in the settings menu', async ({ browser }) => {
		// Arrange
		const connectorMessage = 'No connector offers the tools jira.issue: add one with mesh-flow connector add.'
		const configMessage = 'No provider in the config offers model gpt-9.'
		const setupMessage = 'Move the old Cloud setup to the shared Cloud site.'
		const { page, url } = await openUi(browser, {
			missing: [
				{ message: connectorMessage, fix: { kind: 'connector-for-tools', tools: ['jira.issue'] } },
				{ message: configMessage, fix: { kind: 'other' } },
				{ message: setupMessage, fix: { kind: 'other', connector: 'atlassian' } },
			],
		})
		const settingsMenu = page.getByRole('navigation', { name: 'Settings' })

		// Act
		await page.goto(url)
		await page.goto(new URL('/settings/connectors/', url).href)
		await page.getByText(connectorMessage).waitFor()
		const connectorsShowSetup = await page.getByText(setupMessage).count()
		const menu = await settingsMenu.getByRole('link').allTextContents()
		await takeScreenshot(page, 'settings-connectors-missing')
		await settingsMenu.getByRole('link', { name: /Providers/ }).click()
		await page.getByText(configMessage).waitFor()
		const providersShowConnector = await page.getByText(connectorMessage).count()

		// Assert
		expect(menu).toEqual(['Credentials2 missing', 'Connectors2 missing', 'Providers1 missing'])
		expect(connectorsShowSetup).toBe(1)
		expect(providersShowConnector).toBe(0)
	})

	test("shows a call through its connector's view, and the generic bar when the view can't", async ({ browser }) => {
		// Arrange
		const { page, url, engine } = await openUi(browser, {
			installed: [dice],
			runs: [
				{
					status: 'succeeded',
					events: [
						...callEvents(1, 'rollDie', { sides: 6 }),
						...callEvents(2, 'rollDie', { sides: 20 }),
						...callEvents(3, 'rollDie', { sides: 'many' }),
						...callEvents(4, 'loseDie', { sides: 6 }),
					],
				},
			],
		})
		const problems: string[] = []
		page.on('console', (message) => {
			if (message.type() === 'error') problems.push(message.text())
		})

		// Act
		await page.goto(url)
		await page.goto(new URL(`/runs/${standInRunId(1)}/`, url).href)
		await page.getByText('A die with 6 sides').waitFor()
		await takeScreenshot(page, 'run-connector-view')
		// Draws every step again, which doesn't try the broken view again.
		engine.setStatus(standInRunId(1), 'stopped')
		await page.getByText('stopped', { exact: true }).waitFor()
		const cards = await page.locator('.dice-die-card').allTextContents()
		const weight = await page.evaluate<string>("getComputedStyle(document.querySelector('.dice-die-card')).fontWeight")
		const captions = await page.getByText('Called rollDie').count()
		const styleElements = await page.locator('head style').count()
		const footers = await page.getByText('Fair.').count()
		const generic = await page.locator('details > summary').allTextContents()
		const brokenResult = await page.getByText('result of loseDie').isVisible()
		const halfCards = await page.getByText('Half a card').count()

		// Assert
		expect(cards).toEqual(['A die with 6 sides', 'A die with 20 sides'])
		expect(weight).toBe('700')
		// Above each of the two views, and on the bar of the call that has none.
		expect(captions).toBe(3)
		expect(styleElements).toBe(1)
		expect(footers).toBe(2)
		// The event that doesn't fit the view, and the view that throws.
		expect(generic).toEqual([expect.stringContaining('Called rollDie'), expect.stringContaining('Called loseDie')])
		expect(brokenResult).toBe(true)
		expect(halfCards).toBe(0)
		// Only the broken view's own error: the import map and the styles pass the page's policy.
		expect(problems).toEqual([expect.stringContaining('The view broken-card failed')])
	})

	test('shows a Jira issue as a card that opens it in a new tab', async ({ browser }) => {
		// Arrange
		const title = 'Read PROJ-123 from Jira'
		// Without a place to break, so the card has to break it itself.
		const longLabel = 'dice'.repeat(100)
		const issue = {
			key: 'PROJ-123',
			url: 'https://example.atlassian.net/browse/PROJ-123',
			type: 'Bug',
			status: 'In Progress',
			statusCategory: 'in-progress',
			priority: 'High',
			summary: 'The dice roll a 7',
			assignee: 'Ada Vermeer',
			labels: ['dice', 'web'],
		}
		const { page, url } = await openUi(browser, {
			installed: [await builtConnector('atlassian')],
			runs: [
				{
					status: 'succeeded',
					// The address is written in the sandbox, so it can be anything.
					events: [
						...callEvents(1, 'jiraIssue', issue, { title }),
						...callEvents(2, 'jiraIssue', { ...issue, url: 'javascript:alert(1)', labels: [longLabel] }, { title }),
					],
				},
			],
		})

		// Act
		await page.goto(url)
		await page.goto(new URL(`/runs/${standInRunId(1)}/`, url).href)
		const card = page.getByRole('link', { name: /PROJ-123/ })
		await card.waitFor()
		await takeScreenshot(page, 'run-jira-card')
		const text = await card.textContent()
		const [href, target, relationship] = await Promise.all(['href', 'target', 'rel'].map((name) => card.getAttribute(name)))
		const cards = await page.locator('.atlassian-issue-card').count()
		const titles = await page.getByText(title).count()
		const links = await page.locator('a.atlassian-issue-card').count()
		const cardBox = await page.locator('div.atlassian-issue-card').boundingBox()
		const labelBox = await page.getByText(longLabel).boundingBox()

		// Assert
		for (const shown of ['PROJ-123', 'Bug', 'In Progress', 'The dice roll a 7', 'High', 'Ada Vermeer', 'dice', 'web'])
			expect(text).toContain(shown)
		expect([href, target, relationship]).toEqual([issue.url, '_blank', 'noopener noreferrer'])
		expect(cards).toBe(2)
		expect(titles).toBe(2)
		expect(links).toBe(1)
		expect(rightOf(labelBox)).toBeLessThan(rightOf(cardBox))
	})

	test('keeps a view that was still loading when the run changed', async ({ browser }) => {
		// Arrange
		const { page, url, engine } = await openUi(browser, {
			installed: [dice],
			runs: [{ status: 'running', events: callEvents(1, 'weighDie', { sides: 6 }) }],
		})
		const asked = page.waitForRequest('**/api/slow')
		// The first answer never comes, so the view is still waiting when the run changes.
		await page.route('**/api/slow', (route) => route.fulfill({ body: 'It weighs 5 grams' }))
		await page.route('**/api/slow', () => undefined, { times: 1 })

		// Act
		await page.goto(url)
		await page.goto(new URL(`/runs/${standInRunId(1)}/`, url).href)
		await asked
		engine.setStatus(standInRunId(1), 'stopped')
		await page.getByText('It weighs 5 grams').waitFor()
		engine.setStatus(standInRunId(1), 'failed')
		await page.getByText('failed', { exact: true }).waitFor()
		await page.getByText('It weighs 5 grams').waitFor()
		const generic = await page.locator('details > summary').count()

		// Assert
		expect(generic).toBe(0)
	})

	test('shows a step or call with nothing to open as plain, and a restart in the attempt it started', async ({ browser }) => {
		// Arrange
		const { page, url } = await openUi(browser, {
			runs: [
				{
					status: 'succeeded',
					events: [
						{ id: '1-1', type: 'workflow', at: eventAt, workflow: 'dice' },
						{ id: 'restart-1', type: 'run-restarted', at: eventAt },
						{ id: '2-1', type: 'workflow', at: eventAt, workflow: 'dice' },
						...callEvents(2, 'rollDie', undefined, { attempt: '2' }),
						{ id: '2-3', type: 'loop', at: eventAt, model: 'claude-sonnet-5-5' },
						{ id: '2-4', type: 'exit-call', at: eventAt, parentId: '2-3', exit: 'succeed' },
					],
				},
			],
		})

		// Act
		await page.goto(url)
		await page.goto(new URL(`/runs/${standInRunId(1)}/`, url).href)
		await page.getByText('run-restarted').waitFor()
		await takeScreenshot(page, 'run-restarted-note')
		const headings = await page.getByText(/^Attempt \d/).allTextContents()
		const disclosures = await page.locator('details > summary').allTextContents()
		const plainExitChips = await page.locator('span', { hasText: 'succeed · interrupted' }).count()

		// Assert
		expect(headings).toEqual(['Attempt 1', 'Attempt 2, the current one'])
		expect(disclosures).toEqual([expect.stringContaining('Called rollDie'), expect.stringContaining('Agent on claude-sonnet-5-5')])
		expect(plainExitChips).toBe(1)
	})

	test("loads the connectors' views again for the next run when they didn't load for the first", async ({ browser }) => {
		// Arrange
		const { page, url } = await openUi(browser, {
			installed: [dice],
			runs: [{ status: 'succeeded', events: callEvents(1, 'rollDie', { sides: 6 }) }],
		})
		await page.route('**/api/connector-ui', (route) => route.abort(), { times: 1 })
		const run = page.locator(`a[href*="${standInRunId(1)}"]`).first()

		// Act
		await page.goto(url)
		await run.click()
		await page.getByText('Called rollDie').waitFor()
		const cardsAtFirst = await page.locator('.dice-die-card').count()
		await page.goBack()
		await run.click()
		await page.getByText('A die with 6 sides').waitFor()

		// Assert
		expect(cardsAtFirst).toBe(0)
	})

	test('turns New run on once what was missing is set from elsewhere and the tab is back in view', async ({ browser }) => {
		// Arrange
		const { page, url, engine } = await openUi(browser)
		const newRun = page.getByRole('button', { name: 'New run' })

		// Act
		await page.goto(url)
		await newRun.waitFor()
		const disabledBefore = await newRun.isDisabled()
		await engine.setCredential('provider/anthropic', 'sk-test')
		await engine.setCredential('github/token', 'ghp_test')
		await page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
		await page.getByRole('button', { name: 'New run', disabled: false }).waitFor()
		const barsAfter = await page.getByText('The app still needs').count()

		// Assert
		expect(disabledBefore).toBe(true)
		expect(barsAfter).toBe(0)
	})

	test("lists the config's providers without a way to change them, and links each key to its credential", async ({ browser }) => {
		// Arrange
		const { page, url } = await openUi(browser)

		// Act
		await page.goto(url)
		await page.goto(new URL('/settings/providers/', url).href)
		const proxyRow = await page.getByRole('row', { name: /proxy/ }).textContent()
		await takeScreenshot(page, 'settings-providers')
		const formFields = await page.locator('main input').count()
		const disclosures = await page.locator('main summary').count()
		await page
			.getByRole('row', { name: /anthropic/ })
			.getByRole('link', { name: 'Set key' })
			.click()
		const keyField = page.getByLabel('Value of provider/anthropic')
		await keyField.waitFor()
		const focused = await page.locator('input:focus').getAttribute('aria-label')
		await takeScreenshot(page, 'settings-credential-lightbox')
		await keyField.fill('sk-test')
		await page.getByRole('dialog').getByRole('button', { name: 'Set', exact: true }).click()
		await page.getByRole('dialog').waitFor({ state: 'detached' })
		await page.getByRole('button', { name: 'Remove provider/anthropic' }).waitFor()
		const keyState = await page
			.getByRole('row', { name: /provider\/anthropic/ })
			.getByRole('cell')
			.nth(1)
			.textContent()
		await page.getByRole('link', { name: 'Providers' }).click()
		const replaceKey = page.getByRole('row', { name: /anthropic/ }).getByRole('link', { name: 'Replace key' })
		await replaceKey.waitFor()

		// Assert
		expect(proxyRow).toContain('https://llm-proxy.example.com/api/v1')
		expect(proxyRow).toContain('not set')
		expect(proxyRow).toContain('Listed once it has a key.')
		expect(formFields).toBe(0)
		expect(disclosures).toBe(0)
		expect(focused).toBe('Value of provider/anthropic')
		expect(keyState).toBe('set')
	})

	test("shows each connector's session with the button for it, and follows the session as it changes", async ({ browser }) => {
		// Arrange
		const { page, url, engine } = await openUi(browser, {
			connectors: [
				{ name: 'cloud', package: '@team/cloud', signsIn: true, session: { status: 'signed-in' } },
				{ name: 'tracker', package: 'tracker', signsIn: false },
			],
		})
		const cloudRow = page.getByRole('row', { name: /cloud/ })

		// Act
		await page.goto(url)
		await page.goto(new URL('/settings/connectors/', url).href)
		await cloudRow.getByRole('button', { name: 'Sign in again' }).waitFor()
		await takeScreenshot(page, 'settings-connectors')
		const signedIn = await cloudRow.textContent()
		const trackerButtons = await page
			.getByRole('row', { name: /tracker/ })
			.getByRole('button')
			.count()
		engine.setSession('cloud', { status: 'sign-in-needed' })
		await cloudRow.getByRole('button', { name: 'Sign in', exact: true }).waitFor()
		const signedOut = await cloudRow.textContent()

		// Assert
		expect(signedIn).toContain('Signed in')
		expect(trackerButtons).toBe(0)
		expect(signedOut).toContain('Sign-in needed')
	})

	test('shows a row per site of a connector with sites, and signs in to the site whose button was clicked', async ({ browser }) => {
		// Arrange
		const companySite = 'https://forge.example.com'
		const otherSite = 'https://forge.example.org'
		const tokenSite = 'https://tokens.example.org'
		const { page, url, engine } = await openUi(browser, {
			connectors: [
				{
					name: 'forge',
					package: '@team/forge',
					signsIn: true,
					sites: [
						{ url: companySite, signsIn: true, session: { status: 'signed-in' } },
						{ url: otherSite, signsIn: true, session: { status: 'sign-in-needed' } },
						{ url: tokenSite, signsIn: false },
					],
				},
			],
		})
		const otherRow = page.getByRole('row', { name: new RegExp(otherSite.replaceAll('.', '\\.')) })

		// Act
		await page.goto(url)
		await page.goto(new URL('/settings/connectors/', url).href)
		await otherRow.getByRole('button', { name: 'Sign in', exact: true }).waitFor()
		const companyRow = await page.getByRole('row', { name: new RegExp(companySite.replaceAll('.', '\\.')) }).textContent()
		const tokenButtons = await page
			.getByRole('row', { name: new RegExp(tokenSite.replaceAll('.', '\\.')) })
			.getByRole('button')
			.count()
		await otherRow.getByRole('button', { name: 'Sign in', exact: true }).click()
		engine.setSignIns([{ connector: 'forge', site: otherSite, prompt: awsPrompt }])
		const heading = page.getByRole('heading', { name: `Sign in to forge at ${otherSite}` })
		await heading.waitFor()
		engine.setSignIns([])
		await page.getByText(`Signed in to forge at ${otherSite}.`).waitFor()

		// Assert
		expect(companyRow).toContain('Signed in')
		expect(tokenButtons).toBe(0)
		expect(await heading.count()).toBe(0)
	})

	test.for([
		{ shown: 'the overview', at: '/' },
		{ shown: "a run's page", at: `/runs/${standInRunId(1)}/` },
	])('says so on $shown while a deploy builds the sandbox image, and stops once it is built', async ({ at }, { browser }) => {
		// Arrange
		const { page, url, engine } = await openUi(browser, { runs: [{ status: 'running' }] })
		const banner = page.getByRole('status').filter({ hasText: 'Building the sandbox image' })
		// The address signs the page in; after that, any page opens.
		await page.goto(url)

		// Act
		await page.goto(new URL(at, url).href)
		await page.getByRole('navigation').waitFor()
		const shownBefore = await banner.isVisible()
		engine.setBuilding(true)
		await banner.waitFor()
		await takeScreenshot(page, 'building-sandbox-image')
		engine.setBuilding(false)
		await banner.waitFor({ state: 'hidden' })

		// Assert
		expect(shownBefore).toBe(false)
		expect(await banner.isVisible()).toBe(false)
	})

	test('keeps the newest answer on whether the image builds, also when an older one comes later', async ({ browser }) => {
		// Arrange
		const { page, url, engine } = await openUi(browser)
		const banner = page.getByRole('status').filter({ hasText: 'Building the sandbox image' })
		await page.goto(url)
		await page.getByRole('navigation').waitFor()
		const { promise: firstHeld, resolve: releaseFirst } = Promise.withResolvers<undefined>()
		let reads = 0
		await page.route('**/engine/app/building', async (route) => {
			reads += 1
			if (reads > 1) return route.continue()
			await firstHeld
			return route.fulfill({ json: { since: '2026-12-28T12:00:00.000Z' } })
		})

		// Act
		engine.setBuilding(true)
		await expect.poll(() => reads).toBe(1)
		const newer = page.waitForResponse('**/engine/app/building')
		engine.setBuilding(false)
		await newer
		releaseFirst(undefined)
		await page.waitForTimeout(lateAnswerArrival.to('ms'))

		// Assert
		expect(await banner.isVisible()).toBe(false)
	})

	test('adds, replaces and removes a credential, each value in a light box that closes once it is sent', async ({ browser }) => {
		// Arrange
		const { page, url } = await openUi(browser)
		const dialog = page.getByRole('dialog')

		// Act
		await page.goto(url)
		await page.goto(new URL('/settings/credentials/', url).href)
		const fieldsOnPage = await page.locator('main input').count()
		await page.getByRole('button', { name: 'Add a credential' }).click()
		await dialog.getByLabel('Name').fill('jira/token')
		await dialog.getByLabel('Value', { exact: true }).fill('jira_first')
		await dialog.getByRole('button', { name: 'Set', exact: true }).click()
		await dialog.waitFor({ state: 'detached' })
		await page.getByRole('button', { name: 'Replace jira/token' }).click()
		await dialog.getByLabel('Value of jira/token').fill('jira_second')
		await takeScreenshot(page, 'settings-credentials')
		await dialog.getByRole('button', { name: 'Replace', exact: true }).click()
		await dialog.waitFor({ state: 'detached' })
		await page.getByRole('button', { name: 'Remove jira/token' }).click()
		await page.getByRole('button', { name: 'Remove jira/token' }).waitFor({ state: 'detached' })
		const shown = await page.locator('main table').textContent()

		// Assert
		expect(fieldsOnPage).toBe(0)
		expect(shown).not.toContain('jira/token')
		expect(shown).not.toContain('jira_')
	})

	test('closes a light box with Escape or a click beside it, and sends nothing', async ({ browser }) => {
		// Arrange
		const { page, url } = await openUi(browser)
		const dialog = page.getByRole('dialog')
		const setKey = page.getByRole('button', { name: 'Set provider/anthropic' })

		// Act
		await page.goto(url)
		await page.goto(new URL('/settings/credentials/', url).href)
		await setKey.click()
		await dialog.getByLabel('Value of provider/anthropic').fill('sk-unsent')
		await page.keyboard.press('Escape')
		await dialog.waitFor({ state: 'detached' })
		await setKey.click()
		await dialog.waitFor()
		await page.mouse.click(besideTheBox.x, besideTheBox.y)
		await dialog.waitFor({ state: 'detached' })
		await setKey.click()
		await dialog.getByRole('button', { name: 'Close' }).click()
		await dialog.waitFor({ state: 'detached' })
		const keyState = await page
			.getByRole('row', { name: /provider\/anthropic/ })
			.getByRole('cell')
			.nth(1)
			.textContent()

		// Assert
		expect(keyState).toBe('not set')
	})

	test('continues a restartable run and archives a stopped one from the runs list', async ({ browser }) => {
		// Arrange
		const { page, url } = await openUi(browser, { runs: [{ status: 'restartable' }, { status: 'stopped' }] })
		const restartable = standInRunId(1)
		const stopped = standInRunId(2)
		const restartableRow = page.getByRole('row', { name: restartable })
		const stoppedRow = page.getByRole('row', { name: stopped })
		const continueButton = page.getByRole('button', { name: `Continue ${restartable}` })
		const archiveButton = page.getByRole('button', { name: `Archive ${stopped}` })
		const unarchiveButton = page.getByRole('button', { name: `Unarchive ${stopped}` })

		// Act
		await page.goto(url)
		await page.goto(new URL('/runs/', url).href)
		// The rows draw their buttons once the runs are read: read them after that.
		await continueButton.waitFor()
		await archiveButton.waitFor()
		const restartableButtons = await restartableRow.getByRole('button').allTextContents()
		const stoppedButtons = await stoppedRow.getByRole('button').allTextContents()
		await takeScreenshot(page, 'runs')
		await continueButton.click()
		await expect.poll(() => restartableRow.textContent()).toContain('starting')
		await archiveButton.click()
		await stoppedRow.waitFor({ state: 'detached' })
		await page.getByLabel('Show archived runs').check()
		await unarchiveButton.waitFor()
		const archivedRows = await page.locator('main tbody tr').allTextContents()
		await unarchiveButton.click()
		await page.getByText('No archived runs.').waitFor()

		// Assert
		expect(restartableButtons).toEqual(['Continue'])
		expect(stoppedButtons).toEqual(['Continue', 'Archive'])
		expect(archivedRows).toHaveLength(1)
		expect(archivedRows[0]).toContain(stopped)
	})

	test('asks before continuing a run on another build, and continues it only on yes', async ({ browser }) => {
		// Arrange
		const { page, url } = await openUi(browser, { runs: [{ status: 'stopped', version: 'v0' }] })
		const run = standInRunId(1)
		const row = page.getByRole('row', { name: run })
		const continueButton = page.getByRole('button', { name: `Continue ${run}` })
		const dialog = page.getByRole('dialog')

		// Act
		await page.goto(url)
		await page.goto(new URL('/runs/', url).href)
		await continueButton.click()
		const question = await dialog.textContent()
		await takeScreenshot(page, 'runs-continue-question')
		await dialog.getByRole('button', { name: 'Cancel' }).click()
		await dialog.waitFor({ state: 'detached' })
		const focusedAfterCancel = await focusedName(page)
		await continueButton.click()
		await dialog.waitFor()
		await page.keyboard.press('Escape')
		await dialog.waitFor({ state: 'detached' })
		const afterNo = await row.textContent()
		await continueButton.click()
		await dialog.getByRole('button', { name: 'Continue' }).click()

		// Assert
		expect(focusedAfterCancel).toBe(`Continue ${run}`)
		expect(question).toContain('build v0')
		expect(question).toContain('build v1 is deployed')
		expect(afterNo).toContain('stopped')
		await expect.poll(() => row.textContent()).toContain('starting')
	})

	test('keeps asking while the runs list redraws under the question', async ({ browser }) => {
		// Arrange
		const { page, url, engine } = await openUi(browser, { runs: [{ status: 'stopped', version: 'v0' }, { status: 'stopped' }] })
		const asked = standInRunId(1)
		const other = standInRunId(2)
		const dialog = page.getByRole('dialog')

		// Act
		await page.goto(url)
		await page.goto(new URL('/runs/', url).href)
		await page.getByRole('button', { name: `Continue ${asked}` }).click()
		await dialog.waitFor()
		engine.setStatus(other, 'failed')
		await expect.poll(() => page.getByRole('row', { name: other }).textContent()).toContain('failed')
		const isStillAsking = await dialog.isVisible()
		await dialog.getByRole('button', { name: 'Continue' }).click()

		// Assert
		expect(isStillAsking).toBe(true)
		await expect.poll(() => page.getByRole('row', { name: asked }).textContent()).toContain('starting')
	})

	test("takes the question away when the run's page is left, and asks again on it", async ({ browser }) => {
		// Arrange
		const { page, url } = await openUi(browser, { runs: [{ status: 'stopped', version: 'v0' }] })
		const run = standInRunId(1)
		const continueButton = page.getByRole('button', { name: 'Continue' })
		const dialog = page.getByRole('dialog')

		// Act
		await page.goto(url)
		await page.goto(new URL(`/runs/${run}/`, url).href)
		await continueButton.click()
		await dialog.waitFor()
		await page.goBack()
		await dialog.waitFor({ state: 'detached' })
		await page.goForward()
		await continueButton.click()
		await dialog.getByRole('button', { name: 'Continue' }).click()

		// Assert
		await expect.poll(() => page.getByRole('alert').first().textContent()).toBe('')
		await expect.poll(() => page.getByText('starting').count()).toBeGreaterThan(0)
	})

	test('shows a tail button once someone scrolls up, which follows the newest steps again', async ({ browser }) => {
		// Arrange
		const { page, url } = await openUi(browser, { runs: [{ status: 'stopped' }] })
		const run = standInRunId(1)
		// Short, so the run page doesn't fit.
		await page.setViewportSize({ width: 1000, height: 200 })
		const tail = page.getByRole('button', { name: 'Tail' })

		// Act
		await page.goto(url)
		await page.goto(new URL(`/runs/${run}/`, url).href)
		await expect.poll(() => page.evaluate(scrolledToBottom)).toBe(true)
		const shownWhileFollowing = await tail.isVisible()
		await page.evaluate(scrollToTop)
		await tail.waitFor()
		await takeScreenshot(page, 'run-tail')
		await page.evaluate(scrollToBottom)
		await tail.waitFor({ state: 'hidden' })
		await page.evaluate(scrollToTop)
		await tail.waitFor()
		await tail.click()

		// Assert
		expect(shownWhileFollowing).toBe(false)
		await expect.poll(() => page.evaluate(atBottom)).toBe(true)
		await expect.poll(() => tail.isVisible()).toBe(false)
	})

	test("opens a run's log from its page, with every line so far, also more than one answer holds", async ({ browser }) => {
		// Arrange
		const { page, url, engine } = await openUi(browser, { runs: [{ status: 'running' }] })
		const run = standInRunId(1)
		for (const text of ['Making a sandbox on gvisor.', 'Made sandbox one.', 'Uploading the app and starting the runtime.'])
			engine.writeLog(run, 'engine', text)
		const log = page.getByRole('region', { name: 'Engine and host tools' }).locator('pre')

		// Act
		await page.goto(url)
		await page.goto(new URL(`/runs/${run}/`, url).href)
		await page.getByRole('link', { name: 'Show the log' }).click()

		// Assert
		await expect
			.poll(() => log.textContent())
			.toMatch(/Making a sandbox on gvisor\.\n.*Made sandbox one\.\n.*Uploading the app and starting the runtime\.\n$/s)
		expect(new URL(page.url()).pathname).toBe(`/runs/${run}/log/`)
	})

	test('shows the lines a host tool writes as they come', async ({ browser }) => {
		// Arrange
		const { page, url, engine } = await openUi(browser, { runs: [{ status: 'running', output: 'Checking out team/app.' }] })
		const run = standInRunId(1)
		engine.writeLog(run, 'engine', 'The runtime started.')
		const log = page.getByRole('region', { name: 'Engine and host tools' }).locator('pre')
		await page.goto(url)
		await page.goto(new URL(`/runs/${run}/log/`, url).href)
		await expect.poll(() => log.textContent()).toContain('engine  The runtime started.')

		// Act
		engine.writeLog(run, 'gitlabClone', '$ git fetch --progress --prune origin')

		// Assert
		await expect.poll(() => log.textContent()).toContain('gitlabClone  $ git fetch --progress --prune origin')
		await takeScreenshot(page, 'run-log')
	})

	test('shows the newest line a running call wrote to the log under its input', async ({ browser }) => {
		// Arrange
		const { page, url, engine } = await openUi(browser, { runs: [{ status: 'running', events: [cloneCall] }] })
		const run = standInRunId(1)
		engine.writeLog(run, 'gitlabClone', '$ git fetch --progress --prune origin', cloneCall.id)
		const bar = page.locator('details', { hasText: 'gitlabClone' })
		await page.goto(url)
		await page.goto(new URL(`/runs/${run}/`, url).href)
		await expect.poll(() => bar.textContent()).toContain('$ git fetch --progress --prune origin')

		// Act
		engine.writeLog(run, 'engine', 'Paused the sandbox.')
		engine.writeLog(run, 'gitlabClone', 'Receiving objects: 53%', cloneCall.id)

		// Assert
		await expect.poll(() => bar.textContent()).toContain('Receiving objects: 53%')
		expect(await bar.textContent()).not.toContain('Paused the sandbox.')
		await takeScreenshot(page, 'call-progress')
	})

	test("drops a call's status once the run stopped", async ({ browser }) => {
		// Arrange
		const { page, url, engine } = await openUi(browser, { runs: [{ status: 'running', events: [cloneCall] }] })
		const run = standInRunId(1)
		engine.writeLog(run, 'gitlabClone', 'Receiving objects: 53%', cloneCall.id)
		const bar = page.locator('details', { hasText: 'gitlabClone' })
		await page.goto(url)
		await page.goto(new URL(`/runs/${run}/`, url).href)
		await expect.poll(() => bar.textContent()).toContain('Receiving objects: 53%')

		// Act
		engine.setStatus(run, 'stopped')

		// Assert
		await expect.poll(() => bar.textContent()).not.toContain('Receiving objects')
	})

	test('keeps a running step open when later steps come, until someone closes it', async ({ browser }) => {
		// Arrange
		const { page, url } = await openUi(browser, {
			runs: [
				{ status: 'running', events: [cloneCall, ...callEvents(2, 'rollDie', { sides: 6 }), ...callEvents(3, 'weighDie', { sides: 6 })] },
			],
		})
		const run = standInRunId(1)
		const bar = page.locator('details', { hasText: 'gitlabClone' })
		const finished = page.locator('details', { hasText: 'Called rollDie' })
		await page.goto(url)
		await page.goto(new URL(`/runs/${run}/`, url).href)
		await expect.poll(() => bar.getAttribute('open')).toBe('')
		const shownBeforeClosing = await finished.getAttribute('open')

		// Act
		await bar.locator('summary').click()

		// Assert
		expect(shownBeforeClosing).toBeNull()
		await expect.poll(() => bar.getAttribute('open')).toBeNull()
	})

	test('closes a step that was open while it ran once the run stopped, as no one opened it', async ({ browser }) => {
		// Arrange
		const { page, url, engine } = await openUi(browser, {
			runs: [{ status: 'running', events: [cloneCall, ...callEvents(2, 'rollDie', { sides: 6 })] }],
		})
		const run = standInRunId(1)
		const bar = page.locator('details', { hasText: 'gitlabClone' })
		await page.goto(url)
		await page.goto(new URL(`/runs/${run}/`, url).href)
		await expect.poll(() => bar.getAttribute('open')).toBe('')

		// Act
		engine.setStatus(run, 'stopped')

		// Assert
		await expect.poll(() => bar.getAttribute('open')).toBeNull()
	})

	test("shows the sandbox's output while the run runs, and says so once it doesn't", async ({ browser }) => {
		// Arrange
		const { page, url, engine } = await openUi(browser, { runs: [{ status: 'running', output: 'Checking out team/app.' }] })
		const run = standInRunId(1)
		const output = page.getByRole('region', { name: 'Sandbox output' }).locator('pre')
		await page.goto(url)
		await page.goto(new URL(`/runs/${run}/log/`, url).href)
		await expect.poll(() => output.textContent()).toBe('Checking out team/app.')

		// Act
		engine.setStatus(run, 'stopped')

		// Assert
		await expect.poll(() => page.getByText("The run's sandbox isn't running").isVisible()).toBe(true)
		expect(await output.isVisible()).toBe(false)
	})

	test("keeps showing the log while the run's sandbox never answers for its output", async ({ browser }) => {
		// Arrange
		const { page, url, engine } = await openUi(browser, { runs: [{ status: 'running', outputAnswers: false }] })
		const run = standInRunId(1)
		const log = page.getByRole('region', { name: 'Engine and host tools' }).locator('pre')
		await page.goto(url)
		await page.goto(new URL(`/runs/${run}/log/`, url).href)

		// Act
		engine.writeLog(run, 'gitlabClone', 'Receiving objects:  45% (450/1000)')

		// Assert
		await expect.poll(() => log.textContent()).toContain('Receiving objects:  45% (450/1000)')
	})

	test("removes a provider's key back to not set", async ({ browser }) => {
		// Arrange
		const { page, url } = await openUi(browser)
		const dialog = page.getByRole('dialog')
		const removeKey = page.getByRole('button', { name: 'Remove provider/anthropic' })

		// Act
		await page.goto(url)
		await page.goto(new URL('/settings/credentials/', url).href)
		await page.getByRole('button', { name: 'Set provider/anthropic' }).click()
		await dialog.getByLabel('Value of provider/anthropic').fill('sk-test')
		await dialog.getByRole('button', { name: 'Set', exact: true }).click()
		await dialog.waitFor({ state: 'detached' })
		await removeKey.click()
		await removeKey.waitFor({ state: 'detached' })
		const keyState = await page
			.getByRole('row', { name: /provider\/anthropic/ })
			.getByRole('cell')
			.nth(1)
			.textContent()

		// Assert
		expect(keyState).toBe('not set')
	})

	test('shows where to sign in once a sign-in hands out a code, on any page, and closes once it is over', async ({ browser }) => {
		// Arrange
		const { page, url, engine } = await openUi(browser)
		const dialog = page.getByRole('dialog', { name: 'Sign in to aws' })

		// Act
		await page.goto(url)
		await page.getByRole('button', { name: 'New run' }).waitFor()
		engine.setSignIns([{ connector: 'aws', prompt: awsPrompt }])
		await dialog.waitFor()
		const shown = await dialog.textContent()
		const link = await dialog.getByRole('link').getAttribute('href')
		await takeScreenshot(page, 'sign-in-lightbox')
		engine.setSignIns([])
		await dialog.waitFor({ state: 'detached' })
		engine.setSignIns([{ connector: 'aws', prompt: awsPrompt }])
		await dialog.waitFor()
		await dialog.getByRole('button', { name: 'Close' }).click()
		await dialog.waitFor({ state: 'detached' })
		// The closed code is listed first, so the box that opens shows it stays closed.
		engine.setSignIns([
			{ connector: 'aws', prompt: awsPrompt },
			{ connector: 'tracker', prompt: { ...awsPrompt, code: 'WXYZ-1234' } },
		])
		await page.getByRole('dialog', { name: 'Sign in to tracker' }).waitFor()
		const reopened = await dialog.count()

		// Assert
		expect(shown).toContain(awsPrompt.code)
		expect(link).toBe(awsPrompt.url)
		expect(reopened).toBe(0)
	})

	test('shows the new code once a sign-in hands out another one', async ({ browser }) => {
		// Arrange
		const { page, url, engine } = await openUi(browser)
		const dialog = page.getByRole('dialog', { name: 'Sign in to aws' })
		const newCode = 'IJKL-MNOP'

		// Act
		await page.goto(url)
		await page.getByRole('button', { name: 'New run' }).waitFor()
		engine.setSignIns([{ connector: 'aws', prompt: awsPrompt }])
		await dialog.getByText(awsPrompt.code).waitFor()
		engine.setSignIns([{ connector: 'aws', prompt: { ...awsPrompt, code: newCode } }])
		await dialog.getByText(newCode).waitFor()
		const shown = await dialog.textContent()

		// Assert
		expect(shown).not.toContain(awsPrompt.code)
	})

	test('opens the sign-in page in a window, shows that same window again on a second click, and closes it once the sign-in is over', async ({
		browser,
	}) => {
		// Arrange
		const { page, url, engine } = await openUi(browser)
		const dialog = page.getByRole('dialog', { name: 'Sign in to aws' })
		const openPage = dialog.getByRole('button', { name: 'Open the sign-in page' })
		const prompt = { ...awsPrompt, url: await serveSignInPage() }
		const counted = countWindowsOpened(page)

		// Act
		await page.goto(url)
		await page.getByRole('button', { name: 'New run' }).waitFor()
		engine.setSignIns([{ connector: 'aws', prompt }])
		const [signInWindow] = await Promise.all([page.waitForEvent('popup'), openPage.click()])
		await signInWindow.waitForURL(prompt.url)
		await openPage.click()
		const closed = signInWindow.waitForEvent('close')
		engine.setSignIns([])
		await closed
		await dialog.waitFor({ state: 'detached' })

		// Assert
		expect(counted.windowsOpened).toBe(1)
		expect(signInWindow.isClosed()).toBe(true)
	})

	test("shows the new code's sign-in page in the same window once the sign-in hands out another code", async ({ browser }) => {
		// Arrange
		const { page, url, engine } = await openUi(browser)
		const dialog = page.getByRole('dialog', { name: 'Sign in to aws' })
		const signInPageUrl = await serveSignInPage()
		const firstPrompt = { ...awsPrompt, url: `${signInPageUrl}?code=first` }
		const nextPrompt = { ...awsPrompt, code: 'WXYZ-1234', url: `${signInPageUrl}?code=next` }
		const counted = countWindowsOpened(page)

		// Act
		await page.goto(url)
		await page.getByRole('button', { name: 'New run' }).waitFor()
		engine.setSignIns([{ connector: 'aws', prompt: firstPrompt }])
		const [signInWindow] = await Promise.all([
			page.waitForEvent('popup'),
			dialog.getByRole('button', { name: 'Open the sign-in page' }).click(),
		])
		await signInWindow.waitForURL(firstPrompt.url)
		engine.setSignIns([{ connector: 'aws', prompt: nextPrompt }])
		await dialog.getByText(nextPrompt.code).waitFor()
		await signInWindow.waitForURL(nextPrompt.url)

		// Assert
		expect(signInWindow.isClosed()).toBe(false)
		expect(counted.windowsOpened).toBe(1)
	})

	test('says so when the browser blocks the sign-in window', async ({ browser }) => {
		// Arrange
		const { page, url, engine } = await openUi(browser)
		const dialog = page.getByRole('dialog', { name: 'Sign in to aws' })
		await page.addInitScript('window.open = () => null')

		// Act
		await page.goto(url)
		await page.getByRole('button', { name: 'New run' }).waitFor()
		engine.setSignIns([{ connector: 'aws', prompt: awsPrompt }])
		await dialog.getByRole('button', { name: 'Open the sign-in page' }).click()
		const alert = await dialog.getByRole('alert').textContent()

		// Assert
		expect(alert).toBe('The browser blocked the sign-in window: open the link instead.')
	})

	test('opens the sign-in window on Sign in, and shows the sign-in page in it once the code is there', async ({ browser }) => {
		// Arrange
		const { page, url, engine } = await openUi(browser, {
			connectors: [awsConnector],
		})
		const prompt = { ...awsPrompt, url: await serveSignInPage() }

		// Act
		// Opening the UI's own address first signs the page in.
		await page.goto(url)
		await page.goto(new URL('/settings/connectors/', url).href)
		const [signInWindow] = await Promise.all([page.waitForEvent('popup'), signInButton(page).click()])
		const openedAt = signInWindow.url()
		engine.setSignIns([{ connector: 'aws', prompt }])
		await signInWindow.waitForURL(prompt.url)
		const closed = signInWindow.waitForEvent('close')
		engine.setSignIns([])
		await closed
		await page.getByText('Signed in to aws.').waitFor()

		// Assert
		expect(openedAt).toBe('about:blank')
		expect(signInWindow.isClosed()).toBe(true)
	})

	test('offers the button again once the window Sign in opened was closed before the code came', async ({ browser }) => {
		// Arrange
		const { page, url, engine } = await openUi(browser, {
			connectors: [awsConnector],
		})
		const openPage = page.getByRole('dialog', { name: 'Sign in to aws' }).getByRole('button', { name: 'Open the sign-in page' })
		const counted = countWindowsOpened(page)

		// Act
		await page.goto(url)
		await page.goto(new URL('/settings/connectors/', url).href)
		const [signInWindow] = await Promise.all([page.waitForEvent('popup'), signInButton(page).click()])
		await signInWindow.close()
		engine.setSignIns([{ connector: 'aws', prompt: awsPrompt }])
		await openPage.waitFor()

		// Assert
		expect(await openPage.isVisible()).toBe(true)
		expect(counted.windowsOpened).toBe(1)
	})

	test('shows the box again on a second Sign in, after it was closed by hand, and its page in the new window', async ({ browser }) => {
		// Arrange
		const { page, url, engine } = await openUi(browser, {
			connectors: [awsConnector],
		})
		const dialog = page.getByRole('dialog', { name: 'Sign in to aws' })
		const prompt = { ...awsPrompt, url: await serveSignInPage() }

		// Act
		await page.goto(url)
		await page.goto(new URL('/settings/connectors/', url).href)
		const [firstWindow] = await Promise.all([page.waitForEvent('popup'), signInButton(page).click()])
		engine.setSignIns([{ connector: 'aws', prompt }])
		await firstWindow.waitForURL(prompt.url)
		await dialog.getByRole('button', { name: 'Close' }).click()
		await dialog.waitFor({ state: 'detached' })
		await firstWindow.close()
		const [secondWindow] = await Promise.all([page.waitForEvent('popup'), signInButton(page).click()])
		await secondWindow.waitForURL(prompt.url)
		const shown = await dialog.textContent()

		// Assert
		expect(shown).toContain(prompt.code)
	})

	test('shows the box again on a second Sign in while its window is still open, and leaves the page there as it is', async ({
		browser,
	}) => {
		// Arrange
		const { page, url, engine } = await openUi(browser, {
			connectors: [awsConnector],
		})
		const dialog = page.getByRole('dialog', { name: 'Sign in to aws' })
		const prompt = { ...awsPrompt, url: await serveSignInPage() }
		const counted = countWindowsOpened(page)

		// Act
		await page.goto(url)
		await page.goto(new URL('/settings/connectors/', url).href)
		const [signInWindow] = await Promise.all([page.waitForEvent('popup'), signInButton(page).click()])
		engine.setSignIns([{ connector: 'aws', prompt }])
		await signInWindow.waitForURL(prompt.url)
		// Progress on the sign-in page, which a reload would lose.
		await signInWindow.evaluate("document.body.dataset.progress = 'typed'")
		await dialog.getByRole('button', { name: 'Close' }).click()
		await dialog.waitFor({ state: 'detached' })
		await signInButton(page).click()
		const shown = await dialog.textContent()
		const progress = await signInWindow.evaluate('document.body.dataset.progress')

		// Assert
		expect(shown).toContain(prompt.code)
		expect(progress).toBe('typed')
		expect(counted.windowsOpened).toBe(1)
	})

	test('closes the window Sign in opened once the code comes with no sign-in page to show', async ({ browser }) => {
		// Arrange
		const { page, url, engine } = await openUi(browser, {
			connectors: [awsConnector],
		})
		const prompt = { ...awsPrompt, url: 'the app on your phone' }

		// Act
		await page.goto(url)
		await page.goto(new URL('/settings/connectors/', url).href)
		const [signInWindow] = await Promise.all([page.waitForEvent('popup'), signInButton(page).click()])
		const closed = signInWindow.waitForEvent('close')
		engine.setSignIns([{ connector: 'aws', prompt }])
		await closed

		// Assert
		expect(signInWindow.isClosed()).toBe(true)
	})

	test('closes the window Sign in opened once the page goes away before the code came', async ({ browser }) => {
		// Arrange
		const { page, url } = await openUi(browser, {
			connectors: [awsConnector],
		})

		// Act
		await page.goto(url)
		await page.goto(new URL('/settings/connectors/', url).href)
		const [signInWindow] = await Promise.all([page.waitForEvent('popup'), signInButton(page).click()])
		const closed = signInWindow.waitForEvent('close')
		await page.goto(new URL('/settings/credentials/', url).href)
		await closed

		// Assert
		expect(signInWindow.isClosed()).toBe(true)
	})

	test('gives focus back once a light box closes, and stays open after a drag that lets go beside it', async ({ browser }) => {
		// Arrange
		const { page, url } = await openUi(browser)
		const dialog = page.getByRole('dialog')
		const value = dialog.getByLabel('Value of provider/anthropic')

		// Act
		await page.goto(url)
		await page.goto(new URL('/settings/credentials/', url).href)
		await page.getByRole('button', { name: 'Set provider/anthropic' }).click()
		await value.fill('sk-test')
		await value.hover()
		await page.mouse.down()
		await page.mouse.move(besideTheBox.x, besideTheBox.y)
		await page.mouse.up()
		const openAfterDrag = await dialog.count()
		await page.keyboard.press('Escape')
		await dialog.waitFor({ state: 'detached' })
		const focusedAfterEscape = await focusedName(page)
		await page.getByRole('button', { name: 'Set provider/anthropic' }).click()
		await value.fill('sk-test')
		await dialog.getByRole('button', { name: 'Set', exact: true }).click()
		await dialog.waitFor({ state: 'detached' })
		await page.getByRole('button', { name: 'Replace provider/anthropic' }).waitFor()
		const focusedAfterSet = await focusedName(page)

		// Assert
		expect(openAfterDrag).toBe(1)
		expect(focusedAfterEscape).toBe('Set provider/anthropic')
		expect(focusedAfterSet).toBe('Replace provider/anthropic')
	})
})
