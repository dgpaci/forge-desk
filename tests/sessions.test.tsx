import type { FsEntry, On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { getSessionLink } from '../hooks/actions'
import type { Item, SessionRow } from '../hooks/model'
import { cleanTitle, getRowTitle, isStale, MAX_WAITING_MS, orderSessions, STALE_RUNNING_MS } from '../hooks/sessions'

const MINUTE = 60 * 1000
const T0 = new Date(2026, 11, 2, 10, 0).getTime()
const DIR = '/h/.claude/forge-desk/sessions'
const DESKTOP = '/h/Library/Application Support/Claude/claude-code-sessions/acc/org'

const ITEM: Item = {
  forge: 'github', repo: 'acme/app', number: 7, kind: 'issue', title: 'Fix it', url: 'https://github.com/acme/app/issues/7',
  updatedAt: '2026-12-01T10:00:00Z', author: 'me', assignees: ['me'], isDraft: false,
  reviewDecision: 'none', requestedReviewers: [], isMergeable: false, isCiGreen: false,
  hasCommits: false, hasLinkedPr: false, mentionUrl: '', roles: ['assignee'], status: 'todo',
}
const SOLVE_PROMPT = new URL(getSessionLink('solve', ITEM, '/h/sviluppo/acme/app')).searchParams.get('q') ?? ''

const row = (id: string, extra: Partial<SessionRow> = {}): SessionRow => ({
  id, title: `title ${id}`, project: 'app', cwd: '/h/sviluppo/acme/app', item: '', link: `claude://claude.ai/epitaxy/local_${id}`, state: 'running', since: T0, seenAt: T0, ...extra,
})

/** A session `sid` over an in-memory home folder; returns its files. */
function setUp(on: On, sid: string, files: Record<string, string> = {}) {
  mock.store(on)
  const clock = mock.clock(on, { now: T0 })
  const env: Record<string, string> = {
    HOME: '/h', CLAUDE_CODE_HOST_SESSION_ID: `local_${sid}`, CLAUDE_CODE_ACCOUNT_UUID: 'acc', CLAUDE_CODE_ORGANIZATION_UUID: 'org',
  }
  on('env.get', (_, e) => ({ value: env[e.name] ?? '' }))
  on('session.id', () => ({ value: sid }))
  on('session.cwd', () => ({ value: '/h/sviluppo/acme/app' }))
  on('session.repo', () => ({ value: { root: '/h/sviluppo/acme/app', remote: 'https://github.com/acme/app.git', internal: false, name: null } }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('fs.read', (_, e) => {
    if (!(e.path in files)) throw new Error(`ENOENT ${e.path}`)
    return { value: files[e.path] ?? '' }
  })
  on('fs.write', (_, e) => {
    files[e.path] = e.text
    return { value: undefined }
  })
  on('fs.exists', (_, e) => ({ value: Object.keys(files).some(path => path.startsWith(`${e.path}/`)) }))
  on('fs.list', (_, e) => ({
    value: Object.keys(files).filter(path => path.startsWith(`${e.path}/`)).map((path): FsEntry => ({ name: path.slice(e.path!.length + 1), kind: 'file' } as FsEntry)),
  }))
  const opened: string[] = []
  on('process.run', (_, e) => {
    if (e.argv[0] === 'rm') delete files[e.argv.at(-1)!]
    if (e.argv[0] === 'open') opened.push(e.argv.at(-1)!)
    if (e.argv[0] === 'grep') {
      const ids = e.argv.flatMap((arg, i) => (e.argv[i - 1] === '-e' ? [arg] : []))
      const under = `${e.argv.at(-1)}/`
      const hits = Object.keys(files).filter(path => path.startsWith(under) && path.endsWith('.json') && ids.some(id => files[path]!.includes(id)))
      return { value: { exitCode: 0, stdout: hits.join('\n'), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  const own = () => JSON.parse(files[`${DIR}/${sid}.json`] ?? 'null') as SessionRow | null

  return { clock, files, opened, own }
}

test('a row is named by the desk title, else by the first line of the prompt', async () => {
  expect(getRowTitle(SOLVE_PROMPT)).toBe('Work on issue app#7')
  expect(getRowTitle('  fix the build\nplease')).toBe('fix the build')
  expect(getRowTitle('x'.repeat(100))).toHaveLength(80)
  // A pasted prompt comes wrapped in the app's markup: the name is its text.
  expect(getRowTitle("<pasted_content id='95c6'>\nnella desk vorrei vedere\n</pasted_content>")).toBe('nella desk vorrei vedere')
  expect(cleanTitle("<pasted_content id='95c6")).toBe("<pasted_content id='95c6")
})

test('rows of others only, waiting first by longest wait, then running newest first', async () => {
  const rows = [
    row('run-old', { since: T0 - 9 * MINUTE }), row('done', { state: 'done', since: T0 - 2 * MINUTE }),
    row('self', { state: 'question' }), row('run-new', { since: T0 }), row('ask', { state: 'question', since: T0 - 5 * MINUTE }),
  ]
  expect(orderSessions(rows, 'self').map(one => one.id)).toEqual(['ask', 'done', 'run-new', 'run-old'])
})

test('a silent running row and a long-forgotten waiting one are stale', async () => {
  expect(isStale(row('a', { seenAt: T0 - STALE_RUNNING_MS - 1 }), T0)).toBe(true)
  expect(isStale(row('b', { state: 'done', seenAt: T0 - STALE_RUNNING_MS - 1 }), T0)).toBe(false)
  expect(isStale(row('c', { state: 'done', seenAt: T0 - MAX_WAITING_MS - 1 }), T0)).toBe(true)
})

test('a session publishes running, question, running, done, and leaves on end', async ($, on) => {
  const { clock, own } = setUp(on, 'sid-life')
  // What the row says while the question is open.
  let asking: string | undefined
  on('tool.call', () => {
    asking = own()?.state
    return { result: { answers: {} } } as never
  })
  await $.turn.start({ text: SOLVE_PROMPT, turnId: 't1' })
  expect(own()).toEqual(expect.objectContaining({
    title: 'Work on issue app#7', project: 'app', item: 'acme/app#7', link: 'claude://claude.ai/epitaxy/local_sid-life', state: 'running', since: T0,
  }))

  await clock.advance(MINUTE)
  await $.tool.call({ tool: 'AskUserQuestion', questions: [] }).catch(() => undefined)
  expect(asking).toBe('question')
  expect(own()?.state).toBe('running')
  expect(own()?.since).toBe(T0 + MINUTE)

  await clock.advance(MINUTE)
  await $.turn.complete({ answer: '', durationMs: 2 * MINUTE, isAborted: false, turnId: 't1', reason: 'answer' })
  expect(own()).toEqual(expect.objectContaining({ state: 'done', since: T0 + 2 * MINUTE }))

  await $.session.end({ reason: 'other', sessionId: 'sid-life', resume: 'none' } as never)
  expect(own()).toBeNull()
})

test('the pane shows the other sessions grouped, the waiting ones first', async ($, on) => {
  const files = {
    [`${DIR}/a.json`]: JSON.stringify(row('a', { title: 'Review gnrcomm PR 6', state: 'permission', since: T0 - 3 * MINUTE })),
    [`${DIR}/b.json`]: JSON.stringify(row('b', { title: 'Solve stock import', since: T0 - MINUTE })),
    [`${DIR}/dead.json`]: JSON.stringify(row('dead', { seenAt: T0 - STALE_RUNNING_MS - 1 })),
    [`${DIR}/self.json`]: JSON.stringify(row('self', { title: 'me' })),
    // A session still on an earlier version of the mod wrote no link: Desktop's own file gives it, and its title.
    [`${DIR}/old.json`]: JSON.stringify({ ...row('old', { state: 'done', since: T0 - MINUTE, title: '<pasted_content id="1">' }), link: undefined }),
    [`${DESKTOP}/local_9.json`]: JSON.stringify({ sessionId: 'local_9', cliSessionId: 'old', title: 'Desk presence recording' }),
    [`${DESKTOP}/waiting-input/local_9.json`]: JSON.stringify({ entries: [{ msg: { session_id: 'old' } }] }),
  }
  const { opened } = setUp(on, 'self', files)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('command.register', () => ({ value: { command: 'forge-desk' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({
    plugin: 'forge-desk', component: 'Pane', requestId: 'forge-desk', surface: 'desktop',
    props: { title: 'Forge desk', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
  })

  expect((await ui.find({ key: 'sessions-waiting' }))?.text).toContain('Waiting for you · 2')
  expect((await ui.find({ key: 'sessions-waiting' }))?.text).toContain('Desk presence recording')
  expect((await ui.find({ key: 'sessions-waiting' }))?.text).toContain('Review gnrcomm PR 6')
  expect((await ui.find({ key: 'sessions-waiting' }))?.text).toContain('permission')
  expect((await ui.find({ key: 'sessions-running' }))?.text).toContain('Solve stock import')
  expect(await ui.find({ key: 'session:self' })).toBeUndefined()
  expect(`${DIR}/dead.json` in files).toBe(false)
  expect((await ui.find({ key: 'items-heading' }))?.text).toMatch(/^Issues and PRs.*0 of 0 · updated 0m ago$/)

  // A click on its name brings the session up in Desktop.
  await ui.press({ key: 'open:session:a' })
  await ui.press({ key: 'open:session:old' })
  expect(opened).toEqual(['claude://claude.ai/epitaxy/local_a', 'claude://claude.ai/epitaxy/local_9'])
  await ui.unmount()
})
