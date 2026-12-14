import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import { ACTION_LABEL, BULK_ACTIONS, getActions, getBulkTargets, getPromptTitle, runAction, runBulkAction } from './actions'
import type { BulkAction } from './actions'
import { openApp } from './app'
import { assignToMe } from './assign'
import { checkRepo, fetchActivities, followKey, parseFollow } from './activities'
import type { ActivityCache } from './activities'
import { renderBoard } from './board'
import { getCheckoutMap } from './checkouts'
import { applyFilter, getActiveView, getAge, getStatusCounts, STATUS_ORDER, toggle, VIEWS } from './filter'
import type { ViewName } from './filter'
import { getFolders, getFollowedCheckouts, noteFolders, openNewSession, readRecent } from './launcher'
import { checkMerge, mergePr, METHOD_LABEL } from './merge'
import { itemKey } from './model'
import type { Activity, AssignState, BulkState, Followed, FollowedItem, Forge, Item, MergeMethod, MergeState, Page, Role, SessionRow, SessionState, Status } from './model'
import { refresh } from './refresh'
import { getStatus } from './status'
import { cleanTitle, endSession, getDescendants, getShortRef, nestSessions, noteCommand, noteText, openSession, readSessions, removeSession, setSessionState, splitBranch, titleSession, touchSession } from './sessions'
import type { SessionNode } from './sessions'
import { pruneTimelog, recordTurn, startTimelog } from './timelog'

const PANE = 'forge-desk'
const TITLE = 'Forge desk'
const MAX_ROWS = 200
const LIST_KEY = 'items-cache-3'
const REFRESH_MS = 5 * 60 * 1000
const FOLLOWED_KEY = 'followed-1'
const FOLLOWED_ITEMS_KEY = 'followed-items-1'
// Bumped when a feed line gained its issue or PR number: an unchanged GitHub feed is never read again.
const ACTIVITY_KEY = 'activity-cache-2'
const ACTIVITY_MS = 2 * 60 * 1000
// The other sessions' rows are local files: read them often.
const SESSIONS_MS = 10 * 1000
const MAX_EVENTS = 100
// The browser board, under the home folder.
const BOARD_PATH = '.claude/forge-desk/desk.html'

// Change a tag when its value's fields change: it declines what an earlier
// version stored, which outlives a reload.
const items = atom({ plugin: 'forge-desk', key: 'items' } as const, [], { shape: 'items-4' })
const filter = atom({ plugin: 'forge-desk', key: 'filter' } as const, VIEWS.focus, { shape: 'filter-2' })
// Whether the role, status and forge filters are shown; the views alone decide most of the time.
const showFilters = atom({ plugin: 'forge-desk', key: 'showFilters' } as const, false, { shape: 'show-filters-1' })
const meta = atom(
  { plugin: 'forge-desk', key: 'meta' } as const,
  { refreshedAt: 0, errors: [], isLoading: false },
  { shape: 'meta-1' },
)

// The pane opens on the sessions; the issues and PRs are one click away.
const page = atom({ plugin: 'forge-desk', key: 'page' } as const, 'sessions', { shape: 'page-2' })
const followed = atom({ plugin: 'forge-desk', key: 'followed' } as const, [], { shape: 'followed-1' })
const activities = atom({ plugin: 'forge-desk', key: 'activities' } as const, [], { shape: 'activities-2' })
const activityMeta = atom(
  { plugin: 'forge-desk', key: 'activityMeta' } as const,
  { refreshedAt: 0, errors: [], isLoading: false },
  { shape: 'activity-meta-1' },
)
const followDraft = atom({ plugin: 'forge-desk', key: 'followDraft' } as const, { forge: 'forgejo', repo: '' }, { shape: 'follow-draft-1' })
const followedItems = atom({ plugin: 'forge-desk', key: 'followedItems' } as const, [], { shape: 'followed-items-1' })
const NO_MERGE: MergeState = { key: '', phase: 'checking', text: '', methods: [], preferred: '', sha: '', deleteBranch: false }
const merging = atom({ plugin: 'forge-desk', key: 'merging' } as const, NO_MERGE, { shape: 'merging-1' })
const NO_ASSIGN: AssignState = { key: '', phase: 'running', text: '' }
const assigning = atom({ plugin: 'forge-desk', key: 'assigning' } as const, NO_ASSIGN, { shape: 'assigning-1' })
// The key of the desk row whose details are open; '' for none.
const expanded = atom({ plugin: 'forge-desk', key: 'expanded' } as const, '', { shape: 'expanded-1' })
// The Claude sessions on this machine, this one's included, in the order they started.
const sessions = atom({ plugin: 'forge-desk', key: 'sessions' } as const, [], { shape: 'sessions-2' })
// The sessions whose branch of child sessions is folded.
const folded = atom({ plugin: 'forge-desk', key: 'folded' } as const, [], { shape: 'folded-1' })
// Whether the rows show a checkbox, and the keys of the rows checked.
const selecting = atom({ plugin: 'forge-desk', key: 'selecting' } as const, false, { shape: 'selecting-1' })
const selected = atom({ plugin: 'forge-desk', key: 'selected' } as const, [], { shape: 'selected-1' })
const NO_BULK: BulkState = { isRunning: false, isFailed: false, text: '' }
const bulk = atom({ plugin: 'forge-desk', key: 'bulk' } as const, NO_BULK, { shape: 'bulk-1' })
const launching = atom({ plugin: 'forge-desk', key: 'launching' } as const, false, { shape: 'launching-1' })
const appNotice = atom({ plugin: 'forge-desk', key: 'appNotice' } as const, '', { shape: 'app-notice-1' })
const showFeed = atom({ plugin: 'forge-desk', key: 'showFeed' } as const, false, { shape: 'show-feed-1' })

