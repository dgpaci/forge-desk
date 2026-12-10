import type { EngineInterface } from 'claude-code'

import { followKey } from './activities'
import { repoKey } from './checkouts'
import type { CheckoutMap } from './checkouts'
import type { Followed } from './model'

// Bumped when a stored folder's fields change.
const RECENT_KEY = 'recent-folders-1'
const MAX_RECENT = 8
const NEW_SESSION = 'claude://code/new'
// A worktree is gone once its work is merged: a new session goes to the main checkout instead.
const WORKTREE = /\/\.claude\/worktrees\//

// A folder a new session can start in: a followed repository's checkout, or one a session ran in.
export type Folder = { path: string; label: string; from: 'followed' | 'recent' }

// A folder a session ran in, and when it was last seen there.
type Recent = { path: string; seenAt: number }

const baseName = (path: string): string => path.replace(/\/+$/, '').split('/').pop() || path

/** The Claude Desktop link that opens a new session in `folder`, Desktop asking first to adopt it; with none, Desktop's own choice. */
export function getFolderLink(folder?: string): string {
  return folder ? `${NEW_SESSION}?${new URLSearchParams({ folder }).toString().replaceAll('+', '%20')}` : NEW_SESSION
}

/**
 * The folders the + offers, each once: the followed repositories that have a checkout, in the order
 * they were followed, then the folders of recent sessions, the latest first.
 */
export function getFolders(followed: Followed[], checkouts: CheckoutMap, recent: Recent[]): Folder[] {
  const pinned: Folder[] = followed.flatMap(one => {
    const path = checkouts[repoKey(one.forge, one.repo)]
    return path ? [{ path, label: one.repo, from: 'followed' as const }] : []
  })
  const seen = new Set(pinned.map(one => one.path))
  const later = [...recent]
    .sort((a, b) => b.seenAt - a.seenAt)
    .filter(one => !seen.has(one.path) && seen.add(one.path))
    .map((one): Folder => ({ path: one.path, label: baseName(one.path), from: 'recent' }))

  return [...pinned, ...later]
}

/** The checkout of each followed repository, by `followKey`; a repository with none is left out. */
export function getFollowedCheckouts(followed: Followed[], checkouts: CheckoutMap): Record<string, string> {
  return Object.fromEntries(
    followed.flatMap(one => {
      const path = checkouts[repoKey(one.forge, one.repo)]
      return path ? [[followKey(one), path]] : []
    }),
  )
}

export async function readRecent($: EngineInterface): Promise<Recent[]> {
  return ((await $.store.get(RECENT_KEY)) ?? []) as Recent[]
}

/**
 * Remembers that sessions ran in `paths`, keeping the latest `MAX_RECENT`; a worktree is left out.
 * The store is written only when a folder is new or a day has passed since it was last seen.
 */
export async function noteFolders($: EngineInterface, paths: string[]): Promise<void> {
  const now = await $.clock.now()
  const list = await readRecent($)
  const fresh = [...new Set(paths)].filter(path => path && !WORKTREE.test(path))
  const stale = (path: string) => {
    const known = list.find(one => one.path === path)
    return !known || now - known.seenAt > 24 * 60 * 60 * 1000
  }
  if (!fresh.some(stale)) return
  const kept = list.filter(one => !fresh.includes(one.path))
  const next = [...fresh.map(path => ({ path, seenAt: now })), ...kept].slice(0, MAX_RECENT)
  await $.store.set(RECENT_KEY, next)
}

/** Opens a new Claude Desktop session in `folder`, or on Desktop's own pick of folder with none. */
export async function openNewSession($: EngineInterface, folder?: string): Promise<void> {
  const { exitCode, stderr } = await $.process.run(['open', getFolderLink(folder)])
  if (exitCode !== 0) $.ui.log(`forge-desk: new session not opened: ${stderr}`)
}
