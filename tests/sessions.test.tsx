import type { FsEntry, On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { getSessionLink } from '../hooks/actions'
import type { Item, SessionRow } from '../hooks/model'
import { cleanTitle, getCommandRef, getDescendants, getRowTitle, getShortRef, getTextRef, isStale, MAX_WAITING_MS, nestSessions, orderSessions, resolveDir, splitBranch, STALE_RUNNING_MS } from '../hooks/sessions'
import type { SessionNode } from '../hooks/sessions'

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
  // The origin of each folder's repository, as `git -C <dir> remote get-url origin` answers.
  const remotes: Record<string, string> = { '/h/sviluppo/acme/app': 'https://github.com/acme/app.git', '/h/sviluppo/acme/lib': 'git@hub.genro.com:softwell/lib.git' }
  on('process.run', (_, e) => {
    if (e.argv[0] === 'git') {
      const remote = remotes[e.argv[2]!]
      return { value: { exitCode: remote ? 0 : 1, stdout: remote ? `${remote}\n` : '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    }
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

test('rows stand in the order their sessions started, whatever their state', async () => {
  const rows = [
    row('run-old', { startedAt: T0 - 9 * MINUTE, since: T0 }), row('done', { state: 'done', startedAt: T0 - 20 * MINUTE }),
    row('self', { state: 'question', startedAt: T0 - 5 * MINUTE }), row('run-new', { startedAt: T0 }),
    // A row of an earlier version has no start: its last change stands for it.
    row('old', { state: 'question', since: T0 - 7 * MINUTE }),
    // The same start: the id settles it, the same way in every pane.
    row('ask', { state: 'question', startedAt: T0 }),
  ]
  expect(orderSessions(rows).map(one => one.id)).toEqual(['done', 'run-old', 'old', 'self', 'ask', 'run-new'])
})

test('a session stands under the one it was started from, in start order; an orphan or a loop stays a root', async () => {
  const rows = [
    row('p'), row('c1', { parentId: 'p' }), row('x'), row('g', { parentId: 'c1' }), row('c2', { parentId: 'p' }),
    // Its parent is not listed: a root.
    row('orphan', { parentId: 'gone' }),
    row('l1', { parentId: 'l2' }), row('l2', { parentId: 'l1' }), row('me', { parentId: 'me' }),
  ]
  const shape = (nodes: SessionNode[]): unknown[] => nodes.map(node => (node.children.length ? [node.row.id, shape(node.children)] : node.row.id))
  const tree = nestSessions(rows)
  expect(shape(tree)).toEqual([['p', [['c1', ['g']], 'c2']], 'x', 'orphan', 'l1', 'l2', 'me'])
  expect(getDescendants(tree[0]!).map(one => one.id)).toEqual(['c1', 'g', 'c2'])

  // This chat's branch comes out whole, wherever it stands.
  const { branch, rest } = splitBranch(tree, 'c1')
  expect(shape(branch ? [branch] : [])).toEqual([['c1', ['g']]])
  expect(shape(rest)).toEqual([['p', ['c2']], 'x', 'orphan', 'l1', 'l2', 'me'])
})

test('a silent running row and a long-forgotten waiting one are stale', async () => {
  expect(isStale(row('a', { seenAt: T0 - STALE_RUNNING_MS - 1 }), T0)).toBe(true)
  expect(isStale(row('b', { state: 'done', seenAt: T0 - STALE_RUNNING_MS - 1 }), T0)).toBe(false)
  expect(isStale(row('c', { state: 'done', seenAt: T0 - MAX_WAITING_MS - 1 }), T0)).toBe(true)
})

test('a session publishes running, question, running, done, and leaves when it ends for good', async ($, on) => {
  const { clock, own } = setUp(on, 'sid-life')
  // What the row says while the question is open.
  let asking: string | undefined
  on('tool.call', () => {
    asking = own()?.state
    return { result: { answers: {} } } as never
  })
  await $.turn.start({ text: SOLVE_PROMPT, turnId: 't1' })
  expect(own()).toEqual(expect.objectContaining({
    title: 'Work on issue app#7', project: 'app', item: 'acme/app#7', link: 'claude://claude.ai/epitaxy/local_sid-life', state: 'running', since: T0, startedAt: T0,
  }))

  await clock.advance(MINUTE)
  await $.tool.call({ tool: 'AskUserQuestion', questions: [] }).catch(() => undefined)
  expect(asking).toBe('question')
  expect(own()?.state).toBe('running')
  expect(own()?.since).toBe(T0 + MINUTE)

  await clock.advance(MINUTE)
  await $.turn.complete({ answer: '', durationMs: 2 * MINUTE, isAborted: false, turnId: 't1', reason: 'answer' })
  // The state moved twice; the start, the row's place in the list, did not.
  expect(own()).toEqual(expect.objectContaining({ state: 'done', since: T0 + 2 * MINUTE, startedAt: T0 }))

  await $.session.end({ reason: 'clear', sessionId: 'sid-life', resume: 'none' } as never)
  expect(own()).toBeNull()
})

test('a session paused by Desktop keeps its row, a turn it cut short shown as done', async ($, on) => {
  const { clock, own } = setUp(on, 'sid-paused')
  await $.turn.start({ text: 'refactor the pane', turnId: 't1' })
  await clock.advance(MINUTE)
  // Desktop stops an idle session's process to free memory: the end says 'other', as an archive does.
  await $.session.end({ reason: 'other', sessionId: 'sid-paused', resume: 'none' } as never)
  expect(own()).toEqual(expect.objectContaining({ title: 'refactor the pane', state: 'done', since: T0 + MINUTE }))
})

test('the pane shows this chat on top, then the other sessions in the order they started', async ($, on) => {
  const files = {
    [`${DIR}/a.json`]: JSON.stringify(row('a', { title: 'Review gnrcomm PR 6', state: 'permission', since: T0 - 3 * MINUTE, startedAt: T0 - 9 * MINUTE })),
    [`${DIR}/b.json`]: JSON.stringify(row('b', { title: 'Solve stock import', item: 'acme/app#3', itemFrom: 'command', since: T0 - MINUTE, startedAt: T0 - 30 * MINUTE })),
    // Its title names its item already: no reference in front of it.
    [`${DIR}/n.json`]: JSON.stringify(row('n', { title: 'app#5 · Stock export', item: 'acme/app#5', itemFrom: 'command', since: T0 - MINUTE })),
    [`${DIR}/dead.json`]: JSON.stringify(row('dead', { seenAt: T0 - STALE_RUNNING_MS - 1 })),
    [`${DIR}/self.json`]: JSON.stringify(row('self', { title: 'Stable session list' })),
    // A session still on an earlier version of the mod wrote no link: Desktop's own file gives it, and its title.
    [`${DIR}/old.json`]: JSON.stringify({ ...row('old', { state: 'done', since: T0 - MINUTE, title: '<pasted_content id="1">' }), link: undefined }),
    [`${DESKTOP}/local_9.json`]: JSON.stringify({ sessionId: 'local_9', cliSessionId: 'old', title: 'Desk presence recording' }),
    [`${DESKTOP}/waiting-input/local_9.json`]: JSON.stringify({ entries: [{ msg: { session_id: 'old' } }] }),
    // Paused by Desktop, its row outlived its process: it still waits for me.
    [`${DIR}/paused.json`]: JSON.stringify(row('paused', { link: 'claude://claude.ai/epitaxy/local_p', title: 'Plugin chat refresh', state: 'done', since: T0 - 2 * MINUTE })),
    [`${DESKTOP}/local_p.json`]: JSON.stringify({ sessionId: 'local_p', cliSessionId: 'paused', title: 'Plugin chat refresh', isArchived: false }),
    // Archived in Desktop: gone, its row with it.
    [`${DIR}/archived.json`]: JSON.stringify(row('archived', { link: 'claude://claude.ai/epitaxy/local_x', title: 'Old probe', state: 'done' })),
    [`${DESKTOP}/local_x.json`]: JSON.stringify({ sessionId: 'local_x', cliSessionId: 'archived', title: 'Old probe', isArchived: true }),
    // A clear: the Desktop session goes on under a new id, its old row left behind.
    [`${DIR}/cleared.json`]: JSON.stringify(row('cleared', { link: 'claude://claude.ai/epitaxy/local_c', title: 'wf:write-workflow', state: 'done' })),
    [`${DIR}/current.json`]: JSON.stringify(row('current', { link: 'claude://claude.ai/epitaxy/local_c', title: 'wf:write-workflow', state: 'done' })),
    [`${DESKTOP}/local_c.json`]: JSON.stringify({ sessionId: 'local_c', cliSessionId: 'current', title: 'Foreman' }),
  }
  const { opened } = setUp(on, 'self', files)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('command.register', () => ({ value: { command: 'forge-desk' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.panes', () => ({ value: [{ id: 'forge-desk', isPlaced: true }] }) as never)
  on('session.attach', (_, e) => ({ clientId: e.clientId }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({
    plugin: 'forge-desk', component: 'Pane', requestId: 'forge-desk', surface: 'desktop',
    props: { title: 'Forge desk', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
  })

  const others = async () => (await ui.find({ key: 'sessions-others' }))?.text ?? ''
  expect(await others()).toContain('Other sessions · 6 · 4 waiting')
  expect((await ui.find({ key: 'session:current' }))?.text).toContain('Foreman')
  expect(await ui.find({ key: 'session:cleared' })).toBeUndefined()
  expect(`${DIR}/cleared.json` in files).toBe(false)
  expect(await others()).toContain('Plugin chat refresh')
  expect(await ui.find({ key: 'session:archived' })).toBeUndefined()
  expect(`${DIR}/archived.json` in files).toBe(false)
  expect(await others()).toContain('Desk presence recording')
  expect(await others()).toContain('permission')
  // One list, by start: the running one started first, the waiting one after it.
  const text = await others()
  expect(text.indexOf('Solve stock import')).toBeLessThan(text.indexOf('Review gnrcomm PR 6'))
  expect((await ui.find({ key: 'ref:session:b' }))?.text).toBe('app#3')
  expect(await ui.find({ key: 'ref:session:n' })).toBeUndefined()
  expect(await ui.find({ key: 'ref:session:a' })).toBeUndefined()
  // This chat stands apart, on top: no link to itself, an X even while it runs.
  expect((await ui.find({ key: 'sessions-self' }))?.text).toContain('This chat')
  expect((await ui.find({ key: 'sessions-self' }))?.text).toContain('Stable session list')
  expect(await others()).not.toContain('title self')
  expect(await ui.find({ key: 'open:session:self' })).toBeUndefined()
  expect(`${DIR}/dead.json` in files).toBe(false)
  // The issues and PRs are the other page: 📋 leads there, 💬 back.
  expect(await ui.find({ key: 'items-heading' })).toBeUndefined()
  expect((await ui.find({ key: 'switch' }))?.text).toBe('📋')
  await ui.press({ key: 'switch' })
  expect((await ui.find({ key: 'items-heading' }))?.text).toMatch(/^Issues and PRs.*0 of 0 · updated 0m ago$/)
  expect(await ui.find({ key: 'sessions-self' })).toBeUndefined()
  expect((await ui.find({ key: 'switch' }))?.text).toBe('💬')
  await ui.press({ key: 'switch' })

  // A waiting session is taken off the desk with its X; another running one has none.
  expect(await ui.find({ key: 'dismiss:session:b' })).toBeUndefined()
  await ui.press({ key: 'dismiss:session:paused' })
  expect(await ui.find({ key: 'session:paused' })).toBeUndefined()
  expect(`${DIR}/paused.json` in files).toBe(false)
  expect(await others()).toContain('Other sessions · 5 · 3 waiting')

  // This chat leaves the desk with its own X, running as it is.
  await ui.press({ key: 'dismiss:session:self' })
  expect(await ui.find({ key: 'sessions-self' })).toBeUndefined()
  expect(`${DIR}/self.json` in files).toBe(false)

  // Brought up in Desktop, the pane reads the sessions again at once, not at the next timed read.
  files[`${DIR}/late.json`] = JSON.stringify(row('late', { title: 'Started a moment ago', state: 'question', startedAt: T0 }))
  await $.session.attach({ surface: 'desktop', clientId: 'desktop:default' } as never)
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(await others()).toContain('Started a moment ago')

  // A click on its name brings the session up in Desktop.
  await ui.press({ key: 'open:session:a' })
  await ui.press({ key: 'open:session:old' })
  expect(opened).toEqual(['claude://claude.ai/epitaxy/local_a', 'claude://claude.ai/epitaxy/local_9'])
  await ui.unmount()
})

test('the pane shows child sessions under their parent, and folds a branch with what it hides', async ($, on) => {
  const files = {
    [`${DIR}/p.json`]: JSON.stringify(row('p', { title: 'Parent work', startedAt: T0 - 30 * MINUTE })),
    [`${DESKTOP}/local_p.json`]: JSON.stringify({ sessionId: 'local_p', cliSessionId: 'p', title: 'Parent work' }),
    [`${DIR}/x.json`]: JSON.stringify(row('x', { title: 'Unrelated', startedAt: T0 - 20 * MINUTE })),
    [`${DIR}/c.json`]: JSON.stringify(row('c', { title: 'Child work', state: 'question', startedAt: T0 - 10 * MINUTE })),
    [`${DESKTOP}/local_c.json`]: JSON.stringify({ sessionId: 'local_c', cliSessionId: 'c', title: 'Child work', spawnedFrom: { sessionId: 'local_p', name: 'child' } }),
    [`${DIR}/g.json`]: JSON.stringify(row('g', { title: 'Grandchild work', startedAt: T0 - 5 * MINUTE })),
    [`${DESKTOP}/local_g.json`]: JSON.stringify({ sessionId: 'local_g', cliSessionId: 'g', title: 'Grandchild work', spawnedFrom: { sessionId: 'local_c' } }),
    // Started from this chat: it stays with it, on top.
    [`${DIR}/self.json`]: JSON.stringify(row('self', { title: 'This one', startedAt: T0 - 40 * MINUTE })),
    [`${DESKTOP}/local_self.json`]: JSON.stringify({ sessionId: 'local_self', cliSessionId: 'self', title: 'This one' }),
    [`${DIR}/s.json`]: JSON.stringify(row('s', { title: 'Side task', startedAt: T0 - MINUTE })),
    [`${DESKTOP}/local_s.json`]: JSON.stringify({ sessionId: 'local_s', cliSessionId: 's', title: 'Side task', spawnedFrom: { sessionId: 'local_self' } }),
  }
  setUp(on, 'self', files)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('command.register', () => ({ value: { command: 'forge-desk' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.panes', () => ({ value: [{ id: 'forge-desk', isPlaced: true }] }) as never)

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({
    plugin: 'forge-desk', component: 'Pane', requestId: 'forge-desk', surface: 'desktop',
    props: { title: 'Forge desk', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
  })
  const others = async () => (await ui.find({ key: 'sessions-others' }))?.text ?? ''
  const self = (await ui.find({ key: 'sessions-self' }))?.text ?? ''
  expect(self).toContain('This one')
  expect(self).toContain('Side task')
  expect(await others()).not.toContain('Side task')
  expect(await others()).toContain('Other sessions · 4 · 1 waiting')
  // The child right under its parent, before the session started between them.
  const text = await others()
  expect(text.indexOf('Parent work')).toBeLessThan(text.indexOf('Child work'))
  expect(text.indexOf('Child work')).toBeLessThan(text.indexOf('Grandchild work'))
  expect(text.indexOf('Grandchild work')).toBeLessThan(text.indexOf('Unrelated'))
  expect(await ui.find({ key: 'fold:session:p' })).toBeDefined()
  expect(await ui.find({ key: 'fold:session:x' })).toBeUndefined()

  // Folded, the parent hides its branch and says what waits in it.
  await ui.press({ key: 'fold:session:p' })
  expect(await ui.find({ key: 'session:c' })).toBeUndefined()
  expect(await ui.find({ key: 'session:g' })).toBeUndefined()
  expect((await ui.find({ key: 'branch:session:p' }))?.text).toMatch(/^\+2 ?1 waiting$/)
  await ui.press({ key: 'fold:session:p' })
  expect(await ui.find({ key: 'session:g' })).toBeDefined()
  expect(await ui.find({ key: 'branch:session:p' })).toBeUndefined()
  await ui.unmount()
})

test('only a reference that names its repository is read from a text', async () => {
  expect(getTextRef('look at https://hub.genro.com/softwell/anaci/pulls/546 please')).toBe('softwell/anaci#546')
  expect(getTextRef('see https://github.com/Acme/Other/issues/3')).toBe('acme/other#3')
  expect(getTextRef('solve genropy/genropy#1974 today')).toBe('genropy/genropy#1974')
  expect(getTextRef('PR [#26](https://hub.genro.com/softwell/gnrdbextra/pulls/26)')).toBe('softwell/gnrdbextra#26')
  // The folder a session runs in is not always the repository the work is on.
  expect(getTextRef('risolvi la #12')).toBeUndefined()
  expect(getTextRef('prendi la issue 42')).toBeUndefined()
  expect(getShortRef('acme/app#7')).toBe('app#7')
})

test('a forge command on one issue or PR, or a branch created for one, names it', async () => {
  expect(getCommandRef('fj issue view 42 assignees')).toEqual({ number: '42' })
  expect(getCommandRef('fj issue assign 42 dgpaci')).toEqual({ number: '42' })
  expect(getCommandRef('gh pr view 8 --repo Genropy/Genropy --json state')).toEqual({ number: '8', repo: 'genropy/genropy' })
  expect(getCommandRef('gh issue view -R acme/other 3')).toEqual({ number: '3', repo: 'acme/other' })
  expect(getCommandRef('gh pr view https://github.com/acme/other/pull/5')).toEqual({ number: '5', repo: 'acme/other' })
  expect(getCommandRef('cd ../lib && fj pr view 26')).toEqual({ number: '26', dir: '../lib' })
  expect(getCommandRef('git switch -c fix/21-pending-records')).toEqual({ number: '21' })
  expect(getCommandRef('git -C /h/sviluppo/acme/lib checkout -b feature/9-x')).toEqual({ number: '9', dir: '/h/sviluppo/acme/lib' })
  expect(getCommandRef('git worktree add ../wt -b fix/4-y main')).toEqual({ number: '4' })
  // Nothing about one issue: a search, a creation, a branch named for no issue, a merely checked-out one.
  expect(getCommandRef('cd ../lib && (fj pr search --repo softwell/lib --state open | head -30)')).toBeUndefined()
  expect(getCommandRef('gh pr create --base main --title "x 3"')).toBeUndefined()
  expect(getCommandRef('git switch -c feature/ltx-test-bed')).toBeUndefined()
  expect(getCommandRef('git switch fix/10-customer-card')).toBeUndefined()

  expect(resolveDir('../lib', '/h/sviluppo/acme/app', '/h')).toBe('/h/sviluppo/acme/app/../lib')
  expect(resolveDir('~/sviluppo/acme/lib', '/x', '/h')).toBe('/h/sviluppo/acme/lib')
  expect(resolveDir('/abs', '/x', '/h')).toBe('/abs')
})

test('a session takes the first item it works on, in the repository the command ran in, and keeps it', async ($, on) => {
  const { own } = setUp(on, 'sid-cmd')
  on('tool.call', () => ({ result: { stdout: '', stderr: '' } }) as never)
  await $.turn.start({ text: 'build the test bed', turnId: 't1' })
  expect(own()).toEqual(expect.objectContaining({ item: '' }))
  // A bare reference in the prompt is not taken: which repository it is in, the folder cannot tell.
  await $.turn.start({ text: 'and check the #19 fix', turnId: 't2' })
  expect(own()?.item).toBe('')

  // The shell moves to the other repository; the next command runs there.
  await $.tool.call({ tool: 'Bash', command: 'cd /h/sviluppo/acme/lib && git branch -a' })
  expect(own()?.item).toBe('')
  await $.tool.call({ tool: 'Bash', command: 'fj pr view 26' })
  expect(own()).toEqual(expect.objectContaining({ item: 'softwell/lib#26', itemFrom: 'command' }))

  // The first item stays.
  await $.tool.call({ tool: 'Bash', command: 'gh issue view 3 --repo acme/other' })
  expect(own()?.item).toBe('softwell/lib#26')
})

test('a session finds its item in an answer that names its repository', async ($, on) => {
  const { own } = setUp(on, 'sid-text')
  await $.turn.start({ text: 'look at the ltx bugs', turnId: 't1' })
  await $.turn.complete({ answer: 'The fix is in PR [#26](https://hub.genro.com/softwell/lib/pulls/26).', durationMs: MINUTE, isAborted: false, turnId: 't1', reason: 'answer' })
  expect(own()).toEqual(expect.objectContaining({ item: 'softwell/lib#26', itemFrom: 'answer' }))
})

test('a session finds its item in a later prompt', async ($, on) => {
  const { own } = setUp(on, 'sid-prompt')
  await $.turn.start({ text: 'look at the ltx bugs', turnId: 't1' })
  await $.turn.start({ text: 'start from softwell/lib#21', turnId: 't2' })
  expect(own()).toEqual(expect.objectContaining({ item: 'softwell/lib#21', itemFrom: 'prompt' }))
})

test('a session opened from the desk keeps its item whatever it runs', async ($, on) => {
  const { own } = setUp(on, 'sid-desk')
  on('tool.call', () => ({ result: { stdout: '', stderr: '' } }) as never)
  await $.turn.start({ text: SOLVE_PROMPT, turnId: 't1' })
  await $.tool.call({ tool: 'Bash', command: 'git switch -c fix/3-other' })
  expect(own()).toEqual(expect.objectContaining({ item: 'acme/app#7', itemFrom: 'desk' }))
})

test('an item found by the branch checked out at the start is dropped', async ($, on) => {
  const { own } = setUp(on, 'sid-legacy', {
    [`${DIR}/sid-legacy.json`]: JSON.stringify(row('sid-legacy', { item: 'genropy/sandbox#10', itemFrom: 'branch' as never })),
  })
  await $.turn.start({ text: 'go on', turnId: 't1' })
  expect(own()).toEqual(expect.objectContaining({ item: '' }))
})

/** Lets the title, set without holding up the turn, settle. */
const settle = () => new Promise(resolve => setTimeout(resolve, 20))

test('the session title gets the reference in front, once, through the app\'s own tool', async ($, on) => {
  const { files } = setUp(on, 'sid-title')
  const calls: { server: string; tool: string; args: Record<string, unknown> }[] = []
  on('mcp.call', (_, e) => {
    calls.push(e)
    return { value: { content: [], isError: false } }
  })
  on('tool.call', () => ({ result: { stdout: '', stderr: '' } }) as never)
  await $.turn.start({ text: 'fix the wrong total', turnId: 't1' })
  await $.tool.call({ tool: 'Bash', command: 'fj issue view 15' })
  // Desktop has not named the session yet: nothing to put the reference in front of.
  await $.turn.complete({ answer: '', durationMs: MINUTE, isAborted: false, turnId: 't1', reason: 'answer' })
  await settle()
  expect(calls).toEqual([])

  // A reference an earlier version put in front is replaced, not stacked.
  files[`${DESKTOP}/local_sid-title.json`] = JSON.stringify({ sessionId: 'local_sid-title', cliSessionId: 'sid-title', title: 'sandbox#10 · Fix wrong invoice total' })
  await $.turn.start({ text: 'and the tests', turnId: 't2' })
  await $.turn.complete({ answer: '', durationMs: MINUTE, isAborted: false, turnId: 't2', reason: 'answer' })
  await settle()
  expect(calls).toEqual([{ server: 'ccd_session_mgmt', tool: 'set_session_title', args: { session_id: 'self', title: 'app#15 · Fix wrong invoice total' } }])

  await $.turn.start({ text: 'once more', turnId: 't3' })
  await $.turn.complete({ answer: '', durationMs: MINUTE, isAborted: false, turnId: 't3', reason: 'answer' })
  await settle()
  expect(calls).toHaveLength(1)
})

test('a title that already names the item is left as it is', async ($, on) => {
  const { files, own } = setUp(on, 'sid-named')
  let called = false
  on('mcp.call', () => {
    called = true
    return { value: { content: [], isError: false } }
  })
  files[`${DESKTOP}/local_sid-named.json`] = JSON.stringify({ sessionId: 'local_sid-named', cliSessionId: 'sid-named', title: 'Work on issue app#7' })
  await $.turn.start({ text: SOLVE_PROMPT, turnId: 't1' })
  await $.turn.complete({ answer: '', durationMs: MINUTE, isAborted: false, turnId: 't1', reason: 'answer' })
  await settle()
  expect(called).toBe(false)
  expect(own()?.titledFor).toBe('acme/app#7')
})

test('the permission dialog announced by the app puts the session in waiting', async ($, on) => {
  const { own } = setUp(on, 'sid-perm')
  on('classic.Notification', () => ({}))
  await $.turn.start({ text: 'refactor the pane', turnId: 't1' })
  await $.classic.Notification({ message: 'Claude needs your permission', notification_type: 'idle_prompt' } as never)
  expect(own()?.state).toBe('running')
  await $.classic.Notification({ message: 'Claude needs your permission to use Bash', notification_type: 'permission_prompt' } as never)
  expect(own()?.state).toBe('permission')
})
