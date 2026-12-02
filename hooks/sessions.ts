import type { EngineInterface } from 'claude-code'

import { getPromptItem, getPromptTitle } from './actions'
import type { SessionRow, SessionState } from './model'

// One file per session, under the home folder: sessions never write the same file, and a pane
// reads them all. The mod API names no session but its own, so this is how they meet.
const SESSIONS_DIR = '.claude/forge-desk/sessions'
// A running row not heard from for this long belongs to a session that died mid-turn.
export const STALE_RUNNING_MS = 30 * 60 * 1000
// A waiting row older than this is a session left open and forgotten.
export const MAX_WAITING_MS = 3 * 24 * 60 * 60 * 1000
// A running session rewrites its row at most this often, so a long turn stays fresh.
const HEARTBEAT_MS = 60 * 1000
const TITLE_MAX = 80
const SESSION_LINK = 'claude://claude.ai/epitaxy/'
// Claude Desktop keeps one file per Code session here, under the account and the organization.
// Its format is the app's own and undocumented: it only adds the link and the title to a row,
// and a row it cannot enrich stays as the session wrote it.
const DESKTOP_DIR = 'Library/Application Support/Claude/claude-code-sessions'

// What Desktop's session file says of a session: its `local_` id, its title, whether it was archived.
type DesktopSession = { sessionId?: unknown; cliSessionId?: unknown; title?: unknown; isArchived?: unknown }
// The ends after which a session is gone for good. Any other ('other') may be Claude Desktop
// pausing an idle session to free memory: it still waits for me, and an archive says when it goes.
const FINAL_ENDS = new Set(['clear', 'logout', 'prompt_input_exit', 'resume'])

// The session's own row as last written; a reload of the module reads it back from its file.
let own: SessionRow | undefined
// Desktop's file of each session id seen; null when it has none (a terminal session).
const desktopFiles = new Map<string, string | null>()

async function getDir($: EngineInterface): Promise<string> {
  return `${await $.env.get('HOME')}/${SESSIONS_DIR}`
}

async function getPath($: EngineInterface, id: string): Promise<string> {
  return `${await getDir($)}/${id}.json`
}

/** `text` without the markup the app wraps around parts of a prompt (`<pasted_content id=…>`), first line only. */
export function cleanTitle(text: string): string {
  const plain = text.replace(/<\/?[A-Za-z_][\w-]*(?:\s[^>]*)?>/g, '')

  return plain.split('\n').map(line => line.trim()).find(line => line !== '') ?? ''
}

/** The name a session shows: the desk's when a session link opened it, else its first prompt's first line of text. */
export function getRowTitle(prompt: string): string {
  const title = getPromptTitle(prompt) ?? cleanTitle(prompt)

  return title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1)}…` : title
}

/** The link that brings this session up in Claude Desktop; '' outside it. */
async function getLink($: EngineInterface): Promise<string> {
  // Claude Desktop hands each session process its own id, the one its session links carry.
  const hostId = await $.env.get('CLAUDE_CODE_HOST_SESSION_ID')

  return hostId ? `${SESSION_LINK}${hostId}` : ''
}

async function readOwn($: EngineInterface): Promise<SessionRow | undefined> {
  const id = await $.session.id()
  if (own?.id === id) return own
  try {
    own = JSON.parse(await $.fs.read(await getPath($, id))) as SessionRow
  } catch {
    own = undefined
  }

  return own
}

async function writeOwn($: EngineInterface, row: SessionRow): Promise<void> {
  own = row
  await $.fs.write(await getPath($, row.id), JSON.stringify(row))
}

/**
 * Publishes the session as standing in `state`. The first turn names the row from its `prompt`;
 * before it there is no row, and a call without a prompt writes none.
 */
export async function setSessionState($: EngineInterface, state: SessionState, prompt?: string): Promise<void> {
  const now = await $.clock.now()
  const before = await readOwn($)
  if (before) {
    // A row written by an earlier version has no link yet.
    const link = before.link || (await getLink($))
    return writeOwn($, { ...before, link, state, since: before.state === state ? before.since : now, seenAt: now })
  }
  if (prompt === undefined) return
  const cwd = await $.session.cwd()
  const root = (await $.session.repo())?.root ?? cwd
  const item = getPromptItem(prompt)
  await writeOwn($, {
    id: await $.session.id(), title: getRowTitle(prompt), project: root.split('/').pop() || root, cwd,
    item: item ? `${item.repo}#${item.number}` : '', link: await getLink($), state, since: now, seenAt: now,
  })
}

/**
 * After a tool call: an answered question or permission prompt puts the session back to running,
 * a running one refreshes its row now and then. A finished turn stays finished: a background
 * agent's calls after it do not make the session run again.
 */
export async function touchSession($: EngineInterface): Promise<void> {
  const row = await readOwn($)
  if (!row || row.state === 'done') return
  if (row.state !== 'running' || (await $.clock.now()) - row.seenAt >= HEARTBEAT_MS) await setSessionState($, 'running')
}

/** Brings the session of `row` up in Claude Desktop. */
export async function openSession($: EngineInterface, row: SessionRow): Promise<void> {
  const { exitCode, stderr } = await $.process.run(['open', row.link])
  if (exitCode !== 0) $.ui.log(`forge-desk: session not opened: ${stderr}`)
}

/** Removes the row of the session `id`, which ended. */
export async function removeSession($: EngineInterface, id: string): Promise<void> {
  if (own?.id === id) own = undefined
  await $.process.run(['rm', '-f', await getPath($, id)])
}

