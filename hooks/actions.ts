import type { EngineInterface } from 'claude-code'

import { findCheckout } from './checkouts'
import type { Item } from './model'

export type Action = 'assign' | 'solve' | 'review' | 'work' | 'discuss' | 'merge' | 'update' | 'nudge'

export const ACTION_LABEL: Record<Action, string> = {
  assign: 'Assign to me',
  solve: 'Solve',
  review: 'Review',
  work: 'Work on it',
  discuss: 'Discuss',
  merge: 'Merge',
  update: 'Get an update',
  nudge: 'Nudge',
}

type CodeAction = 'solve' | 'review' | 'work'

// The actions that work on the code, so they cannot run without a local checkout.
const isCodeAction = (action: Action): action is CodeAction =>
  action === 'solve' || action === 'review' || action === 'work'

// What a code action asks of the session started in the local checkout.
const SESSION_TASK: Record<CodeAction, (item: Item) => string> = {
  solve: item =>
    `resolve issue ${item.url}, beginning with the assignment check of my workflow rules`,
  review: item =>
    `review PR ${item.url} and report the findings to me (on GitHub with the code-review skill on the PR ` +
    'number, on Forgejo from the diff the API returns); post no review comment without my explicit OK in chat',
  work: item =>
    `carry PR ${item.url} forward: read the review comments and CI state, then address them`,
}

const FORGE_TOOLS = 'Use gh for github.com and the Forgejo API with the fj token for hub.genro.com.'

/**
 * The actions a row offers: a ready PR only Merge, a stalled item only Get an update and Nudge,
 * an unanswered mention Discuss, then the main action when the item is mine beyond the mention;
 * otherwise Solve on issues, Review on others' PRs, Work on it on mine. An issue nobody holds
 * offers Assign to me first.
 */
export function getActions(item: Item): Action[] {
  if (item.status === 'ready') return ['merge']
  if (item.status === 'stalled') return ['update', 'nudge']
  const main: Action = item.kind === 'issue' ? 'solve' : item.roles.includes('author') ? 'work' : 'review'
  if (item.status === 'mentioned') return item.roles.some(role => role !== 'mentioned') ? ['discuss', main] : ['discuss']

  const rest: Action[] = [main, 'update', 'nudge']

  return item.status === 'tobeassigned' ? ['assign', ...rest] : rest
}

// Opens the line describing the click; on a session link's second line, it marks the first as the title.
const MARKER = '[forge-desk]'

const TITLE_VERB: Record<Action, string> = {
  assign: 'Assign', solve: 'Work on', work: 'Work on', review: 'Review', discuss: 'Discuss', merge: 'Merge', update: 'Update', nudge: 'Nudge',
}

// What one click works on: one item, or several of one repository picked with Select.
export type Target = Item | Item[]

const listOf = (target: Target): Item[] => [target].flat()

const KIND_LABEL: Record<Item['kind'], string> = { issue: 'issue', pr: 'PR' }

/**
 * The name of the session `action` opens on `target`, the repo without its owner: `Review PR app#12`,
 * or `Work on 5 issues app` on several.
 */
export function getSessionTitle(action: Action, target: Target): string {
  const [first, ...rest] = listOf(target) as [Item, ...Item[]]
  const repo = first.repo.split('/').pop()

  return rest.length === 0
    ? `${TITLE_VERB[action]} ${KIND_LABEL[first.kind]} ${repo}#${first.number}`
    : `${TITLE_VERB[action]} ${rest.length + 1} ${KIND_LABEL[first.kind]}s ${repo}`
}

/** The title a session link's prompt carries on its first line; undefined for any other prompt. */
export function getPromptTitle(prompt: string): string | undefined {
  const [first, second] = prompt.split('\n', 2)

  return second?.startsWith(MARKER) ? first : undefined
}

/**
 * The issue or PR a session link's prompt was clicked on, as `owner/repo` and its number;
 * undefined for any other prompt.
 */
export function getPromptItem(prompt: string): { repo: string; number: number } | undefined {
  const second = prompt.split('\n', 2)[1] ?? ''
  if (!second.startsWith(MARKER)) return undefined
  const match = /^ I clicked "[^"]*" on (?:issue|pr) ([\w.-]+\/[\w.-]+)#(\d+) /.exec(second.slice(MARKER.length))

  return match ? { repo: match[1]!, number: Number(match[2]) } : undefined
}

