import { ACTION_LABEL, getActions, getSessionLink } from '../hooks/actions'
import type { Action } from '../hooks/actions'
import { assignToMe } from '../hooks/assign'
import { getCheckoutMap, repoKey } from '../hooks/checkouts'
import type { CheckoutMap } from '../hooks/checkouts'
import { applyFilter, getActiveView, getAge, getStatusCounts, STATUS_ORDER, toggle, VIEWS } from '../hooks/filter'
import type { ViewName } from '../hooks/filter'
import { itemKey } from '../hooks/model'
import type { Filter, Forge, Item, Status } from '../hooks/model'
import { refresh } from '../hooks/refresh'

import { makeEngine, quote } from './shim'
import type { Desktop } from './shim'

type FullDesktop = Desktop & {
  install: { state(): Promise<string>; request(): Promise<string>; open?(): Promise<string> }
  permissions: { state(name: string): Promise<string>; request(names?: string[]): Promise<Record<string, string>>; manage(): Promise<void> }
  window: { setOptions(options: object): Promise<unknown>; show(): Promise<void> }
  app: { dock: { setIcon(png: string): Promise<unknown>; setBadge(text: string): Promise<boolean> } }
  tray: { set(options: object): Promise<boolean> }
}

const REFRESH_MS = 5 * 60 * 1000
const FILTER_KEY = 'forge-desk:filter'
const MINE: Status[] = ['ready', 'review', 'mentioned']
const VIEW_LABEL: Record<ViewName, string> = { focus: 'Focus', unassigned: 'Unassigned', all: 'All' }

const $id = (id: string): HTMLElement => document.getElementById(id)!

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & Record<string, unknown> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children)

  return node
}

const state = {
  items: [] as Item[],
  errors: [] as string[],
  refreshedAt: 0,
  loading: false,
  open: '' as string,
  notes: {} as Record<string, string>,
  checkouts: {} as CheckoutMap,
  filter: loadFilter(),
}

function loadFilter(): Filter {
  try {
    const saved = localStorage.getItem(FILTER_KEY)
    if (saved) return JSON.parse(saved) as Filter
  } catch {
    // No storage: start from Focus.
  }

  return structuredClone(VIEWS.focus)
}

function setFilter(filter: Filter): void {
  state.filter = filter
  try {
    localStorage.setItem(FILTER_KEY, JSON.stringify(filter))
  } catch {
    // Kept for this window only.
  }
  render()
}

// ---- icons, drawn rather than shipped ----

function drawIcon(): string {
  const canvas = el('canvas', { width: 256, height: 256 })
  const g = canvas.getContext('2d')!
  g.fillStyle = '#141517'
  g.beginPath()
  g.roundRect(16, 16, 224, 224, 52)
  g.fill()
  const rows: [string, number][] = [['#ff4f00', 150], ['#e9eaec', 110], ['#7d828c', 80]]
  rows.forEach(([color, width], at) => {
    const y = 78 + at * 52
    g.fillStyle = color
    g.beginPath()
    g.arc(66, y, 13, 0, Math.PI * 2)
    g.fill()
    g.fillStyle = at === 0 ? '#e9eaec' : '#4a4e56'
    g.beginPath()
    g.roundRect(96, y - 8, width, 16, 8)
    g.fill()
  })

  return canvas.toDataURL('image/png')
}

// Black on transparent: macOS paints it in the menu bar's own colour.
function drawTrayIcon(): string {
  const canvas = el('canvas', { width: 36, height: 36 })
  const g = canvas.getContext('2d')!
  g.fillStyle = '#000'
  for (let at = 0; at < 3; at++) {
    const y = 8 + at * 10
    g.beginPath()
    g.arc(7, y, 3.5, 0, Math.PI * 2)
    g.fill()
    g.fillRect(14, y - 2, at === 0 ? 18 : 14, 4)
  }

  return canvas.toDataURL('image/png')
}

// ---- data ----

let engine: ReturnType<typeof makeEngine>
let desktop: FullDesktop

async function load(): Promise<void> {
  if (state.loading) return
  state.loading = true
  render()
  try {
    const [result, checkouts] = await Promise.all([refresh(engine), getCheckoutMap(engine)])
    const kept = state.items.filter(item => result.failed.includes(item.forge))
    state.items = [...result.items, ...kept]
    state.errors = result.errors
    state.checkouts = checkouts
    state.refreshedAt = Date.now()
  } catch (error) {
    state.errors = [String(error instanceof Error ? error.message : error)]
  } finally {
    state.loading = false
    render()
    updateTray()
  }
}

async function openLink(link: string): Promise<void> {
  const { code, stderr } = await desktop.childProcess.exec(`open ${quote(link)}`)
  if (code !== 0) throw new Error(stderr.trim() || 'the Claude Desktop link did not open')
}