// One glyph each, so the switches and the board fit in small buttons. A switch shows where it leads:
// the first one goes between the sessions and the issues and PRs, the second to Activities and back.
const PAGE_ICON: Record<Page, string> = { sessions: '💬', desk: '📋', activities: '⚡' }
const SWITCH_TO: Record<Page, Page> = { sessions: 'desk', desk: 'sessions', activities: 'sessions' }
const PAGE_TO: Record<Page, Page> = { sessions: 'activities', desk: 'activities', activities: 'desk' }
const BROWSER_ICON = '🌐'
const APP_ICON = '🖥'
const REFRESH_ICON = '🔄'
const REFRESHING_ICON = '⏳'
const NEW_SESSION_ICON = '+'
const ROLE_LABEL: Record<Role, string> = {
  assignee: 'assigned to me', author: 'created by me', reviewer: 'review requested', mentioned: 'mentions me', following: 'followed',
}
const VIEW_LABEL: Record<ViewName, string> = { focus: 'Focus', unassigned: 'To assign', all: 'All' }
const STATUS_COLOR: Record<Status, string> = {
  ready: 'green', review: 'blue', mentioned: 'green', inprogress: 'cyan', todo: 'white', waiting: 'yellow', stalled: 'red', tobeassigned: 'magenta',
}
const FORGE_LABEL: Record<Forge, string> = { github: 'GH', forgejo: 'FJ' }
// What a waiting session waits on; a running one says nothing.
const SESSION_LABEL: Record<SessionState, string> = { running: '', question: 'question', permission: 'permission', done: 'turn done' }
const SESSION_COLOR: Record<SessionState, string> = { running: 'blue', question: 'yellow', permission: 'yellow', done: 'gray' }

// The last list fetched, kept across sessions so the pane opens full.
type SavedList = { savedAt: number; items: Item[] }
// The feeds last read, kept across sessions like the list.
type SavedActivity = { savedAt: number; cache: ActivityCache }

// The automatic refreshes; a reload of the module starts new ones.
let timer: Timer | undefined
let activityTimer: Timer | undefined
let sessionTimer: Timer | undefined
// The folder the main loop's shell stands in, once a command or the engine moved it.
let shellDir: string | undefined
// This session's id, as the last read of the rows found it: the pane shows its row apart.
let ownId = ''
// A follow clicked while a refresh runs: that refresh did not read it, another one follows.
let isReloadAgain = false

const getBoardPath = async ($: EngineInterface): Promise<string> => `${await $.env.get('HOME')}/${BOARD_PATH}`

/** Rewrites the browser board from the list as it stands. */
async function writeBoard($: EngineInterface): Promise<void> {
  const state = await read($, meta)
  const feed = await read($, activityMeta)
  const board = renderBoard({
    items: await read($, items), checkouts: await getCheckoutMap($), refreshedAt: state.refreshedAt, errors: state.errors,
    activities: await read($, activities), followed: await read($, followed), activityErrors: feed.errors,
  })
  await $.fs.write(await getBoardPath($), board)
}

/** Opens the browser board, written afresh first. */
async function openBoard($: EngineInterface): Promise<void> {
  await writeBoard($)
  const { exitCode, stderr } = await $.process.run(['open', await getBoardPath($)])
  if (exitCode !== 0) $.ui.log(`forge-desk: the board did not open: ${stderr}`)
}

/** Opens the desktop app; when it cannot, the header says what to do instead. */
async function openDesktopApp($: EngineInterface): Promise<void> {
  const notice = await openApp($)
  await update($, appNotice, () => notice ?? '')
}

/** Refreshes the list; while a refresh is already running, reports the list as it stands. */
async function reload($: EngineInterface): Promise<{ count: number; errors: string[] }> {
  if ((await read($, meta)).isLoading) {
    return { count: (await read($, items)).length, errors: ['a refresh is running: the pane updates when it ends'] }
  }
  await update($, meta, now => ({ ...now, isLoading: true }))
  isReloadAgain = false
  try {
    const found = await refresh($, await read($, followedItems))
    if (found.closed.length > 0) {
      const closed = new Set(found.closed.map(itemKey))
      await saveFollowedItems($, (await read($, followedItems)).filter(one => !closed.has(itemKey(one))))
    }
    const kept = (await read($, items)).filter(item => found.failed.includes(item.forge))
    const list = [...found.items, ...kept]
    await update($, items, () => list)
    const refreshedAt = await $.clock.now()
    await $.store.set(LIST_KEY, { savedAt: refreshedAt, items: list } satisfies SavedList)
    await update($, meta, () => ({ refreshedAt, errors: found.errors, isLoading: false }))
    // The pane holds the list either way: a board that fails to write waits for the next refresh.
    await writeBoard($).catch(error => $.ui.log(`forge-desk: board not written: ${String(error)}`, { to: 'debug' }))
    if (isReloadAgain) void reload($)

    return { count: list.length, errors: found.errors }
  } catch (error) {
    await update($, meta, now => ({ ...now, errors: [String(error)], isLoading: false }))

    return { count: 0, errors: [String(error)] }
  }
}

/** Rereads the sessions' rows into the pane. */
async function reloadSessions($: EngineInterface): Promise<void> {
  const rows = await readSessions($)
  ownId = await $.session.id()
  await update($, sessions, () => rows)
  await noteFolders($, rows.map(row => row.cwd))
}

/** Rereads the sessions' rows without waiting on it; a failure only logs. */
function readRows($: EngineInterface): void {
  void reloadSessions($).catch(error => $.ui.log(`forge-desk: sessions not read: ${String(error)}`, { to: 'debug' }))
}

/** Takes a waiting session, or this one, off the desk; its next turn writes the row again. */
async function dismissSession($: EngineInterface, id: string): Promise<void> {
  await removeSession($, id)
  await reloadSessions($)
}

/** Publishes this session's state; a failure costs the row, never the turn. */
function publish($: EngineInterface, write: Promise<void>): Promise<void> {
  return write.catch(error => $.ui.log(`forge-desk: session row not written: ${String(error)}`, { to: 'debug' }))
}