const facts = (item: Item): string =>
  `"${item.title}" (${item.url}), status ${item.status}, assignees: ${item.assignees.join(', ') || 'none'}`

// One item on one line; several as a list under it, which `getPromptItem` does not read as one item.
function describe(target: Target, action: Action): string {
  const [first, ...rest] = listOf(target) as [Item, ...Item[]]
  const clicked = `${MARKER} I clicked "${ACTION_LABEL[action]}" on`
  if (rest.length === 0) return `${clicked} ${first.kind} ${first.repo}#${first.number} ${facts(first)}.`

  return (
    `${clicked} ${rest.length + 1} ${KIND_LABEL[first.kind]}s of ${first.repo} at once:\n` +
    [first, ...rest].map(item => `- #${item.number} ${facts(item)}`).join('\n')
  )
}

// Solve on several issues: the branch layout is mine to pick, the work goes to subagents.
const SOLVE_MANY = (count: number): string =>
  `Task: resolve these ${count} issues, beginning with the assignment check of my workflow rules on each. ` +
  'Before creating any branch, ask me in one question whether to work on them on a single branch with one PR, ' +
  'or on a branch and a PR per issue, and whether in worktrees or plain branches. Then hand each issue to a ' +
  'subagent of its own and keep the coordination in this session: subagents run at the same time only when each ' +
  'has a worktree of its own (Agent isolation "worktree"), otherwise one after another. End with one report: ' +
  `per issue, its branch, its PR and where it stands. ${FORGE_TOOLS}`

// Merge on several PRs: each one checked again right before its merge, since an earlier one may conflict it.
const MERGE_MANY = (count: number): string =>
  `This click is my go-ahead to merge these ${count} PRs. Merge them one at a time; right before each, check it ` +
  'is still approved, with CI green and no conflicts, since an earlier merge may have changed that: skip any that ' +
  'is not and go on with the next. Merge with gh pr merge on github.com or fj pr merge on hub.genro.com, in the ' +
  "merge style the repository's CLAUDE.md asks for; if it names none, ask me once for all of them. Merge nothing " +
  'else. End with a report: merged, and skipped with the reason.'

/** What `action` asks of Claude, past the lines describing the click; on several items, Solve or Merge. */
function getTask(action: Action, target: Target): string {
  const [item, ...rest] = listOf(target) as [Item, ...Item[]]
  if (rest.length > 0) return action === 'merge' ? MERGE_MANY(rest.length + 1) : SOLVE_MANY(rest.length + 1)
  if (isCodeAction(action)) return `Task: ${SESSION_TASK[action](item)}. ${FORGE_TOOLS}`
  if (action === 'merge') {
    return (
      'This click is my go-ahead to merge it. First check it is still approved, with CI green and no conflicts: ' +
      'if anything changed, stop and tell me. Otherwise merge it with gh pr merge on github.com or fj pr merge ' +
      "on hub.genro.com, in the merge style the repository's CLAUDE.md asks for; if it names none, ask me. " +
      'Merge nothing else.'
    )
  }
  if (action === 'assign') {
    return (
      'This click is my go-ahead to assign it to me. First check it is still open and nobody is assigned: ' +
      'if anything changed, stop and tell me. Otherwise assign it to me with gh issue edit --add-assignee @me ' +
      'on github.com or fj issue assign on hub.genro.com. Assign nothing else.'
    )
  }
  if (action === 'discuss') {
    return (
      `I was mentioned at ${item.mentionUrl || item.url} and have not answered yet. Read the thread and explain ` +
      'in a few lines what the mention asks of me and the context it needs, the code included when the question ' +
      "is about code. Then discuss it with me and draft a reply in the project's language; post it only after " +
      `my explicit OK in chat, otherwise post nothing. ${FORGE_TOOLS}`
    )
  }
  if (action === 'update') {
    return (
      'Summarize where it stands in a few lines: latest activity and comments, linked PRs and commits, ' +
      `review and CI state, who it is waiting on. Read only: post, assign or change nothing. ${FORGE_TOOLS}`
    )
  }
  const asked = item.kind === 'pr' && item.requestedReviewers.length > 0 ? 'the requested reviewers' : 'whoever it is waiting on'

  return (
    `Draft a short, polite comment asking ${asked} for news, in the project's language. ` +
    `Show me the draft and post it only after my explicit OK in chat; otherwise post nothing. ${FORGE_TOOLS}`
  )
}

