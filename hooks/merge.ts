import type { EngineInterface } from 'claude-code'

import { reviewOf as githubReview } from './github'
import type { GithubNode } from './github'
import { getJson, HOST, readToken, reviewOf as forgejoReview } from './forgejo'
import type { ForgejoPull, ForgejoReview } from './forgejo'
import type { Item, MergeMethod, ReviewState } from './model'
import { getStatus } from './status'

export const METHOD_LABEL: Record<MergeMethod, string> = { merge: 'Merge commit', squash: 'Squash', rebase: 'Rebase' }

// What the forge says right before the merge. `sha` is the head the check saw: the merge is refused
// if the PR moved since. `preferred` is the repo's default style, '' when the forge names none.
export type MergeCheck =
  | { isReady: true; methods: MergeMethod[]; preferred: MergeMethod | ''; sha: string; deleteBranch: boolean }
  | { isReady: false; reason: string }

// The PR as read again: open, draft, head, review state.
type Fresh = ReviewState & { isOpen: boolean; isDraft: boolean; sha: string; me: string }

const allowed = (flags: [boolean, MergeMethod][]): MergeMethod[] => flags.filter(([on]) => on).map(([, method]) => method)

/** Why `fresh` is no longer ready to merge at `now`; undefined when it still is, by the desk's own rule. */
export function getBlocker(item: Item, fresh: Fresh, now: number): string | undefined {
  if (!fresh.isOpen) return 'it is no longer open'
  const status = getStatus({ ...item, ...fresh }, fresh.me, now)
  if (status === 'ready') return undefined
  if (fresh.isDraft) return 'it is back in draft'
  if (!fresh.isMergeable) return 'it has conflicts'
  if (!fresh.isCiGreen) return 'CI is not green'
  if (fresh.reviewDecision === 'changes') return 'changes were requested'

  return `it is ${status} now`
}

const GITHUB_CHECK = `query($owner: String!, $name: String!, $number: Int!) { viewer { login }
  repository(owner: $owner, name: $name) { mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed deleteBranchOnMerge
    pullRequest(number: $number) { __typename state isDraft reviewDecision mergeable headRefOid
      reviewRequests(first: 10) { nodes { requestedReviewer { ... on User { login } ... on Team { slug } } } }
      commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } } } }`

export type GithubCheck = {
  data?: {
    viewer: { login: string }
    repository: {
      mergeCommitAllowed: boolean
      squashMergeAllowed: boolean
      rebaseMergeAllowed: boolean
      deleteBranchOnMerge: boolean
      pullRequest: (GithubNode & { headRefOid: string }) | null
    } | null
  }
  errors?: { message: string }[]
}

async function runGh($: EngineInterface, argv: string[]): Promise<string> {
  const { exitCode, stdout, stderr } = await $.process.run(['gh', ...argv], { timeoutMs: 60000 })
  if (exitCode !== 0) throw new Error(stderr.trim().split('\n')[0] || `gh exited with ${exitCode}`)

  return stdout
}

/** What the GitHub check query answered about `item`, judged at `now`. */
export function toGithubCheck(answer: GithubCheck, item: Item, now: number): MergeCheck {
  const repo = answer.data?.repository
  const pull = repo?.pullRequest
  if (!answer.data || !repo || !pull) return { isReady: false, reason: answer.errors?.[0]?.message ?? 'the PR was not found' }
  const fresh: Fresh = {
    ...githubReview(pull), isOpen: pull.state === 'OPEN', isDraft: pull.isDraft ?? false, sha: pull.headRefOid, me: answer.data.viewer.login,
  }
  const reason = getBlocker(item, fresh, now)
  if (reason) return { isReady: false, reason }
  const methods = allowed([[repo.mergeCommitAllowed, 'merge'], [repo.squashMergeAllowed, 'squash'], [repo.rebaseMergeAllowed, 'rebase']])

  return { isReady: true, methods, preferred: methods.length === 1 ? methods[0]! : '', sha: fresh.sha, deleteBranch: repo.deleteBranchOnMerge }
}

