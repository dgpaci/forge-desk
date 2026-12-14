import type { EngineInterface } from 'claude-code'

import { getPromptItem, getPromptTitle } from './actions'
import { getRemoteKey } from './checkouts'
import type { ItemSource, SessionRow, SessionState } from './model'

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

// A branch named for its issue: feature/42-…, fix/42-….
const BRANCH_REF = /^[\w.-]+\/(\d+)(?:[-_]|$)/
// A reference that names its repository: an issue or PR URL, or `owner/repo#n`. A bare `#n` is
// never taken: the session's folder is not always the repository the work is on.
const URL_REF = /https?:\/\/[\w.-]+\/([\w.-]+\/[\w.-]+)\/(?:issues|pulls?)\/(\d+)/
const FULL_REF = /(?:^|[\s(\[])([\w.-]+\/[\w.-]+)#(\d+)\b/
// A forge command on one issue or PR (`gh pr view 42`, `fj issue assign 42 me`), its arguments.
const FORGE_COMMAND = /\b(?:gh|fj)\s+(?:issue|pr)\s+(?!create\b|search\b|list\b|status\b)[\w-]+([^|;&\n]*)/
const REPO_FLAG = /(?:--repo|-R|-r)[=\s]+([\w.-]+\/[\w.-]+)/
const NUMBER_ARG = /(?:^|\s)#?(\d+)(?=\s|$)/
// A branch a command creates: `git switch -c`, `git checkout -b`, `git worktree add … -b`.
const BRANCH_COMMAND = /\bgit\b(?:\s+-C\s+(\S+))?\s+(?:switch\s+(?:-c|-C|--create)|checkout\s+-b|worktree\s+add\b[^|;&\n]*?\s-b)\s+(\S+)/
// The folder a command moves to first: `cd <dir> && …`.
const CD_PREFIX = /^\s*cd\s+("[^"]+"|'[^']+'|[^\s;&]+)\s*(?:&&|;)/
const SOURCES = new Set<string>(['desk', 'prompt', 'command', 'answer'])
// Claude Desktop's session tools, in the spelling of their names (`mcp__ccd_session_mgmt__…`).
const SESSION_SERVER = 'ccd_session_mgmt'
// The `repo#n · ` an earlier item put in front of a title.
const TITLE_PREFIX = /^[\w.-]+#\d+ · /

// What Desktop's session file says of a session: its `local_` id, its title, whether it was archived,
// and the session it was started from (`spawnedFrom.sessionId`, a `local_` id).
type DesktopSession = { sessionId?: unknown; cliSessionId?: unknown; title?: unknown; isArchived?: unknown; spawnedFrom?: unknown }

/** A session's row with the rows of the sessions started from it, in the order they started. */
export type SessionNode = { row: SessionRow; children: SessionNode[] }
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

/** The `owner/repo#n` the first reference in `text` that names its repository points at. */
export function getTextRef(text: string): string | undefined {
  const found = URL_REF.exec(text) ?? FULL_REF.exec(text)

  return found ? `${found[1]!.toLowerCase()}#${found[2]}` : undefined
}

// The issue or PR a shell command works on: `repo` when the command names it, else the
// repository of `dir`, the folder it moves to first, when it moves.
export type CommandRef = { number: string; repo?: string; dir?: string }

/** The issue or PR `command` works on: a forge command on one, or a branch it creates named for one. */
export function getCommandRef(command: string): CommandRef | undefined {
  const dir = CD_PREFIX.exec(command)?.[1]?.replace(/^["']|["']$/g, '')
  const forge = FORGE_COMMAND.exec(command)
  if (forge) {
    const args = forge[1]!
    const url = URL_REF.exec(args)
    if (url) return { number: url[2]!, repo: url[1]!.toLowerCase() }
    const number = NUMBER_ARG.exec(args.replace(REPO_FLAG, ''))?.[1]
    const repo = REPO_FLAG.exec(args)?.[1]?.toLowerCase()
    if (number) return repo ? { number, repo } : { number, dir }
  }
  const branch = BRANCH_COMMAND.exec(command)
  const number = branch ? BRANCH_REF.exec(branch[2]!)?.[1] : undefined
  const where = branch?.[1] ?? dir

  return number ? (where ? { number, dir: where } : { number }) : undefined
}

/** `repo#n` of an `owner/repo#n`: the reference a title shows. */
export function getShortRef(item: string): string {
  return item.slice(item.indexOf('/') + 1)
}

/** `dir` as an absolute path: `~` is the home folder, a relative one lies under `base`. */
export function resolveDir(dir: string, base: string, home: string): string {
  if (dir === '~' || dir.startsWith('~/')) return `${home}${dir.slice(1)}`

  return dir.startsWith('/') ? dir : `${base}/${dir}`
}

/** The `owner/repo` of the repository `dir` is in, lower-cased; undefined without a remote. */
async function getFolderRepo($: EngineInterface, dir: string): Promise<string | undefined> {
  const { exitCode, stdout } = await $.process.run(['git', '-C', dir, 'remote', 'get-url', 'origin'])
  const key = exitCode === 0 ? getRemoteKey(stdout.trim()) : undefined

  return key?.slice(key.indexOf('/') + 1)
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
  // An item found in a way no longer trusted (the branch checked out at the start) is dropped.
  if (own?.itemFrom && !SOURCES.has(own.itemFrom)) own = { ...own, item: '', itemFrom: undefined }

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
    // A row written by an earlier version has no start: its first state change stands for it.
    const startedAt = before.startedAt ?? before.since
    return writeOwn($, { ...before, link, startedAt, state, since: before.state === state ? before.since : now, seenAt: now })
  }
  if (prompt === undefined) return
  const cwd = await $.session.cwd()
  const root = (await $.session.repo())?.root ?? cwd
  const desk = getPromptItem(prompt)
  const referenced = desk ? undefined : getTextRef(prompt)
  const item: { item: string; itemFrom?: ItemSource } = desk
    ? { item: `${desk.repo}#${desk.number}`, itemFrom: 'desk' }
    : referenced ? { item: referenced, itemFrom: 'prompt' } : { item: '' }
  await writeOwn($, {
    id: await $.session.id(), title: getRowTitle(prompt), project: root.split('/').pop() || root, cwd,
    ...item, link: await getLink($), state, since: now, seenAt: now, startedAt: now,
  })
}

/** Gives the session's row `item`, unless it has one already: the first item found stays. */
async function noteItem($: EngineInterface, item: string, itemFrom: ItemSource): Promise<void> {
  const row = await readOwn($)
  if (row && !row.item) await writeOwn($, { ...row, item, itemFrom })
}

/** Takes the item a prompt or an answer names with its repository, while the row has none. */
export async function noteText($: EngineInterface, text: string, itemFrom: 'prompt' | 'answer'): Promise<void> {
  if ((await readOwn($))?.item) return
  const item = getTextRef(text)
  if (item) await noteItem($, item, itemFrom)
}

/**
 * Takes the item a shell command works on, while the row has none. A command that names no
 * repository is in the one of the folder it ran in: the one it moves to first, else `shellDir`,
 * where the shell last stood. Returns the folder the shell stands in after it.
 */
export async function noteCommand($: EngineInterface, command: string, shellDir: string): Promise<string> {
  const home = (await $.env.get('HOME')) ?? ''
  const moved = CD_PREFIX.exec(command)?.[1]?.replace(/^["']|["']$/g, '')
  const after = moved ? resolveDir(moved, shellDir, home) : shellDir
  if ((await readOwn($))?.item) return after
  const found = getCommandRef(command)
  if (!found) return after
  const repo = found.repo ?? (await getFolderRepo($, found.dir ? resolveDir(found.dir, shellDir, home) : shellDir))
  if (repo) await noteItem($, `${repo}#${found.number}`, 'command')

  return after
}

/**
 * Puts the reference of the item the session works on in front of its Claude Desktop title, once
 * per item: through the app's own `set_session_title`, which asks first when the title is one the
 * user set. Waits for Desktop to have named the session; a title that already names the item is
 * left as it is. Outside Claude Desktop the server is missing and the call rejects.
 */
export async function titleSession($: EngineInterface): Promise<void> {
  const row = await readOwn($)
  if (!row?.item || row.titledFor === row.item) return
  const current = await getOwnDesktopTitle($, row)
  if (!current) return
  // Read again: the next turn may have moved the row on while Desktop's file was read.
  const latest = await readOwn($)
  if (latest?.item !== row.item) return
  await writeOwn($, { ...latest, titledFor: row.item })
  const ref = getShortRef(row.item)
  if (current.toLowerCase().includes(ref.toLowerCase())) return
  const title = `${ref} · ${current.replace(TITLE_PREFIX, '')}`
  const result = await $.mcp.call(SESSION_SERVER, 'set_session_title', { session_id: 'self', title })
  if (result.isError) $.ui.log(`forge-desk: session title not set to ${ref}`, { to: 'debug' })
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

/**
 * The rows in the order every session's pane shows them: by when each session started, oldest
 * first. A change of state never moves a row, so the list keeps its shape from one session to the next.
 */
export function orderSessions(rows: SessionRow[]): SessionRow[] {
  const start = (row: SessionRow) => row.startedAt ?? row.since

  return [...rows].sort((a, b) => start(a) - start(b) || a.id.localeCompare(b.id))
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
    const parentId = await getParentId($, dir, found)

    return parentId ? { ...row, link, title, parentId } : { ...row, link, title }
  }))

  return enriched.filter(row => row !== undefined)
}

/** The id of the session `found` was started from, read from that session's own Desktop file. */
async function getParentId($: EngineInterface, dir: string, found: DesktopSession): Promise<string | undefined> {
  const from = found.spawnedFrom as { sessionId?: unknown } | null | undefined
  const localId = typeof from?.sessionId === 'string' && /^local_[\w-]+$/.test(from.sessionId) ? from.sessionId : ''
  const parent = localId ? await readDesktop($, `${dir}/${localId}.json`) : undefined

  return typeof parent?.cliSessionId === 'string' ? parent.cliSessionId : undefined
}

/**
 * `rows` as a forest: each row under the session it was started from, when that one is listed too,
 * else a root. Roots and children keep the order of `rows`.
 */
export function nestSessions(rows: SessionRow[]): SessionNode[] {
  const nodes = new Map(rows.map(row => [row.id, { row, children: [] as SessionNode[] }]))
  // Whether `id` is `from` or one of its ancestors: a loop of parents leaves its rows as roots.
  const isAbove = (id: string, from: string | undefined) => {
    for (let at = from, steps = 0; at && steps <= rows.length; at = nodes.get(at)?.row.parentId, steps++) if (at === id) return true
    return false
  }
  const roots: SessionNode[] = []
  for (const node of nodes.values()) {
    const parent = node.row.parentId ? nodes.get(node.row.parentId) : undefined
    if (parent && !isAbove(node.row.id, parent.row.id)) parent.children.push(node)
    else roots.push(node)
  }

  return roots
}

/** The branch of session `id` in `nodes`, and `nodes` without it. */
export function splitBranch(nodes: SessionNode[], id: string): { branch?: SessionNode; rest: SessionNode[] } {
  let branch: SessionNode | undefined
  const drop = (list: SessionNode[]): SessionNode[] => list.flatMap(node => {
    if (node.row.id !== id) return [{ ...node, children: drop(node.children) }]
    branch = node
    return []
  })
  const rest = drop(nodes)

  return { branch, rest }
}

/** The sessions under `node`, at any depth. */
export function getDescendants(node: SessionNode): SessionRow[] {
  return node.children.flatMap(child => [child.row, ...getDescendants(child)])
}

/** The title Claude Desktop holds for the session of `row`, when it has named it. */
async function getOwnDesktopTitle($: EngineInterface, row: SessionRow): Promise<string | undefined> {
  const dir = await getDesktopDir($)
  const path = dir ? getLinkedFile(dir, row) : ''
  const found = path ? await readDesktop($, path) : undefined

  return found?.cliSessionId === row.id && typeof found.title === 'string' && found.title.trim() !== '' ? found.title : undefined
}

/** Reads every session's row, this one's included, deleting the stale ones; a file caught mid-write is skipped until the next read. */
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

  return enrichFromDesktop($, orderSessions(rows))
}
