import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import type { ForgejoIssue } from '../hooks/forgejo'
import type { GithubNode } from '../hooks/github'
import { toForgejoCheck, toGithubCheck } from '../hooks/merge'
import type { ForgejoRead, GithubCheck } from '../hooks/merge'
import type { Item } from '../hooks/model'

type Engine = Parameters<TestBody>[0]
type On = Parameters<TestBody>[1]

const NOW = Date.parse('2026-10-30T10:00:00Z')
const PR: Item = {
  forge: 'forgejo', repo: 'acme/app', number: 12, kind: 'pr', title: 'Add it', url: 'https://hub.genro.com/acme/app/pulls/12',
  updatedAt: '2026-10-29T10:00:00Z', author: 'me', assignees: ['me'], isDraft: false,
  reviewDecision: 'approved', requestedReviewers: [], isMergeable: true, isCiGreen: true,
  hasCommits: false, hasLinkedPr: false, mentionUrl: '', roles: ['assignee', 'author'], status: 'ready',
}

const FORGEJO: ForgejoRead = {
  me: 'me',
  repo: { default_merge_style: 'squash', default_delete_branch_after_merge: true, allow_merge_commits: true, allow_squash_merge: true, allow_rebase: false },
  pull: { mergeable: true, head: { sha: 'abc' }, requested_reviewers: [], requested_reviewers_teams: [], state: 'open', draft: false },
  reviews: [{ user: { login: 'bob' }, state: 'APPROVED', dismissed: false }],
  ciState: 'success',
}

test('a Forgejo PR still ready offers the allowed styles, the repo default preferred', async () => {
  expect(toForgejoCheck(FORGEJO, PR, NOW)).toEqual({ isReady: true, methods: ['merge', 'squash'], preferred: 'squash', sha: 'abc', deleteBranch: true })
})

test('a PR that changed since the refresh is not merged, and the check says why', async () => {
  const pull = FORGEJO.pull
  expect(toForgejoCheck({ ...FORGEJO, pull: { ...pull, mergeable: false } }, PR, NOW)).toEqual({ isReady: false, reason: 'it has conflicts' })
  expect(toForgejoCheck({ ...FORGEJO, pull: { ...pull, state: 'closed' } }, PR, NOW)).toEqual({ isReady: false, reason: 'it is no longer open' })
  expect(toForgejoCheck({ ...FORGEJO, pull: { ...pull, draft: true } }, PR, NOW)).toEqual({ isReady: false, reason: 'it is back in draft' })
  expect(toForgejoCheck({ ...FORGEJO, ciState: 'failure' }, PR, NOW)).toEqual({ isReady: false, reason: 'CI is not green' })
  const changes = [...(FORGEJO.reviews ?? []), { user: { login: 'eve' }, state: 'REQUEST_CHANGES', dismissed: false }]
  expect(toForgejoCheck({ ...FORGEJO, reviews: changes }, PR, NOW)).toEqual({ isReady: false, reason: 'changes were requested' })
})

const GITHUB_PR: Item = { ...PR, forge: 'github', repo: 'acme/web', url: 'https://github.com/acme/web/pull/12' }

const githubNode = (): GithubNode & { headRefOid: string } => ({
  __typename: 'PullRequest', number: 12, title: 'Add it', url: GITHUB_PR.url, updatedAt: GITHUB_PR.updatedAt,
  repository: { nameWithOwner: 'acme/web' }, author: { login: 'me' }, assignees: { nodes: [{ login: 'me' }] },
  state: 'OPEN', isDraft: false, reviewDecision: 'APPROVED', mergeable: 'MERGEABLE', headRefOid: 'def',
  reviewRequests: { nodes: [] }, commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
})

const githubCheck = (allowed: [boolean, boolean, boolean]): GithubCheck => ({
  data: {
    viewer: { login: 'me' },
    repository: {
      mergeCommitAllowed: allowed[0], squashMergeAllowed: allowed[1], rebaseMergeAllowed: allowed[2], deleteBranchOnMerge: true,
      pullRequest: githubNode(),
    },
  },
})

test('on GitHub the only allowed style is preferred, several leave the choice to me', async () => {
  expect(toGithubCheck(githubCheck([false, true, false]), GITHUB_PR, NOW))
    .toEqual({ isReady: true, methods: ['squash'], preferred: 'squash', sha: 'def', deleteBranch: true })
  expect(toGithubCheck(githubCheck([true, true, true]), GITHUB_PR, NOW))
    .toEqual({ isReady: true, methods: ['merge', 'squash', 'rebase'], preferred: '', sha: 'def', deleteBranch: true })
  expect(toGithubCheck({ errors: [{ message: 'Could not resolve' }] }, GITHUB_PR, NOW)).toEqual({ isReady: false, reason: 'Could not resolve' })
})

const ran = (stdout: string, exitCode = 0, stderr = '') => ({
  value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false },
})
const reply = (body: unknown, status = 200) => ({ value: { status, ok: status === 200, headers: {}, text: JSON.stringify(body) } })