/** Opens a new Desktop session in `folder`, or on Desktop's own pick with none, and folds the + list. */
async function startSession($: EngineInterface, folder?: string): Promise<void> {
  await update($, launching, () => false)
  await openNewSession($, folder)
}

async function saveFollowedItems($: EngineInterface, list: FollowedItem[]): Promise<void> {
  await update($, followedItems, () => list)
  await $.store.set(FOLLOWED_ITEMS_KEY, list)
}

/** Follows the issue or PR `event` is about, then shows the desk's Focus view, where it lands at the refresh. */
async function followItem($: EngineInterface, event: Activity): Promise<void> {
  const one: FollowedItem = { forge: event.forge, repo: event.repo, number: event.number }
  const list = await read($, followedItems)
  if (!list.some(other => itemKey(other) === itemKey(one))) await saveFollowedItems($, [...list, one])
  await update($, filter, () => VIEWS.focus)
  await update($, page, () => 'desk')
  if ((await read($, meta)).isLoading) isReloadAgain = true
  else await reload($)
}

/** Stops following `item`: it leaves the desk unless another role keeps it there. */
async function unfollowItem($: EngineInterface, item: Item): Promise<void> {
  await saveFollowedItems($, (await read($, followedItems)).filter(one => itemKey(one) !== itemKey(item)))
  await update($, items, list =>
    list.flatMap(one => {
      if (itemKey(one) !== itemKey(item)) return [one]
      const roles = one.roles.filter(role => role !== 'following')
      return roles.length > 0 ? [{ ...one, roles }] : []
    }),
  )
}

/** Reads `item` again before merging it: still ready, the row offers the repo's merge styles; otherwise it says why not. */
async function startMerge($: EngineInterface, item: Item): Promise<void> {
  const key = itemKey(item)
  const now = await read($, merging)
  if (now.key === key && (now.phase === 'checking' || now.phase === 'running')) return
  await update($, merging, () => ({ ...NO_MERGE, key, text: 'Checking it is still ready…' }))
  const check = await checkMerge($, item)
  // Another row's Merge, or Cancel, took over while the forge answered.
  if ((await read($, merging)).key !== key) return
  await update($, merging, (): MergeState =>
    check.isReady
      ? { ...NO_MERGE, key, phase: 'confirm', text: 'Merge with:', methods: check.methods, preferred: check.preferred, sha: check.sha, deleteBranch: check.deleteBranch }
      : { ...NO_MERGE, key, phase: 'failed', text: `Not merged: ${check.reason}` },
  )
}

/** Merges `item` with the style picked on its row; a merged PR leaves the list at once. */
async function confirmMerge($: EngineInterface, item: Item, method: MergeMethod): Promise<void> {
  const state = await read($, merging)
  if (state.key !== itemKey(item) || state.phase !== 'confirm') return
  await update($, merging, (now): MergeState => ({ ...now, phase: 'running', text: `Merging (${METHOD_LABEL[method]})…` }))
  try {
    await mergePr($, item, method, state)
  } catch (error) {
    await update($, merging, (now): MergeState => ({ ...now, phase: 'failed', text: `Not merged: ${error instanceof Error ? error.message : String(error)}` }))

    return
  }
  await update($, merging, () => NO_MERGE)
  await update($, items, list => list.filter(one => itemKey(one) !== itemKey(item)))
  $.ui.toast(`Merged ${item.repo}#${item.number}`)
  void reload($)
}

/**
 * Assigns `item` to me with no session: the forge is read again first, and an issue someone took
 * meanwhile stays as it is. The row moves to its new status at once; the refresh confirms it.
 */
async function assignItem($: EngineInterface, item: Item): Promise<void> {
  const key = itemKey(item)
  const now = await read($, assigning)
  if (now.key === key && now.phase === 'running') return
  await update($, assigning, () => ({ key, phase: 'running', text: 'Assigning to you…' }))
  let me = ''
  try {
    me = await assignToMe($, item)
  } catch (error) {
    await update($, assigning, (): AssignState => ({ key, phase: 'failed', text: `Not assigned: ${error instanceof Error ? error.message : String(error)}` }))

    return
  }
  await update($, assigning, () => NO_ASSIGN)
  await markAssigned($, new Set([key]), me)
  $.ui.toast(`Assigned ${item.repo}#${item.number} to ${me}`)
  void reload($)
}

