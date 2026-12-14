import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import { getActions } from '../hooks/actions'
import { getAssignBlocker } from '../hooks/assign'
import type { ForgejoIssue } from '../hooks/forgejo'
import type { GithubNode } from '../hooks/github'
import type { Item } from '../hooks/model'

type Engine = Parameters<TestBody>[0]
type On = Parameters<TestBody>[1]

const ISSUE: Item = {
  forge: 'forgejo', repo: 'acme/app', number: 7, kind: 'issue', title: 'Fix it', url: 'https://hub.genro.com/acme/app/issues/7',
  updatedAt: '2026-10-29T10:00:00Z', author: 'me', assignees: [], isDraft: false,
  reviewDecision: 'none', requestedReviewers: [], isMergeable: false, isCiGreen: false,
  hasCommits: false, hasLinkedPr: false, mentionUrl: '', roles: ['author'], status: 'tobeassigned',
}

test('an issue nobody holds offers Assign to me first; an assigned one does not', async () => {
  expect(getActions(ISSUE)).toEqual(['assign', 'solve', 'update', 'nudge'])
  expect(getActions({ ...ISSUE, assignees: ['me'], status: 'todo' })).toEqual(['solve', 'update', 'nudge'])
})

test('the assignment stops when the issue was closed or taken since the refresh', async () => {
  expect(getAssignBlocker({ me: 'me', isOpen: true, assignees: [] })).toBeUndefined()
  expect(getAssignBlocker({ me: 'me', isOpen: false, assignees: [] })).toBe('it is no longer open')
  expect(getAssignBlocker({ me: 'me', isOpen: true, assignees: ['bob'] })).toBe('it is assigned to bob now')
})

const ran = (stdout: string, exitCode = 0, stderr = '') => ({
  value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false },
})
const reply = (body: unknown, status = 200) => ({ value: { status, ok: status === 200, headers: {}, text: JSON.stringify(body) } })

// Forgejo acme/app with issue #7 created by me and assigned to nobody until the PATCH; `fresh` is the
// issue as read right before the assignment, and may change after the refresh.
function mockForgejo(on: On) {
  const patches: unknown[] = []
  const fresh: { state: string; assignees: { login: string }[] | null } = { state: 'open', assignees: null }
  const issue: ForgejoIssue = {
    number: 7, title: 'Fix it', html_url: ISSUE.url, updated_at: ISSUE.updatedAt, user: { login: 'me' },
    assignees: null, repository: { full_name: 'acme/app' }, pull_request: null,
  }
  mock.store(on)
  mock.clock(on)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('env.get', () => ({ value: '/h' }))
  on('fs.read', () => ({ value: JSON.stringify({ hosts: { 'hub.genro.com': { token: 't' } } }) }))
  on('fs.write', () => ({ value: undefined }))
  on('process.run', () => ran('', 1, 'gh: offline'))
  on('http.fetch', (_, e) => {
    if (e.init?.method === 'PATCH' && e.url.endsWith('/repos/acme/app/issues/7')) {
      patches.push(JSON.parse(String(e.init.body)))
      issue.assignees = [{ login: 'me' }]
      fresh.assignees = issue.assignees
      return reply({})
    }
    if (e.url.endsWith('/user')) return reply({ login: 'me' })
    if (e.url.includes('/repos/issues/search')) return reply(e.url.includes('type=issues&created=true') ? [issue] : [])
    if (e.url.endsWith('/repos/acme/app/issues/7')) return reply(fresh)
    return reply([])
  })

  return { patches, fresh }
}

// The pane open on the To assign view, refreshed once.
async function openToAssign($: Engine) {
  await $.command.run({
    command: 'forge-desk', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 },
  })
  const ui = await $.ui.mount({
    plugin: 'forge-desk', component: 'Pane', requestId: 'forge-desk', surface: 'desktop',
    props: { title: 'Forge desk', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
  })
  // The pane opens on the sessions: the issues and PRs are the other page.
  await ui.press({ key: 'switch' })
  await ui.press({ key: 'view-unassigned' })

  return ui
}

test('Assign to me on Forgejo assigns the issue with no session and moves it out of To assign', async ($, on) => {
  const { patches } = mockForgejo(on)
  const toasts: string[] = []
  const prompts: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('prompt.submit', (_, e) => {
    prompts.push(e.text)
    return { text: e.text }
  })
  const ui = await openToAssign($)

  await ui.press({ key: 'assign:forgejo:acme/app#7' })
  expect(patches).toEqual([{ assignees: ['me'] }])
  expect(toasts).toEqual(['Assigned acme/app#7 to me'])
  expect(prompts).toEqual([])
  expect(await ui.find({ type: 'Button', key: 'assign:forgejo:acme/app#7' })).toBeUndefined()
  await ui.unmount()
})

test('an issue someone took since the refresh is not assigned; Dismiss clears the row', async ($, on) => {
  const { patches, fresh } = mockForgejo(on)
  const ui = await openToAssign($)

  fresh.assignees = [{ login: 'bob' }]
  await ui.press({ key: 'assign:forgejo:acme/app#7' })
  expect((await ui.find({ type: 'Text', text: /^Not assigned/ }))?.text).toBe('Not assigned: it is assigned to bob now')
  expect(patches).toEqual([])
  await ui.press({ key: 'assign-dismiss:forgejo:acme/app#7' })
  expect(await ui.find({ type: 'Text', text: /^Not assigned/ })).toBeUndefined()
  await ui.unmount()
})

const githubIssue = (): GithubNode => ({
  __typename: 'Issue', number: 7, title: 'Fix it', url: 'https://github.com/acme/web/issues/7', updatedAt: ISSUE.updatedAt,
  repository: { nameWithOwner: 'acme/web' }, author: { login: 'me' }, assignees: { nodes: [] }, timelineItems: { nodes: [] },
})

test('on GitHub the assignment runs gh issue edit on the repo, after reading the issue again', async ($, on) => {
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
    if (argv[1] === 'issue') return ran('')
    if (argv.some(arg => arg.includes('issue(number: $number)'))) {
      return ran(JSON.stringify({ data: { viewer: { login: 'me' }, repository: { issue: { state: 'OPEN', assignees: { nodes: [] } } } } }))
    }
    return ran(JSON.stringify({ data: { viewer: { login: 'me' }, created: { issueCount: 1, nodes: [githubIssue()] } } }))
  })
  const ui = await openToAssign($)

  await ui.press({ key: 'assign:github:acme/web#7' })
  expect(runs.filter(argv => argv[1] === 'issue')).toEqual([['gh', 'issue', 'edit', '7', '-R', 'acme/web', '--add-assignee', 'me']])
  await ui.unmount()
})
