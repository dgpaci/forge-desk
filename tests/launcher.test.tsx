import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import { getFolderLink, getFolders } from '../hooks/launcher'

const PANE = {
  plugin: 'forge-desk', component: 'Pane', requestId: 'forge-desk',
  props: { title: 'Forge desk', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

const APP = '/h/sviluppo/acme/app'

test('the + lists the followed checkouts first, then recent folders, latest first, each once', async () => {
  const followed = [{ forge: 'forgejo' as const, repo: 'acme/app' }, { forge: 'github' as const, repo: 'acme/gone' }]
  const checkouts = { 'hub.genro.com/acme/app': APP }
  const recent = [
    { path: '/h/old', seenAt: 1 },
    { path: APP, seenAt: 5 },
    { path: '/h/notes', seenAt: 9 },
  ]
  expect(getFolders(followed, checkouts, recent)).toEqual([
    { path: APP, label: 'acme/app', from: 'followed' },
    { path: '/h/notes', label: 'notes', from: 'recent' },
    { path: '/h/old', label: 'old', from: 'recent' },
  ])
})

test('the new-session link names its folder, or leaves the pick to Desktop', async () => {
  const link = new URL(getFolderLink('/h/my folder'))
  expect(`${link.protocol}//${link.host}${link.pathname}`).toBe('claude://code/new')
  expect(link.searchParams.get('folder')).toBe('/h/my folder')
  expect(link.searchParams.get('q')).toBeNull()
  expect(link.search).not.toContain('+')
  expect(getFolderLink()).toBe('claude://code/new')
})

// A pane with acme/app followed and checked out, and one recent folder, in a session started in `cwd`;
// `opened` collects the links `open` got.
async function mountLauncher($: Parameters<TestBody>[0], on: Parameters<TestBody>[1], cwd = '/') {
  const opened: string[] = []
  mock.store(on, {
    'followed-1': [{ forge: 'forgejo', repo: 'acme/app' }],
    'recent-folders-1': [{ path: '/h/notes', seenAt: 1 }],
    'checkouts-1': { builtAt: 0, map: { 'hub.genro.com/acme/app': APP } },
  })
  mock.clock(on, { now: 1_000_000 })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('command.register', () => ({ value: { command: 'forge-desk' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('env.get', () => ({ value: '/h' }))
  on('fs.read', (_, e) =>
    e.path.endsWith('/.git/config')
      ? { value: '[remote "origin"]\n\turl = git@hub.genro.com:acme/app.git\n' }
      : { value: JSON.stringify({ hosts: {} }) },
  )
  on('fs.write', () => ({ value: undefined }))
  on('process.run', (_, e) => {
    const out = (stdout: string, exitCode = 0) => ({
      value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
    })
    if (e.argv[0] === 'open') {
      opened.push(e.argv[1] ?? '')
      return out('')
    }
    return e.argv[0] === 'find' ? out(`${APP}/.git\n`) : out('', 1)
  })
  on('http.fetch', () => ({ value: { status: 200, ok: true, headers: {}, text: '[]' } }))
  on('ui.log', () => ({ value: undefined }))

  on('session.cwd', () => ({ value: cwd }))
  await $.session.start({ cwd, surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

  return { ui, opened }
}

test('the + opens the folder list, and a pick opens a new Desktop session there', async ($, on) => {
  const { ui, opened } = await mountLauncher($, on)
  expect(await ui.find({ key: 'launcher' })).toBeUndefined()

  await ui.press({ key: 'new-session' })
  expect((await ui.find({ key: `new-in:${APP}` }))?.text).toBe('acme/app')
  expect((await ui.find({ key: 'new-in:/h/notes' }))?.text).toBe('notes')
  await ui.press({ key: `new-in:${APP}` })
  expect(opened).toEqual([getFolderLink(APP)])
  expect(await ui.find({ key: 'launcher' })).toBeUndefined()

  await ui.press({ key: 'new-session' })
  await ui.press({ key: 'new-other' })
  expect(opened[1]).toBe('claude://code/new')
  await ui.unmount()
})

test('a followed repository with a checkout has its own + on the Activities page', async ($, on) => {
  const { ui, opened } = await mountLauncher($, on)
  await ui.press({ key: 'page' })
  await ui.press({ key: 'new-in-forgejo:acme/app' })
  expect(opened).toEqual([getFolderLink(APP)])
  expect((await ui.find({ key: 'feed' }))?.text).toStartWith('▸')
  await ui.unmount()
})

test('the folder a session starts in joins the list; a worktree does not', async ($, on) => {
  const { ui } = await mountLauncher($, on, '/h/sviluppo/acme/app/.claude/worktrees/w1')
  await ui.press({ key: 'new-session' })
  expect(await ui.find({ key: 'new-in:/h/sviluppo/acme/app/.claude/worktrees/w1' })).toBeUndefined()
  await ui.unmount()
})

test('a session started in a new folder offers it next time', async ($, on) => {
  const { ui } = await mountLauncher($, on, '/h/posts')
  await ui.press({ key: 'new-session' })
  const keys = (await ui.findAll({ type: 'Button' })).map(button => button.key).filter(key => key?.startsWith('new-in:'))
  expect(keys).toEqual([`new-in:${APP}`, 'new-in:/h/posts', 'new-in:/h/notes'])
  await ui.unmount()
})
