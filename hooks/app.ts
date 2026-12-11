import type { EngineInterface } from 'claude-code'

// Where the Claude desktop app puts an artifact installed as an app, under the home folder: the
// bundle is named after the page's <title>.
export const APP_BUNDLE = 'Applications/Claude Apps/Forge desk.app'
// The user's own copy of the desktop app, written by the fd-app skill: `{ slug, url }`.
export const APP_LINK = '.claude/forge-desk/app.json'

/**
 * Opens the desktop app when installed. Otherwise answers what to do instead: install it from the
 * link of the user's copy, or publish a copy first. Undefined when the app opened.
 */
export async function openApp($: EngineInterface): Promise<string | undefined> {
  const home = (await $.env.get('HOME')) ?? ''
  const bundle = `${home}/${APP_BUNDLE}`
  if (await $.fs.exists(bundle)) {
    const { exitCode, stderr } = await $.process.run(['open', bundle])
    return exitCode === 0 ? undefined : `The Forge desk app did not open: ${stderr.trim()}`
  }
  const url = await readAppUrl($, home)
  if (url) return `The Forge desk app is not installed: open ${url} in the Claude desktop app and choose Install as app.`

  return 'No Forge desk app yet: run /forge-desk:fd-app to publish your copy, then install it from the Claude desktop app.'
}

async function readAppUrl($: EngineInterface, home: string): Promise<string | undefined> {
  try {
    const { url } = JSON.parse(String(await $.fs.read(`${home}/${APP_LINK}`))) as { url?: unknown }
    return typeof url === 'string' && url.startsWith('https://claude.ai/') ? url : undefined
  } catch {
    return undefined
  }
}