/**
 * Settles the row of the session `id` as it ends for `reason`: removed when it is gone for good,
 * kept otherwise, a turn cut short shown as done since nothing runs it any more.
 */
export async function endSession($: EngineInterface, id: string, reason: string): Promise<void> {
  if (FINAL_ENDS.has(reason)) return removeSession($, id)
  if ((await readOwn($))?.state === 'running') await setSessionState($, 'done')
}

/** Whether `row` is a dead or forgotten session's, to drop: running and silent, or waiting too long. */
export function isStale(row: SessionRow, now: number): boolean {
  return row.state === 'running' ? now - row.seenAt > STALE_RUNNING_MS : now - row.seenAt > MAX_WAITING_MS
}

/** The rows to show, `self` left out: those waiting for me first, the longest wait on top; then the running ones, newest first. */
export function orderSessions(rows: SessionRow[], self: string): SessionRow[] {
  const others = rows.filter(row => row.id !== self)
  const waiting = others.filter(row => row.state !== 'running').sort((a, b) => a.since - b.since)
  const running = others.filter(row => row.state === 'running').sort((a, b) => b.since - a.since)

  return [...waiting, ...running]
}

async function getDesktopDir($: EngineInterface): Promise<string | undefined> {
  const account = await $.env.get('CLAUDE_CODE_ACCOUNT_UUID')
  const org = await $.env.get('CLAUDE_CODE_ORGANIZATION_UUID')

  return account && org ? `${await $.env.get('HOME')}/${DESKTOP_DIR}/${account}/${org}` : undefined
}

/** Finds Desktop's file of each session in `ids` not looked up yet, with one grep over its folder. */
async function findDesktopFiles($: EngineInterface, dir: string, ids: string[]): Promise<void> {
  const unknown = ids.filter(id => !desktopFiles.has(id))
  if (unknown.length === 0) return
  for (const id of unknown) desktopFiles.set(id, null)
  const { stdout } = await $.process.run(['grep', '-r', '-l', '-F', '--include=local_*.json', ...unknown.flatMap(id => ['-e', id]), dir])
  // Only the session files themselves: their subfolders hold other records naming the same ids.
  for (const path of stdout.split('\n').filter(line => line.startsWith(`${dir}/local_`) && !line.slice(dir.length + 1).includes('/'))) {
    const found = await readDesktop($, path)
    if (typeof found?.cliSessionId === 'string' && unknown.includes(found.cliSessionId)) desktopFiles.set(found.cliSessionId, path)
  }
}

async function readDesktop($: EngineInterface, path: string): Promise<DesktopSession | undefined> {
  try {
    return JSON.parse(await $.fs.read(path)) as DesktopSession
  } catch {
    return undefined
  }
}

/** Desktop's file of the session its `link` brings up; '' for a row written without one. */
function getLinkedFile(dir: string, row: SessionRow): string {
  // An earlier version wrote rows without the field.
  const link = row.link ?? ''
  const localId = link.startsWith(`${SESSION_LINK}local_`) ? link.slice(SESSION_LINK.length) : ''

  return localId ? `${dir}/${localId}.json` : ''
}

/**
 * `rows` with the link and the title Claude Desktop holds for them, where it holds any. Left out,
 * their files removed: the rows of sessions archived there, and those of a session that went on
 * under another id (a clear), which Desktop's file no longer names.
 */
export async function enrichFromDesktop($: EngineInterface, rows: SessionRow[]): Promise<SessionRow[]> {
  const dir = await getDesktopDir($)
  if (!dir || rows.length === 0) return rows
  // A row written by an earlier version has no link: its file is searched for.
  await findDesktopFiles($, dir, rows.filter(row => !getLinkedFile(dir, row)).map(row => row.id))

  const enriched = await Promise.all(rows.map(async row => {
    const linked = getLinkedFile(dir, row)
    const path = linked || desktopFiles.get(row.id)
    const found = path ? await readDesktop($, path) : undefined
    const isSuperseded = linked !== '' && typeof found?.cliSessionId === 'string' && found.cliSessionId !== row.id
    if (found?.isArchived === true || isSuperseded) {
      await $.process.run(['rm', '-f', await getPath($, row.id)])
      return undefined
    }
    if (found?.cliSessionId !== row.id) return row
    const link = typeof found.sessionId === 'string' && found.sessionId.startsWith('local_') ? `${SESSION_LINK}${found.sessionId}` : row.link
    const title = typeof found.title === 'string' && found.title.trim() !== '' ? found.title : row.title

    return { ...row, link, title }
  }))

  return enriched.filter(row => row !== undefined)
}

/** Reads every session's row, deleting the stale ones; a file caught mid-write is skipped until the next read. */
export async function readSessions($: EngineInterface): Promise<SessionRow[]> {
  const dir = await getDir($)
  if (!(await $.fs.exists(dir))) return []
  const now = await $.clock.now()
  const rows: SessionRow[] = []
  for (const entry of await $.fs.list(dir)) {
    if (entry.kind !== 'file' || !entry.name.endsWith('.json')) continue
    try {
      const row = JSON.parse(await $.fs.read(`${dir}/${entry.name}`)) as SessionRow
      if (isStale(row, now)) await $.process.run(['rm', '-f', `${dir}/${entry.name}`])
      else rows.push(row)
    } catch {
      continue
    }
  }

  return enrichFromDesktop($, orderSessions(rows, await $.session.id()))
}