const NO_CHECKOUT = (item: Item): string =>
  `No local checkout of ${item.repo} was found under ~/sviluppo. Tell me, and ask whether and where to clone it.`

/**
 * The request a click sends to Claude in this session, when the Desktop link cannot open: with a
 * `checkout`, start a child session there; without one, a code action asks to clone, the others run here.
 */
export function buildPrompt(action: Action, target: Target, checkout?: string): string {
  const head = describe(target, action)
  const [item] = listOf(target) as [Item]
  if (!checkout) return `${head}\n${isCodeAction(action) ? NO_CHECKOUT(item) : getTask(action, target)}`

  return (
    `${head}\nThis click is my go-ahead: start a child session in ${checkout} ` +
    `(start_session, initiation "user_asked", cwd "${checkout}", context "fresh", ` +
    `title "${getSessionTitle(action, target)}") with this brief:\n${getTask(action, target)}\n` +
    'Do not do the work in this session.'
  )
}

const DEEP_LINK = 'claude://code/new'

/**
 * The Claude Desktop link that opens a new session on `action`: in `checkout` when there is one,
 * Desktop asking first to adopt the folder. The prompt's first line is the session's title.
 */
export function getSessionLink(action: Action, target: Target, checkout?: string): string {
  const [item] = listOf(target) as [Item]
  const where = checkout
    ? `You run in the local checkout of ${item.repo}: follow its CLAUDE.md. Before creating a branch, ask me ` +
      'whether I want a worktree or a plain branch.'
    : NO_CHECKOUT(item)
  const q = `${getSessionTitle(action, target)}\n${describe(target, action)}\n${where}\n${getTask(action, target)}`
  const params = new URLSearchParams({ q })
  if (checkout) params.set('folder', checkout)

  return `${DEEP_LINK}?${params.toString().replaceAll('+', '%20')}`
}

/**
 * Runs `action` on `target` in a new Desktop session in the local checkout, so the project's CLAUDE.md
 * applies; without a checkout or the Desktop app, it is a request to Claude here (see `buildPrompt`).
 */
export async function runAction($: EngineInterface, action: Action, target: Target): Promise<void> {
  const [item] = listOf(target) as [Item]
  const checkout = await findCheckout($, item.forge, item.repo)
  if (checkout) {
    const { exitCode, stderr } = await $.process.run(['open', getSessionLink(action, target, checkout)])
    if (exitCode === 0) return
    $.ui.log(`forge-desk: the Claude Desktop link did not open: ${stderr}`)
  }
  await $.prompt.submit({ text: buildPrompt(action, target, checkout) })
}

// The actions the Select bar offers on several rows at once.
export type BulkAction = 'assign' | 'solve' | 'merge'
export const BULK_ACTIONS: BulkAction[] = ['assign', 'solve', 'merge']

/**
 * The selected items `action` works on: for Assign to me and Merge, those whose row offers it (issues
 * nobody holds, ready PRs); for Solve, every issue.
 */
export function getBulkTargets(action: BulkAction, selected: Item[]): Item[] {
  return selected.filter(item => (action === 'solve' ? item.kind === 'issue' : getActions(item).includes(action)))
}

/** `items` split by repository, each group in the order its items come. */
export function groupByRepo(items: Item[]): Item[][] {
  const groups = new Map<string, Item[]>()
  for (const item of items) {
    const key = `${item.forge}:${item.repo}`
    groups.set(key, [...(groups.get(key) ?? []), item])
  }

  return [...groups.values()]
}

/** Runs Solve or Merge on the selected `items`: one session per repository, on its items together. */
export async function runBulkAction($: EngineInterface, action: 'solve' | 'merge', items: Item[]): Promise<void> {
  for (const group of groupByRepo(items)) await runAction($, action, group)
}