async function act(action: Action, item: Item): Promise<void> {
  const key = itemKey(item)
  try {
    if (action === 'assign') {
      state.notes[key] = 'Reading it again before assigning…'
      render()
      const me = await assignToMe(engine, item)
      state.notes[key] = `Assigned to ${me}.`
      await load()
      return
    }
    // Merge too opens a session here: the pane's merge-in-place stays the pane's for now.
    await openLink(getSessionLink(action, item, state.checkouts[repoKey(item.forge, item.repo)]))
    state.notes[key] = `${ACTION_LABEL[action]}: a new Claude session is opening.`
  } catch (error) {
    state.notes[key] = `Not done: ${error instanceof Error ? error.message : String(error)}`
  }
  render()
}

function updateTray(): void {
  const mine = state.items.filter(item => MINE.includes(item.status))
  const count = mine.length ? String(mine.length) : ''
  desktop.app.dock.setBadge(count).catch(() => undefined)
  const top = mine.slice(0, 8).map(item => ({
    label: `${item.status} · ${item.repo.split('/').pop()}#${item.number} ${item.title}`.slice(0, 70),
    href: item.url.startsWith('https://') ? item.url : undefined,
  }))
  desktop.tray
    .set({
      icon: drawTrayIcon(),
      title: count,
      toolTip: mine.length ? `${mine.length} waiting on you` : 'Nothing waiting on you',
      menu: [
        { label: 'Open forge desk', click: () => desktop.window.show() },
        { label: state.loading ? 'Refreshing…' : 'Refresh now', enabled: !state.loading, click: () => load() },
        ...(top.length ? [{ type: 'separator' }, ...top] : []),
      ],
    })
    .catch(() => undefined)
}

// ---- view ----

function chip(label: string, isOn: boolean, onclick: () => void, count?: number): HTMLButtonElement {
  const button = el('button', { className: isOn ? 'chip on' : 'chip', type: 'button', onclick })
  button.append(label)
  if (count !== undefined) button.append(el('span', { className: 'n', textContent: String(count) }))

  return button
}

function renderBar(): void {
  const { filter } = state
  const active = getActiveView(filter)
  const counts = getStatusCounts(state.items, filter)
  const views = (Object.keys(VIEWS) as ViewName[]).map(name =>
    chip(VIEW_LABEL[name], active === name, () => setFilter(structuredClone(VIEWS[name]))),
  )
  const forges = (['github', 'forgejo'] as Forge[]).map(forge =>
    chip(forge === 'github' ? 'GitHub' : 'Forgejo', filter.forges.includes(forge), () => setFilter({ ...filter, forges: toggle(filter.forges, forge) })),
  )
  const statuses = STATUS_ORDER.map(status => {
    const button = chip(status, filter.statuses.includes(status), () => setFilter({ ...filter, statuses: toggle(filter.statuses, status) }), counts[status])
    button.prepend(el('i', { className: `dot s-${status}` }))
    return button
  })
  $id('views').replaceChildren(...views, el('span', { className: 'sep' }), ...forges)
  $id('statuses').replaceChildren(...statuses)
}

function renderRow(item: Item): HTMLElement {
  const key = itemKey(item)
  const isOpen = state.open === key
  const head = el('button', { className: 'head', type: 'button', onclick: () => { state.open = isOpen ? '' : key; render() } })
  head.setAttribute('aria-expanded', String(isOpen))
  head.append(
    el('i', { className: `dot s-${item.status}`, title: item.status }),
    el('span', { className: 'ref', textContent: `${item.repo.split('/').pop()}#${item.number}` }),
    el('span', { className: 'title', textContent: item.title }),
    el('span', { className: 'age', textContent: getAge(item.updatedAt, Date.now()) }),
  )
  const row = el('li', { className: isOpen ? 'row open' : 'row' }, head)
  if (!isOpen) return row

  const link = item.url.startsWith('https://')
    ? el('a', { href: item.url, textContent: item.title, target: '_blank', rel: 'noopener' })
    : el('span', { textContent: item.title })
  const facts: [string, string][] = [
    ['Status', item.status],
    ['Repository', `${item.forge === 'github' ? 'GitHub' : 'Forgejo'} · ${item.repo}`],
    ['Kind', item.kind === 'pr' ? `pull request${item.isDraft ? ' (draft)' : ''}` : 'issue'],
    ['Assignees', item.assignees.join(', ') || 'nobody'],
    ['Checkout', state.checkouts[repoKey(item.forge, item.repo)] ?? 'none under ~/sviluppo'],
  ]
  const actions = getActions(item).map(action =>
    el('button', { className: action === getActions(item)[0] ? 'act main' : 'act', type: 'button', textContent: ACTION_LABEL[action], onclick: () => act(action, item) }),
  )
  row.append(
    el('div', { className: 'detail' },
      el('p', { className: 'full' }, link),
      el('dl', {}, ...facts.flatMap(([term, value]) => [el('dt', { textContent: term }), el('dd', { textContent: value })])),
      el('div', { className: 'actions' }, ...actions),
      ...(state.notes[key] ? [el('p', { className: 'note', textContent: state.notes[key] })] : []),
    ),
  )

  return row
}

