import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import { buildPrompt, getBulkTargets, getPromptItem, getPromptTitle, getSessionLink, getSessionTitle, groupByRepo } from '../hooks/actions'
import type { ForgejoIssue } from '../hooks/forgejo'
import type { Item } from '../hooks/model'

type On = Parameters<TestBody>[1]

const ISSUE: Item = {
  forge: 'forgejo', repo: 'acme/app', number: 7, kind: 'issue', title: 'Fix it', url: 'https://hub.genro.com/acme/app/issues/7',
  updatedAt: '2026-10-29T10:00:00Z', author: 'me', assignees: [], isDraft: false,
  reviewDecision: 'none', requestedReviewers: [], isMergeable: false, isCiGreen: false,
  hasCommits: false, hasLinkedPr: false, mentionUrl: '', roles: ['author'], status: 'tobeassigned',
}
const issue = (number: number, extra: Partial<Item> = {}): Item => ({
  ...ISSUE, number, title: `Fix ${number}`, url: `https://hub.genro.com/acme/app/issues/${number}`, ...extra,
})
const READY_PR = issue(20, { kind: 'pr', status: 'ready', assignees: ['me'], url: 'https://hub.genro.com/acme/app/pulls/20' })
const WAITING_PR = issue(21, { kind: 'pr', status: 'waiting', assignees: ['me'] })

test('the Select bar offers each action on the rows it fits', async () => {
  const picked = [issue(7), issue(8, { assignees: ['me'], status: 'todo' }), READY_PR, WAITING_PR]
  expect(getBulkTargets('assign', picked).map(item => item.number)).toEqual([7])
  expect(getBulkTargets('solve', picked).map(item => item.number)).toEqual([7, 8])
  expect(getBulkTargets('merge', picked).map(item => item.number)).toEqual([20])
  expect(getBulkTargets('merge', [issue(7), issue(8)])).toEqual([])
})

test('several items split by repository, in the order they come', async () => {
  const other = issue(3, { repo: 'acme/web' })
  expect(groupByRepo([issue(7), other, issue(8)]).map(group => group.map(item => item.number))).toEqual([[7, 8], [3]])
  expect(groupByRepo([issue(7), issue(7, { forge: 'github' })])).toHaveLength(2)
})

test('Solve on several issues lists them and asks for the branch layout before handing them to subagents', async () => {
  const issues = [issue(7), issue(8), issue(9)]
  const q = new URL(getSessionLink('solve', issues, '/h/sviluppo/acme/app')).searchParams.get('q') ?? ''

  expect(getSessionTitle('solve', issues)).toBe('Work on 3 issues app')
  expect(getPromptTitle(q)).toBe('Work on 3 issues app')
  expect(q).toContain('on 3 issues of acme/app at once:\n- #7 "Fix 7" (https://hub.genro.com/acme/app/issues/7)')
  expect(q).toContain('- #9 "Fix 9"')
  expect(q).toContain('resolve these 3 issues')
  expect(q).toContain('single branch with one PR')
  expect(q).toContain('subagent of its own')
  // A session on several items names none of them on its row.
  expect(getPromptItem(q)).toBeUndefined()
})

test('Merge on several PRs checks each again right before merging it', async () => {
  const pulls = [READY_PR, issue(22, { kind: 'pr', status: 'ready' })]
  const prompt = buildPrompt('merge', pulls, '/h/sviluppo/acme/app')

  expect(getSessionTitle('merge', pulls)).toBe('Merge 2 PRs app')
  expect(prompt).toContain('title "Merge 2 PRs app"')
  expect(prompt).toContain('merge these 2 PRs')
  expect(prompt).toContain('right before each')
})

test('a group of one reads as the single-item click', async () => {
  expect(buildPrompt('solve', [ISSUE], '/h/sviluppo/acme/app')).toBe(buildPrompt('solve', ISSUE, '/h/sviluppo/acme/app'))
  expect(getSessionTitle('solve', [ISSUE])).toBe('Work on issue app#7')
})