// Forgejo acme/app with PR #12 assigned to me, approved and green; `pull` is the PR as read, and may change later.
// The merge answers `mergeStatus`; a PR merged leaves the searches.
function mockForgejo(on: On, mergeStatus = 200) {
  const posts: unknown[] = []
  const pull: Record<string, unknown> = { ...FORGEJO.pull }
  let isMerged = false
  const pr: ForgejoIssue = {
    number: 12, title: 'Add it', html_url: PR.url, updated_at: PR.updatedAt, user: { login: 'me' },
    assignees: [{ login: 'me' }], repository: { full_name: 'acme/app' }, pull_request: { draft: false },
  }
  mock.store(on)
  mock.clock(on)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('env.get', () => ({ value: '/h' }))
  on('fs.read', () => ({ value: JSON.stringify({ hosts: { 'hub.genro.com': { token: 't' } } }) }))
  on('fs.write', () => ({ value: undefined }))
  on('http.fetch', (_, e) => {
    if (e.init?.method === 'POST' && e.url.endsWith('/pulls/12/merge')) {
      posts.push(JSON.parse(String(e.init.body)))
      isMerged = mergeStatus === 200
      return reply(isMerged ? '' : { message: 'head moved' }, mergeStatus)
    }
    if (e.url.endsWith('/user')) return reply({ login: 'me' })
    if (e.url.includes('/repos/issues/search')) return reply(!isMerged && e.url.includes('type=pulls&assigned=true') ? [pr] : [])
    if (e.url.endsWith('/repos/acme/app')) return reply(FORGEJO.repo)
    if (e.url.includes('/pulls/12/reviews')) return reply(FORGEJO.reviews)
    if (e.url.endsWith('/pulls/12')) return reply(pull)
    if (e.url.includes('/commits/abc/status')) return reply({ state: 'success' })
    return reply([])
  })

  return { posts, pull }
}

// The pane open on the desk the mocks serve, refreshed once.
async function openDesk($: Engine) {
  await $.command.run({
    command: 'forge-desk', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 },
  })

  const ui = await $.ui.mount({
    plugin: 'forge-desk', component: 'Pane', requestId: 'forge-desk', surface: 'desktop',
    props: { title: 'Forge desk', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
  })
  // The pane opens on the sessions: the issues and PRs are the other page.
  await ui.press({ key: 'switch' })

  return ui
}

test('Merge on a ready row checks, offers the styles, merges on the pick and drops the row', async ($, on) => {
  const { posts } = mockForgejo(on)
  const toasts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('process.run', () => ran('', 1, 'gh: offline'))
  const ui = await openDesk($)

  await ui.press({ key: 'merge:forgejo:acme/app#12' })
  expect((await ui.find({ type: 'Text', text: 'Merge with:' }))?.text).toBe('Merge with:')
  const styles = (await ui.findAll({ type: 'Button', text: /^(Merge commit|Squash|Rebase)$/ })).map(one => one.text)
  expect(styles).toEqual(['Merge commit', 'Squash'])
  expect(posts).toEqual([])

  await ui.press({ key: 'merge-squash:forgejo:acme/app#12' })
  expect(posts).toEqual([{ Do: 'squash', head_commit_id: 'abc', delete_branch_after_merge: true }])
  expect(toasts).toEqual(['Merged acme/app#12'])
  expect((await ui.findAll({ type: 'Link' })).length).toBe(0)
  await ui.unmount()
})

test('a PR found changed at the check merges nothing; Dismiss clears the row', async ($, on) => {
  const { posts, pull } = mockForgejo(on)
  on('process.run', () => ran('', 1, 'gh: offline'))
  const ui = await openDesk($)

  // The list was read while it was ready; the check finds the conflict.
  pull.mergeable = false
  await ui.press({ key: 'merge:forgejo:acme/app#12' })
  expect((await ui.find({ type: 'Text', text: /^Not merged/ }))?.text).toBe('Not merged: it has conflicts')
  expect(await ui.find({ type: 'Button', text: 'Squash' })).toBeUndefined()
  await ui.press({ key: 'merge-cancel:forgejo:acme/app#12' })
  expect(await ui.find({ type: 'Text', text: /^Not merged/ })).toBeUndefined()
  expect(posts).toEqual([])
  await ui.unmount()
})

test('a merge the forge refuses keeps the row and shows its answer', async ($, on) => {
  mockForgejo(on, 409)
  on('process.run', () => ran('', 1, 'gh: offline'))
  const ui = await openDesk($)

  await ui.press({ key: 'merge:forgejo:acme/app#12' })
  await ui.press({ key: 'merge-merge:forgejo:acme/app#12' })
  expect((await ui.find({ type: 'Text', text: /^Not merged/ }))?.text).toBe('Not merged: HTTP 409: head moved')
  expect((await ui.findAll({ type: 'Link' })).length).toBe(1)
  await ui.unmount()
})

test('on GitHub the merge runs gh on the repo, pinned to the head the check saw', async ($, on) => {
  const runs: string[][] = []
  mock.store(on)
  mock.clock(on)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('env.get', () => ({ value: '/h' }))
  on('fs.read', () => ({ value: '{}' }))
  on('fs.write', () => ({ value: undefined }))
  on('http.fetch', () => reply([]))
  on('ui.toast', () => ({ value: undefined }))
  on('process.run', (_, e) => {
    const argv = [...e.argv]
    runs.push(argv)
    if (argv[0] !== 'gh') return ran('', 1)
    if (argv[1] === 'pr') return ran('')
    if (argv.some(arg => arg.includes('mergeCommitAllowed'))) return ran(JSON.stringify(githubCheck([true, true, true])))
    return ran(JSON.stringify({ data: { viewer: { login: 'me' }, prAssigned: { issueCount: 1, nodes: [githubNode()] } } }))
  })
  const ui = await openDesk($)

  await ui.press({ key: 'merge:github:acme/web#12' })
  expect((await ui.findAll({ type: 'Button', text: /^(Merge commit|Squash|Rebase)$/ })).map(one => one.text))
    .toEqual(['Merge commit', 'Squash', 'Rebase'])
  await ui.press({ key: 'merge-rebase:github:acme/web#12' })
  expect(runs.filter(argv => argv[1] === 'pr')).toEqual([['gh', 'pr', 'merge', '12', '-R', 'acme/web', '--rebase', '--match-head-commit', 'def']])
  await ui.unmount()
})