async function checkGithub($: EngineInterface, item: Item): Promise<MergeCheck> {
  const [owner = '', name = ''] = item.repo.split('/')
  const answer = JSON.parse(await runGh($, [
    'api', 'graphql', '-f', `query=${GITHUB_CHECK}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${item.number}`,
  ])) as GithubCheck

  return toGithubCheck(answer, item, await $.clock.now())
}

export type ForgejoRepo = {
  default_merge_style: string
  default_delete_branch_after_merge: boolean
  allow_merge_commits: boolean
  allow_squash_merge: boolean
  allow_rebase: boolean
}
export type ForgejoPullState = ForgejoPull & { state: string; draft?: boolean }
// What the Forgejo API answered about a PR and its repository: `ciState` is the head commit's status.
export type ForgejoRead = { me: string; repo: ForgejoRepo; pull: ForgejoPullState; reviews: ForgejoReview[] | null; ciState: string }

/** What the Forgejo API answered about `item`, judged at `now`. */
export function toForgejoCheck({ me, repo, pull, reviews, ciState }: ForgejoRead, item: Item, now: number): MergeCheck {
  const fresh: Fresh = {
    ...forgejoReview(pull, reviews, ciState), isOpen: pull.state === 'open', isDraft: pull.draft ?? false, sha: pull.head.sha, me,
  }
  const reason = getBlocker(item, fresh, now)
  if (reason) return { isReady: false, reason }
  const methods = allowed([[repo.allow_merge_commits, 'merge'], [repo.allow_squash_merge, 'squash'], [repo.allow_rebase, 'rebase']])
  const preferred = methods.find(method => method === repo.default_merge_style) ?? ''

  return { isReady: true, methods, preferred, sha: fresh.sha, deleteBranch: repo.default_delete_branch_after_merge }
}

async function checkForgejo($: EngineInterface, item: Item): Promise<MergeCheck> {
  const token = await readToken($)
  if (!token) return { isReady: false, reason: `no ${HOST} token: run fj auth login` }
  const path = `/repos/${item.repo}/pulls/${item.number}`
  const [me, repo, pull, reviews] = await Promise.all([
    getJson<{ login: string }>($, token, '/user'),
    getJson<ForgejoRepo>($, token, `/repos/${item.repo}`),
    getJson<ForgejoPullState>($, token, path),
    getJson<ForgejoReview[] | null>($, token, `${path}/reviews?limit=100`),
  ])
  const status = await getJson<{ state: string }>($, token, `/repos/${item.repo}/commits/${pull.head.sha}/status`)

  return toForgejoCheck({ me: me.login, repo, pull, reviews, ciState: status.state }, item, await $.clock.now())
}

/** Reads the PR and its repository again: whether it is still ready, and the merge styles the repo allows. */
export async function checkMerge($: EngineInterface, item: Item): Promise<MergeCheck> {
  try {
    const check = await (item.forge === 'github' ? checkGithub($, item) : checkForgejo($, item))

    return check.isReady && check.methods.length === 0 ? { isReady: false, reason: 'the repository allows no merge style' } : check
  } catch (error) {
    return { isReady: false, reason: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Merges `item` with `method`, only if its head is still the one `check` saw; the branch is deleted
 * when the repository asks for it. Throws with the forge's answer when the merge is refused.
 */
export async function mergePr(
  $: EngineInterface, item: Item, method: MergeMethod, check: { sha: string; deleteBranch: boolean },
): Promise<void> {
  if (item.forge === 'github') {
    // GitHub deletes the branch itself when the repository asks; `gh -d` would touch the local checkout too.
    await runGh($, ['pr', 'merge', String(item.number), '-R', item.repo, `--${method}`, '--match-head-commit', check.sha])

    return
  }
  const token = await readToken($)
  if (!token) throw new Error(`no ${HOST} token: run fj auth login`)
  const res = await $.http.fetch(`https://${HOST}/api/v1/repos/${item.repo}/pulls/${item.number}/merge`, {
    method: 'POST',
    headers: { Authorization: `token ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ Do: method, head_commit_id: check.sha, delete_branch_after_merge: check.deleteBranch }),
  })
  if (res.ok) return
  let message = ''
  try {
    message = (JSON.parse(res.text) as { message?: string }).message ?? ''
  } catch {
    message = res.text.trim()
  }
  throw new Error(`HTTP ${res.status}${message ? `: ${message}` : ''}`)
}