function render(): void {
  if (!engine) return
  const shown = applyFilter(state.items, state.filter)
  const mine = state.items.filter(item => MINE.includes(item.status)).length
  $id('summary').textContent = state.refreshedAt
    ? `${mine} waiting on you · ${shown.length} of ${state.items.length} shown`
    : state.loading ? 'Reading GitHub and Forgejo…' : ''
  $id('when').textContent = state.loading ? 'refreshing…' : state.refreshedAt ? `updated ${getAge(new Date(state.refreshedAt).toISOString(), Date.now())} ago` : ''
  $id('refresh').toggleAttribute('disabled', state.loading)
  renderBar()
  const list = $id('list')
  if (shown.length === 0) {
    list.replaceChildren(el('li', { className: 'empty', textContent: state.loading ? 'Loading…' : state.items.length ? 'Nothing matches these filters.' : 'No open issues or PRs.' }))
  } else {
    list.replaceChildren(...shown.map(renderRow))
  }
  $id('errors').replaceChildren(...state.errors.map(error => el('li', { textContent: error })))
}

// ---- start ----

function showGate(text: string, label?: string, onclick?: () => void): void {
  const gate = $id('gate')
  gate.hidden = false
  $id('app').hidden = true
  gate.replaceChildren(el('p', { textContent: text }))
  if (label && onclick) gate.append(el('button', { className: 'act main', type: 'button', textContent: label, onclick }))
}

async function start(): Promise<void> {
  const use = (window as unknown as { claude?: { use(name: string): Promise<unknown> } }).claude?.use
  const found = use ? ((await use('desktop')) as FullDesktop | null) : null
  if (!found?.fs) {
    const offer = (answer: string | undefined): void => {
      if (answer === 'opened' || answer === 'cancelled') return
      const canOpen = answer === 'installed' && found?.install.open
      if (canOpen || answer === 'available') {
        showGate('Forge desk reads your forges with gh and the fj token on this Mac, so it runs only as an app installed from the Claude desktop app.', canOpen ? 'Open app' : 'Install as app', () => {
          const call = canOpen ? found!.install.open!() : found!.install.request()
          call.then(offer, error => showGate(String(error)))
        })
      } else {
        showGate('Forge desk runs only as an app installed from the Claude desktop app: open this artifact there and choose Install as app.')
      }
    }
    offer(await found?.install.state().catch(() => 'unavailable'))
    return
  }

  desktop = found
  desktop.app.dock.setIcon(drawIcon()).catch(() => undefined)
  // The system title bar: a hidden one puts a drag strip over the top of the page, and clicks there get lost.
  desktop.window.setOptions({ titleBarStyle: 'default', width: 760, height: 820, minWidth: 420, minHeight: 420 }).catch(() => undefined)
  engine = makeEngine(desktop)
  $id('refresh').onclick = () => load()

  const begin = (): void => {
    $id('gate').hidden = true
    $id('app').hidden = false
    render()
    load()
    setInterval(load, REFRESH_MS)
    setInterval(render, 60 * 1000)
  }
  const access = await desktop.permissions.state('full-access').catch(() => 'unavailable')
  if (access === 'granted') return begin()
  if (access === 'denied') {
    showGate('Access to this Mac was refused, so gh and the Forgejo token cannot be read.', 'Change permissions', () => desktop.permissions.manage().then(() => location.reload()))
    return
  }
  showGate('Forge desk runs gh and reads the fj token on this Mac to list your issues and PRs. Allow it once to start.', 'Allow access', async () => {
    const answer = await desktop.permissions.request(['full-access', 'menu-bar']).catch(() => ({}) as Record<string, string>)
    if (answer['full-access'] === 'granted') begin()
    else showGate('Access was not granted, so the desk cannot read your forges.')
  })
}

// A script error would otherwise leave a click doing nothing, with nothing to see.
function showCrash(message: string): void {
  const box = document.getElementById('crash') ?? document.body.appendChild(el('pre', { id: 'crash' }))
  box.textContent = `Script error: ${message}`
}
window.addEventListener('error', event => showCrash(event.message))
window.addEventListener('unhandledrejection', event => showCrash(String(event.reason instanceof Error ? event.reason.message : event.reason)))

start().catch(error => showGate(`The desk could not start: ${error instanceof Error ? error.message : String(error)}`))
