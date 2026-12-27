import { fileURLToPath } from 'node:url'
import type { Page } from 'playwright-core'

/**
 * Where the browser tests leave their screenshots: ignored by git, uploaded by CI, so a pull request
 * can show what its change looks like.
 */
export const screenshotDirectory = fileURLToPath(new URL('../../test-results/screenshots/', import.meta.url))

/**
 * Saves the whole page, scrolled or not, as `<name>.png` in {@link screenshotDirectory}. A name is
 * written in kebab case and says what the page shows, as `runs-continue-question`.
 */
export async function takeScreenshot(page: Page, name: string): Promise<void> {
	await page.screenshot({
		path: `${screenshotDirectory}${name}.png`,
		fullPage: true,
		animations: 'disabled',
	})
}