/** Moves the rows of `keys`, just assigned to `me`, to their new status at once; the refresh confirms it. */
async function markAssigned($: EngineInterface, keys: Set<string>, me: string): Promise<void> {
  const at = await $.clock.now()
  await update($, items, list =>
    list.map(one => {
      if (!keys.has(itemKey(one))) return one
      const assigned = { ...one, assignees: [me], roles: one.roles.includes('assignee') ? one.roles : [...one.roles, 'assignee' as const] }
      return { ...assigned, status: getStatus(assigned, me, at) }
    }),
  )
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/**
 * Assigns the selected issues nobody holds to me, one after another, each read again first as on
 * its row; the Select bar says which were left as they were, and why.
 */
async function assignMany($: EngineInterface, list: Item[]): Promise<void> {
  if ((await read($, bulk)).isRunning) return
  await update($, bulk, () => ({ isRunning: true, isFailed: false, text: `Assigning ${list.length} issues to you…` }))
  const done = new Set<string>()
  const failed: string[] = []
  let me = ''
  for (const item of list) {
    try {
      me = await assignToMe($, item)
      done.add(itemKey(item))
    } catch (error) {
      failed.push(`${item.repo.split('/').pop()}#${item.number}: ${errorText(error)}`)
    }
  }
  if (done.size > 0) await markAssigned($, done, me)
  const assigned = done.size > 0 ? `Assigned ${done.size} to ${me}.` : ''
  const text = [assigned, failed.length > 0 ? `Not assigned: ${failed.join('; ')}` : ''].filter(Boolean).join(' ')
  await update($, bulk, () => ({ isRunning: false, isFailed: failed.length > 0, text }))
  if (assigned) $.ui.toast(assigned)
  void reload($)
}

/** Runs `action` from the Select bar on the selected rows it fits; Solve and Merge empty the selection. */
async function runBulk($: EngineInterface, action: BulkAction, list: Item[]): Promise<void> {
  if (action === 'assign') return assignMany($, list)
  await update($, bulk, () => NO_BULK)
  await update($, selected, () => [])
  await runBulkAction($, action, list)
}

/** Reads the feeds of the followed repositories; a poll that finds one running skips. */
async function reloadActivities($: EngineInterface): Promise<void> {
  if ((await read($, activityMeta)).isLoading) return
  await update($, activityMeta, now => ({ ...now, isLoading: true }))
  try {
    const saved = (await $.store.get(ACTIVITY_KEY)) as SavedActivity | undefined
    const found = await fetchActivities($, await read($, followed), saved?.cache ?? {})
    const refreshedAt = await $.clock.now()
    await $.store.set(ACTIVITY_KEY, { savedAt: refreshedAt, cache: found.cache } satisfies SavedActivity)
    await update($, activities, () => found.activities)
    await update($, activityMeta, () => ({ refreshedAt, errors: found.errors, isLoading: false }))
    await writeBoard($).catch(error => $.ui.log(`forge-desk: board not written: ${String(error)}`, { to: 'debug' }))
  } catch (error) {
    await update($, activityMeta, now => ({ ...now, errors: [String(error)], isLoading: false }))
  }
}

async function saveFollowed($: EngineInterface, list: Followed[]): Promise<void> {
  await update($, followed, () => list)
  await $.store.set(FOLLOWED_KEY, list)
}

/** Follows the repository the draft names, once its forge confirms it exists. */
async function follow($: EngineInterface): Promise<void> {
  const draft = await read($, followDraft)
  const parsed = parseFollow(draft.repo, draft.forge)
  const fail = (error: string) => update($, activityMeta, now => ({ ...now, errors: [error] }))
  if (!parsed) return void (await fail(`"${draft.repo}": write owner/repo or paste the repository URL`))
  const checked = await checkRepo($, parsed)
  if (typeof checked === 'string') return void (await fail(checked))
  const list = await read($, followed)
  if (!list.some(one => followKey(one) === followKey(checked))) await saveFollowed($, [...list, checked])
  await update($, followDraft, now => ({ ...now, repo: '' }))
  await reloadActivities($)
}

async function unfollow($: EngineInterface, one: Followed): Promise<void> {
  await saveFollowed($, (await read($, followed)).filter(other => followKey(other) !== followKey(one)))
  await update($, activities, list => list.filter(event => followKey(event) !== followKey(one)))
  await writeBoard($).catch(error => $.ui.log(`forge-desk: board not written: ${String(error)}`, { to: 'debug' }))
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'forge-desk', description: 'Open the pane of your issues and PRs' })
    await update($, filter, () => VIEWS.focus)
    // A reload of the module mid-refresh would leave the flag set for good.
    await update($, meta, now => ({ ...now, isLoading: false }))
    // Likewise a merge left checking or running, which would keep its row without a way out.
    await update($, merging, () => NO_MERGE)
    await update($, assigning, () => NO_ASSIGN)
    await update($, bulk, () => NO_BULK)
    const saved = (await $.store.get(LIST_KEY)) as SavedList | undefined
    if (saved && (await read($, items)).length === 0) {
      await update($, items, () => saved.items)
      await update($, meta, now => ({ ...now, refreshedAt: saved.savedAt }))
    }
    void $.ui.open({ id: PANE, title: TITLE })
    await update($, activityMeta, now => ({ ...now, isLoading: false }))
    const kept = ((await $.store.get(FOLLOWED_KEY)) ?? []) as Followed[]
    await update($, followed, () => kept)
    const keptItems = ((await $.store.get(FOLLOWED_ITEMS_KEY)) ?? []) as FollowedItem[]
    await update($, followedItems, () => keptItems)
    const feed = (await $.store.get(ACTIVITY_KEY)) as SavedActivity | undefined
    if (feed && (await read($, activities)).length === 0) {
      const keys = new Set(kept.map(followKey))
      const list = Object.entries(feed.cache).filter(([key]) => keys.has(key)).flatMap(([, one]) => one.activities)
      await update($, activities, () => list.sort((a, b) => b.createdAt.localeCompare(a.createdAt)))
      await update($, activityMeta, now => ({ ...now, refreshedAt: feed.savedAt }))
    }
    void reload($)
    void reloadActivities($)
    timer?.cancel()
    timer = $.clock.every(REFRESH_MS, () => void reload($))
    activityTimer?.cancel()
    activityTimer = $.clock.every(ACTIVITY_MS, () => void reloadActivities($))
    void $.session.cwd().then(cwd => noteFolders($, [cwd])).catch(error => $.ui.log(`forge-desk: folder not noted: ${String(error)}`, { to: 'debug' }))
    readRows($)
    sessionTimer?.cancel()
    sessionTimer = $.clock.every(SESSIONS_MS, () => readRows($))
    void pruneTimelog($).catch(error => $.ui.log(`forge-desk: time log sessions not pruned: ${String(error)}`, { to: 'debug' }))

    return next(e)
  })

  // The time log follows the main loop alone: a subagent's turns run inside one of its turns.
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      await startTimelog($, e.text).catch(error => $.ui.log(`forge-desk: time log not started: ${String(error)}`, { to: 'debug' }))
      await publish($, setSessionState($, 'running', e.text))
      await publish($, noteText($, e.text, 'prompt'))
    }

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined) {
      await recordTurn($, e.durationMs).catch(error => $.ui.log(`forge-desk: time log not written: ${String(error)}`, { to: 'debug' }))
      await publish($, noteText($, e.answer, 'answer'))
      await publish($, setSessionState($, 'done'))
      // Not awaited: renaming a title the user set waits on their answer, and the turn is over.
      void titleSession($).catch(error => $.ui.log(`forge-desk: session title not set: ${String(error)}`, { to: 'debug' }))
    }

    return result
  })

  // The session waits for me while a question is open; any call ending puts it back to running.
  on('tool.call', async ($, e, next) => {
    if (e.tool === 'AskUserQuestion') await publish($, setSessionState($, 'question'))
    const result = await next(e)
    await publish($, touchSession($))
    // A forge command or a new branch names the item the session works on, in the repository it ran in.
    if (e.tool === 'Bash' && e.agentId === undefined) {
      const from = shellDir ?? (await $.session.cwd())
      await publish($, noteCommand($, e.command, from).then(after => void (shellDir = after)))
    }

    return result
  })

  // Where the shell went, as the engine reports it: a later command without a `cd` runs there.
  on('classic.CwdChanged', async ($, e, next) => {
    shellDir = e.new_cwd

    return next(e)
  })

  // Heard as the permission dialog opens; the call it holds, once answered, ends in tool.call above.
  on('classic.PermissionRequest', async ($, e, next) => {
    await publish($, setSessionState($, 'permission'))

    return next(e)
  })

  // The same dialog as the app announces it: a managed security plugin may send PermissionRequest
  // past the user's plugins, so the waiting state is caught here as well.
  on('classic.Notification', async ($, e, next) => {
    if (e.notification_type === 'permission_prompt') await publish($, setSessionState($, 'permission'))

    return next(e)
  })

  on('session.end', async ($, e, next) => {
    await publish($, endSession($, e.sessionId, e.reason))

    return next(e)
  })

  // The desktop app attaches after session.start: seat the pane there if it still waits, and show
  // the sessions as they stand now rather than as the last timed read left them.
  on('session.attach', async ($, e, next) => {
    const result = await next(e)
    readRows($)
    const pane = (await $.ui.panes()).find(open => open.id === PANE)
    if (!pane?.isPlaced) {
      const opened = await $.ui.open({ id: PANE, title: TITLE })
      if (!opened.isPlaced) $.ui.log(`forge-desk: pane not placed on ${e.surface}: ${opened.reason}`, { to: 'debug' })
    }

    return result
  })

  // A session opened by a session link takes the title its prompt carries, not one guessed from the text.
  on('classic.UserPromptSubmit', async ($, e, next) => {
    const result = await next(e)
    const sessionTitle = getPromptTitle(e.prompt)

    return sessionTitle ? { ...result, sessionTitle } : result
  })

  on('command.run', { command: 'forge-desk' }, async $ => {
    await $.ui.open({ id: PANE, title: TITLE })
    const { count, errors } = await reload($)

    return { text: [`${count} open issues and PRs.`, ...errors].join('\n') }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const elements = $.ui.resolve(e)
    const { Box, Text, Button, Link } = elements
    const current = await read($, page)
    const now = await $.clock.now()
    const card = e.surface === 'desktop' ? { borderStyle: 'round' as const, borderDimColor: true } : {}
    const isLaunching = await read($, launching)
    const appText = await read($, appNotice)
    // The folders a new session can start in, read only while the + list is open.
    const folders = isLaunching
      ? getFolders(await read($, followed), await getCheckoutMap($), await readRecent($))
      : []
    const home = await $.env.get('HOME')
    const shortPath = (path: string) => (home && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path)
    // The + on the left opens the list of folders under the header; its refresh, the two page switches and the
    // board on the right, as icons. The icons sit `xs` apart: a whole cell, as before, is too wide on
    // desktop, and none leaves them touching.
    const header = (refresh: { key: string; isLoading: boolean; onPress: () => void }) => (
      <Box key="header" flexDirection="column" gap={1}>
      <Box flexDirection="row" justifyContent="space-between" columnGap={1}>
        <Button key="new-session" variant={isLaunching ? 'primary' : 'secondary'} onPress={() => void update($, launching, now => !now)}>
          {NEW_SESSION_ICON}
        </Button>
        <Box flexDirection="row" columnGap="xs">
          <Button key={refresh.key} variant="secondary" onPress={refresh.onPress}>
            {refresh.isLoading ? REFRESHING_ICON : REFRESH_ICON}
          </Button>
          <Button key="switch" variant="secondary" onPress={() => void update($, page, () => SWITCH_TO[current])}>
            {PAGE_ICON[SWITCH_TO[current]]}
          </Button>
          <Button key="page" variant="secondary" onPress={() => void update($, page, () => PAGE_TO[current])}>
            {PAGE_ICON[PAGE_TO[current]]}
          </Button>
          <Button key="browser" variant="secondary" onPress={() => void openBoard($)}>{BROWSER_ICON}</Button>
          <Button key="app" variant="secondary" onPress={() => void openDesktopApp($)}>{APP_ICON}</Button>
        </Box>
      </Box>
      {appText !== '' && <Text key="app-notice" color="red">{appText}</Text>}
      {isLaunching && (
        <Box key="launcher" flexDirection="column" {...card}>
          <Text dimColor>New session in</Text>
          {folders.map(folder => (
            <Box key={`folder:${folder.path}`} flexDirection="row" columnGap={1}>
              <Box flexShrink={0}>
                <Button key={`new-in:${folder.path}`} plain onPress={() => void startSession($, folder.path)}>{folder.label}</Button>
              </Box>
              <Text dimColor wrap="truncate-start">{shortPath(folder.path)}</Text>
            </Box>
          ))}
          <Button key="new-other" plain onPress={() => void startSession($)}>Other folder…</Button>
        </Box>
      )}
      </Box>
    )

    if (current === 'activities') {
      const list = await read($, followed)
      const feed = await read($, activities)
      const feedState = await read($, activityMeta)
      const draft = await read($, followDraft)
      const isFollowed = new Set((await read($, followedItems)).map(itemKey))
      const repoCheckouts = getFollowedCheckouts(list, await getCheckoutMap($))
      const isFeedOpen = await read($, showFeed)

      return (
        <Box flexDirection="column" gap={1}>
          {header({ key: 'activity-refresh', isLoading: feedState.isLoading, onPress: () => void reloadActivities($) })}
          {// mobile draws no Input nor Select: the followed list is edited on desktop
          }
          {'Input' in elements && 'Select' in elements && (
            <Box flexDirection="row" columnGap={1}>
              <elements.Select
                key="follow-forge"
                options={[{ value: 'forgejo', label: 'Forgejo' }, { value: 'github', label: 'GitHub' }]}
                value={draft.forge}
                onSelect={(value: string) => void update($, followDraft, now => ({ ...now, forge: value as Forge }))}
              />
              <elements.Input
                key="follow-repo"
                placeholder="owner/repo or URL"
                value={draft.repo}
                onInput={(value: string) => void update($, followDraft, now => ({ ...now, repo: value }))}
                onSubmit={(value: string) => void update($, followDraft, now => ({ ...now, repo: value })).then(() => follow($))}
              />
              <Button key="follow" variant="secondary" onPress={() => void follow($)}>Follow</Button>
            </Box>
          )}
          <Box flexDirection="column">
            {list.length === 0 && <Text dimColor>No repository followed yet.</Text>}
            {list.map(one => {
              const key = followKey(one)
              const checkout = repoCheckouts[key]

              return (
                <Box key={`followed-${key}`} flexDirection="row" columnGap={1}>
                  <Text dimColor>{FORGE_LABEL[one.forge]}</Text>
                  <Box flexGrow={1} flexShrink={1} minWidth={0}><Text wrap="truncate-end">{one.repo}</Text></Box>
                  {checkout
                    ? <Button key={`new-in-${key}`} variant="secondary" onPress={() => void startSession($, checkout)}>{NEW_SESSION_ICON}</Button>
                    : <Text dimColor>no checkout</Text>}
                  <Button key={`unfollow-${key}`} plain onPress={() => void unfollow($, one)}>×</Button>
                </Box>
              )
            })}
          </Box>
          {feedState.errors.map(error => (
            <Text color="red" wrap="truncate-end">{error}</Text>
          ))}
          <Button key="feed" plain onPress={() => void update($, showFeed, now => !now)}>
            {`${isFeedOpen ? '▾' : '▸'} ${feed.length} events` +
              (feedState.refreshedAt ? ` · updated ${getAge(new Date(feedState.refreshedAt).toISOString(), now)} ago` : '')}
          </Button>
          <Box flexDirection="column" gap={1} display={isFeedOpen ? 'flex' : 'none'}>
            {feed.slice(0, MAX_EVENTS).map((event: Activity) => (
              <Box key={event.id} flexDirection="column">
                <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
                  <Text bold>{event.actor}</Text>
                  <Text>{event.verb}</Text>
                  <Link href={event.url}>{event.target || event.repo}</Link>
                </Box>
                <Text dimColor wrap="truncate-end">{`${FORGE_LABEL[event.forge]} ${event.repo} · ${getAge(event.createdAt, now)}`}</Text>
                {event.number > 0 && !isFollowed.has(itemKey(event)) && (
                  <Button key={`follow-${event.id}`} plain onPress={() => void followItem($, event)}>
                    {`Follow ${event.kind === 'pr' ? 'PR' : 'issue'}`}
                  </Button>
                )}
              </Box>
            ))}
          </Box>
        </Box>
      )
    }

    const all = await read($, items)
    const chosen = await read($, filter)
    const state = await read($, meta)
    const shown = applyFilter(all, chosen)
    const counts = getStatusCounts(all, chosen)
    const active = getActiveView(chosen)
    const isOpen = await read($, showFilters)
    const merge = await read($, merging)
    const assign = await read($, assigning)
    const open = await read($, expanded)
    const isSelecting = await read($, selecting)
    const checked = new Set(await read($, selected))
    const bulkState = await read($, bulk)
    // The Select bar works on the rows checked and still shown: a filter hides a row from its actions too.
    const picked = shown.slice(0, MAX_ROWS).filter(item => checked.has(itemKey(item)))
    const toggleSelecting = async () => {
      await update($, selecting, now => !now)
      await update($, selected, () => [])
      await update($, bulk, () => NO_BULK)
    }
    // A filter that is no view stays visible as a hint while the rows are folded.
    const filtersLabel = `${isOpen ? '▾' : '▸'} Filters${!isOpen && !active ? ' · custom' : ''}`
    const setFilter = (change: Partial<typeof chosen>) => void update($, filter, now => ({ ...now, ...change }))
    const selfId = ownId
    const rows = await read($, sessions)
    // The sessions started from another one stand under it; this chat keeps its own branch on top.
    const { branch: selfBranch, rest } = splitBranch(nestSessions(rows), selfId)
    const others = rest.flatMap(node => [node.row, ...getDescendants(node)])
    const foldedIds = new Set(await read($, folded))
    // A session opened on an issue or PR of the desk links it, when the desk holds it.
    const sessionItem = (row: SessionRow) => all.find(item => `${item.repo}#${item.number}`.toLowerCase() === row.item.toLowerCase())
    // The `repo#n` a row works on, before its title, unless the title names it already.
    const sessionRef = (row: SessionRow) => {
      const ref = row.item ? getShortRef(row.item) : ''
      return ref && !row.title.toLowerCase().includes(ref.toLowerCase()) ? ref : ''
    }
    // This session's own row opens nothing, and always has its X: its process is the one that rewrites it.
    // A session with children folds them with the mark right after its dot; folded, it says how many it
    // hides and how many of them wait on me. A child is indented under its parent.
    const sessionRow = (node: SessionNode, depth: number) => {
      const row = node.row
      const key = `session:${row.id}`
      const isSelf = row.id === selfId
      const item = sessionItem(row)
      const isFolded = foldedIds.has(row.id)
      const hidden = isFolded ? getDescendants(node) : []
      const hiddenWaiting = hidden.filter(one => one.state !== 'running').length

      return (
        <Box key={key} flexDirection="column" marginLeft={depth * 2} {...card}>
          <Box flexDirection="row" columnGap={1}>
            {depth > 0 && <Text dimColor>↳</Text>}
            {// The fold mark sits right after the dot, so a parent's dot stays in line with its siblings'.
            }
            <Box flexDirection="row" columnGap={0} flexShrink={0}>
              <Text color={SESSION_COLOR[row.state]}>●</Text>
              {node.children.length > 0 && (
                <Button key={`fold:${key}`} plain onPress={() => void update($, folded, now => (now.includes(row.id) ? now.filter(id => id !== row.id) : [...now, row.id]))}>
                  {isFolded ? '▸' : '▾'}
                </Button>
              )}
            </Box>
            {sessionRef(row) !== '' && <Box key={`ref:${key}`} flexShrink={0}><Text color="cyan">{sessionRef(row)}</Text></Box>}
            <Box flexGrow={1} flexShrink={1} minWidth={0}>
              {row.link && !isSelf
                ? (
                  <Button key={`open:${key}`} plain onPress={() => void openSession($, row)}>
                    <Text wrap="truncate-end">{cleanTitle(row.title) || row.project}</Text>
                  </Button>
                  )
                : <Text wrap="truncate-end">{cleanTitle(row.title) || row.project}</Text>}
            </Box>
            {row.state !== 'running' && <Text color={SESSION_COLOR[row.state]}>{SESSION_LABEL[row.state]}</Text>}
            {isFolded && (
              <Box key={`branch:${key}`} flexDirection="row" columnGap={1} flexShrink={0}>
                <Text dimColor>{`+${hidden.length}`}</Text>
                {hiddenWaiting > 0 && <Text color="yellow">{`${hiddenWaiting} waiting`}</Text>}
              </Box>
            )}
            <Text dimColor>{getAge(new Date(row.since).toISOString(), now)}</Text>
            <Button key={`row:${key}`} plain onPress={() => void update($, expanded, now => (now === key ? '' : key))}>
              {open === key ? '▾' : '▸'}
            </Button>
            {(isSelf || row.state !== 'running') && <Button key={`dismiss:${key}`} plain onPress={() => void dismissSession($, row.id)}>✕</Button>}
          </Box>
          <Box flexDirection="column" paddingLeft={2} display={open === key ? 'flex' : 'none'}>
            <Text dimColor wrap="truncate-end">{`${row.project} · ${row.cwd}`}</Text>
            {row.item !== '' && (item ? <Text><Link href={item.url}>{row.item}</Link></Text> : <Text dimColor>{row.item}</Text>)}
          </Box>
        </Box>
      )
    }
    // The rows of `nodes` with their children under them, but for those of a folded branch.
    const branchRows = (nodes: SessionNode[], depth: number): JSX.Element[] =>
      nodes.flatMap(node => [sessionRow(node, depth), ...(foldedIds.has(node.row.id) ? [] : branchRows(node.children, depth + 1))])
    const sessionGroup = (key: string, label: string, nodes: SessionNode[]) =>
      nodes.length > 0 && (
        <Box key={key} flexDirection="column">
          <Text bold>{label}</Text>
          {branchRows(nodes, 0)}
        </Box>
      )
    const waitingCount = others.filter(row => row.state !== 'running').length

    if (current === 'sessions') {
      return (
        <Box flexDirection="column" gap={1}>
          {header({ key: 'sessions-refresh', isLoading: false, onPress: () => readRows($) })}
          {sessionGroup('sessions-self', 'This chat', selfBranch ? [selfBranch] : [])}
          {sessionGroup('sessions-others', `Other sessions · ${others.length}${waitingCount > 0 ? ` · ${waitingCount} waiting` : ''}`, rest)}
        </Box>
      )
    }

    return (
      <Box flexDirection="column" gap={1}>
        {header({ key: 'refresh', isLoading: state.isLoading, onPress: () => void reload($) })}
        <Box key="items-heading" flexDirection="row" columnGap={1}>
          <Text bold>Issues and PRs</Text>
          <Text dimColor wrap="truncate-end">
            {state.isLoading && all.length === 0
              ? 'Loading…'
              : `${shown.length} of ${all.length}` + (state.refreshedAt ? ` · updated ${getAge(new Date(state.refreshedAt).toISOString(), now)} ago` : '')}
          </Text>
        </Box>
        <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
          {(Object.keys(VIEWS) as ViewName[]).map(view => (
            <Button
              key={`view-${view}`}
              variant={view === active ? 'primary' : 'secondary'}
              onPress={() => setFilter(VIEWS[view])}
            >
              {VIEW_LABEL[view]}
            </Button>
          ))}
        </Box>
        <Box flexDirection="row" justifyContent="space-between" columnGap={1}>
          <Box flexDirection="row" columnGap={2}>
            <Button key="filters" plain onPress={() => void update($, showFilters, now => !now)}>{filtersLabel}</Button>
            <Button key="select" plain onPress={() => void toggleSelecting()}>{`${isSelecting ? '☑' : '☐'} Select`}</Button>
          </Box>
          {// mobile draws no Input: the text filter stays out there
          }
          {'Input' in elements && (
          <elements.Input
            key="text"
            placeholder="Filter by repo or title"
            value={chosen.text}
            onInput={(value: string) => setFilter({ text: value })}
            onSubmit={(value: string) => setFilter({ text: value })}
          />
          )}
        </Box>
        {isOpen && (
        <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
          {(Object.keys(ROLE_LABEL) as Role[]).map(role => (
            <Button
              key={`role-${role}`}
              variant={chosen.roles.includes(role) ? 'primary' : 'secondary'}
              onPress={() => setFilter({ roles: toggle(chosen.roles, role) })}
            >
              {ROLE_LABEL[role]}
            </Button>
          ))}
        </Box>
        <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
          {STATUS_ORDER.map(status => (
            <Button
              key={`status-${status}`}
              variant={chosen.statuses.includes(status) ? 'primary' : 'secondary'}
              onPress={() => setFilter({ statuses: toggle(chosen.statuses, status) })}
            >
              {`${status} ${counts[status]}`}
            </Button>
          ))}
        </Box>
        {// mobile draws no Select: the forge filter stays out there
        }
        {'Select' in elements && (
          <elements.Select
            key="forge"
            options={[
              { value: 'all', label: 'All forges' },
              { value: 'github', label: 'GitHub' },
              { value: 'forgejo', label: 'Forgejo' },
            ]}
            value={chosen.forges.length === 1 ? chosen.forges[0] : 'all'}
            onSelect={(value: string) => setFilter({ forges: value === 'all' ? [] : [value as Forge] })}
          />
        )}
        </Box>
        )}
        {isSelecting && (
          <Box key="select-bar" flexDirection="column">
            <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
              <Text dimColor>{picked.length < 2 ? 'Check two or more rows' : `${picked.length} selected`}</Text>
              {picked.length >= 2 && BULK_ACTIONS.map(action => {
                const targets = getBulkTargets(action, picked)

                return targets.length > 0 && (
                  <Button key={`bulk-${action}`} variant="secondary" onPress={() => void runBulk($, action, targets)}>
                    {`${ACTION_LABEL[action]} · ${targets.length}`}
                  </Button>
                )
              })}
              {checked.size > 0 && <Button key="bulk-clear" plain onPress={() => void update($, selected, () => [])}>Clear</Button>}
            </Box>
            {bulkState.text !== '' && (
              <Text color={bulkState.isFailed ? 'red' : undefined} dimColor={!bulkState.isFailed}>{bulkState.text}</Text>
            )}
          </Box>
        )}
        {state.errors.map(error => (
          <Text color="red" wrap="truncate-end">{error}</Text>
        ))}
        <Box flexDirection="column">
          {shown.slice(0, MAX_ROWS).map(item => (
            // One line per item; a click on its title opens the details and actions, kept open while it merges.
            // A rounded card on desktop, with no gap between cards: its border already costs a cell above and below.
            // The terminal would spend those two lines per row too, so it draws none.
            <Box
              key={itemKey(item)}
              flexDirection="column"
              {...card}
            >
              <Box flexDirection="row" columnGap={1}>
                {isSelecting && (
                  <Button key={`pick:${itemKey(item)}`} plain onPress={() => void update($, selected, now => toggle(now, itemKey(item)))}>
                    {checked.has(itemKey(item)) ? '☑' : '☐'}
                  </Button>
                )}
                <Text color={STATUS_COLOR[item.status]}>●</Text>
                <Text dimColor size="footnote">{`${item.repo.split('/').pop()}#${item.number}`}</Text>
                <Box flexGrow={1} flexShrink={1} minWidth={0}>
                  <Button
                    key={`row:${itemKey(item)}`}
                    plain
                    onPress={() => void update($, expanded, now => (now === itemKey(item) ? '' : itemKey(item)))}
                  >
                    <Text wrap="truncate-end" bold={open === itemKey(item)}>{item.title}</Text>
                  </Button>
                </Box>
                <Text dimColor>{getAge(item.updatedAt, now)}</Text>
              </Box>
              <Box
                flexDirection="column"
                paddingLeft={2}
                display={open === itemKey(item) || merge.key === itemKey(item) || assign.key === itemKey(item) ? 'flex' : 'none'}
              >
              <Text><Link href={item.url}>{item.title}</Link></Text>
              <Text dimColor wrap="truncate-end">
                {`${item.status} ·${FORGE_LABEL[item.forge]} ${item.repo} · ${item.kind} · ${item.assignees.join(', ') || 'unassigned'}`}
              </Text>
              <Box flexDirection="row" columnGap={2}>
                {getActions(item).map(action => (
                  <Button
                    key={`${action}:${itemKey(item)}`}
                    plain
                    onPress={() => void (
                      action === 'merge' ? startMerge($, item) : action === 'assign' ? assignItem($, item) : runAction($, action, item)
                    )}
                  >
                    {ACTION_LABEL[action]}
                  </Button>
                ))}
                {item.roles.includes('following') && (
                  <Button key={`unfollow:${itemKey(item)}`} plain onPress={() => void unfollowItem($, item)}>Unfollow</Button>
                )}
              </Box>
              {assign.key === itemKey(item) && (
                <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
                  <Text color={assign.phase === 'failed' ? 'red' : undefined} dimColor={assign.phase !== 'failed'}>{assign.text}</Text>
                  {assign.phase === 'failed' && (
                    <Button key={`assign-dismiss:${itemKey(item)}`} plain onPress={() => void update($, assigning, () => NO_ASSIGN)}>Dismiss</Button>
                  )}
                </Box>
              )}
              {merge.key === itemKey(item) && (
                <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
                  <Text color={merge.phase === 'failed' ? 'red' : undefined} dimColor={merge.phase !== 'failed'}>{merge.text}</Text>
                  {merge.phase === 'confirm' && merge.methods.map(method => (
                    <Button
                      key={`merge-${method}:${itemKey(item)}`}
                      variant={method === merge.preferred ? 'primary' : 'secondary'}
                      onPress={() => void confirmMerge($, item, method)}
                    >
                      {METHOD_LABEL[method]}
                    </Button>
                  ))}
                  {merge.phase !== 'running' && (
                    <Button key={`merge-cancel:${itemKey(item)}`} plain onPress={() => void update($, merging, () => NO_MERGE)}>
                      {merge.phase === 'failed' ? 'Dismiss' : 'Cancel'}
                    </Button>
                  )}
                </Box>
              )}
              </Box>
            </Box>
          ))}
        </Box>
      </Box>
    )
  })
}