const reply = (body: unknown, status = 200) => ({ value: { status, ok: status === 200, headers: {}, text: JSON.stringify(body) } })

// Forgejo acme/app with issues #7 and #8 created by me and assigned to nobody until their PATCH.
function mockForgejo(on: On) {
  const patched: number[] = []
  const issues: ForgejoIssue[] = [7, 8].map(number => ({
    number, title: `Fix ${number}`, html_url: `https://hub.genro.com/acme/app/issues/${number}`, updated_at: ISSUE.updatedAt,
    user: { login: 'me' }, assignees: null, repository: { full_name: 'acme/app' }, pull_request: null,
  }))
  mock.store(on)
  mock.clock(on)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('env.get', () => ({ value: '/h' }))
  on('fs.read', () => ({ value: JSON.stringify({ hosts: { 'hub.genro.com': { token: 't' } } }) }))
  on('fs.write', () => ({ value: undefined }))
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: 'gh: offline', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('http.fetch', (_, e) => {
    const number = Number(/\/repos\/acme\/app\/issues\/(\d+)$/.exec(e.url)?.[1] ?? 0)
    const one = issues.find(each => each.number === number)
    if (e.init?.method === 'PATCH' && one) {
      patched.push(number)
      one.assignees = [{ login: 'me' }]
      return reply({})
    }
    if (e.url.endsWith('/user')) return reply({ login: 'me' })
    if (e.url.includes('/repos/issues/search')) return reply(e.url.includes('type=issues&created=true') ? issues : [])
    if (one) return reply({ state: 'open', assignees: one.assignees })
    return reply([])
  })

  return { patched }
}

async function openPane($: Parameters<TestBody>[0]) {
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

test('Select shows a checkbox per row; two checked issues are assigned together from the bar', async ($, on) => {
  const { patched } = mockForgejo(on)
  const ui = await openPane($)

  expect(await ui.find({ type: 'Button', key: 'pick:forgejo:acme/app#7' })).toBeUndefined()
  await ui.press({ key: 'select' })
  await ui.press({ key: 'pick:forgejo:acme/app#7' })
  // One row checked: no bar yet.
  expect(await ui.find({ type: 'Button', key: 'bulk-assign' })).toBeUndefined()
  await ui.press({ key: 'pick:forgejo:acme/app#8' })
  expect((await ui.find({ type: 'Button', key: 'bulk-assign' }))?.text).toBe('Assign to me · 2')
  expect((await ui.find({ type: 'Button', key: 'bulk-solve' }))?.text).toBe('Solve · 2')
  expect(await ui.find({ type: 'Button', key: 'bulk-merge' })).toBeUndefined()

  await ui.press({ key: 'bulk-assign' })
  expect(patched).toEqual([7, 8])
  expect((await ui.find({ type: 'Text', text: /^Assigned/ }))?.text).toBe('Assigned 2 to me.')
  await ui.unmount()
})

test('Solve from the bar sends one request for the issues of a repository with no checkout', async ($, on) => {
  mockForgejo(on)
  const prompts: string[] = []
  on('prompt.submit', (_, e) => {
    prompts.push(e.text)
    return { text: e.text }
  })
  const ui = await openPane($)

  await ui.press({ key: 'select' })
  await ui.press({ key: 'pick:forgejo:acme/app#7' })
  await ui.press({ key: 'pick:forgejo:acme/app#8' })
  await ui.press({ key: 'bulk-solve' })
  expect(prompts).toHaveLength(1)
  expect(prompts[0]).toContain('on 2 issues of acme/app at once')
  expect(prompts[0]).toContain('No local checkout of acme/app')
  // The selection empties once the sessions are asked for.
  expect(await ui.find({ type: 'Button', key: 'bulk-solve' })).toBeUndefined()
  await ui.unmount()
})
