import type { EngineInterface } from 'claude-code'

// The slice of the artifact's `desktop` API the engine below needs.
export type Desktop = {
  fs: {
    readFile(path: string, encoding: 'utf8'): Promise<string>
    writeFile(path: string, data: string, encoding?: 'utf8'): Promise<void>
    readdir(path: string): Promise<{ name: string }[]>
    exists(path: string): Promise<boolean>
    mkdir(path: string, options?: { recursive?: boolean }): Promise<void>
    rm(path: string, options?: { force?: boolean }): Promise<void>
  }
  childProcess: {
    exec(command: string, options?: { timeout?: number; input?: string }): Promise<{ stdout: string; stderr: string; code: number | null }>
  }
  os: { homedir(): Promise<string> }
}

// The app's shell may not see Homebrew: gh, fj and a recent curl live there.
const PATH = 'export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"; '
const MAX_RUNNING = 12
const STORE_PREFIX = 'forge-desk:'

/** One shell word. */
export const quote = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`

/**
 * The mod's `$` rebuilt on the artifact's desktop API, so the pane's own data layer runs unchanged:
 * commands through `childProcess.exec`, HTTP through curl (the page itself may fetch no other host),
 * the store in localStorage.
 */
export function makeEngine(desktop: Desktop): EngineInterface {
  const { fs, childProcess } = desktop
  let home = ''
  const getHome = async (): Promise<string> => home || (home = await desktop.os.homedir())

  // The artifact holds 32 slots for running processes: keep well under them.
  let running = 0
  const queue: (() => void)[] = []
  async function slot<T>(work: () => Promise<T>): Promise<T> {
    if (running >= MAX_RUNNING) await new Promise<void>(resolve => queue.push(resolve))
    running++
    try {
      return await work()
    } finally {
      running--
      queue.shift()?.()
    }
  }

  async function tempPath(): Promise<string> {
    const dir = `${await getHome()}/.claude/forge-desk/app-tmp`
    await fs.mkdir(dir, { recursive: true })

    return `${dir}/${Date.now()}-${Math.random().toString(36).slice(2)}`
  }

  // stdout goes through a file of the app's own: exec caps what it hands back, and a GraphQL answer is large.
  async function run(argv: string[], options: { timeoutMs?: number; input?: string } = {}) {
    const out = await tempPath()
    try {
      const result = await slot(() =>
        childProcess.exec(`${PATH}${argv.map(quote).join(' ')} > ${quote(out)}`, { timeout: options.timeoutMs ?? 60000, input: options.input }),
      )
      const stdout = (await fs.exists(out)) ? await fs.readFile(out, 'utf8') : ''

      return { exitCode: result.code ?? 1, stdout, stderr: result.stderr }
    } finally {
      fs.rm(out, { force: true }).catch(() => undefined)
    }
  }

  // Headers reach curl on stdin, so a token never shows on a command line.
  async function fetchVia(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
    const argv = ['curl', '-sS', '-X', init.method ?? 'GET', '-H', '@-', '-w', '\n%{http_code}', url]
    const bodyFile = init.body === undefined ? undefined : await tempPath()
    if (bodyFile) {
      await fs.writeFile(bodyFile, init.body ?? '', 'utf8')
      argv.push('--data-binary', `@${bodyFile}`)
    }
    try {
      const headers = Object.entries(init.headers ?? {}).map(([name, value]) => `${name}: ${value}\n`).join('')
      const { exitCode, stdout, stderr } = await run(argv, { input: headers })
      if (exitCode !== 0) throw new Error(stderr.trim().split('\n')[0] || `curl exited with ${exitCode}`)
      const cut = stdout.lastIndexOf('\n')
      const status = Number(stdout.slice(cut + 1))

      return { status, ok: status >= 200 && status < 300, headers: {}, text: stdout.slice(0, cut) }
    } finally {
      if (bodyFile) fs.rm(bodyFile, { force: true }).catch(() => undefined)
    }
  }

  const storage = (): Storage | undefined => {
    try {
      return window.localStorage
    } catch {
      return undefined
    }
  }
  const memory = new Map<string, unknown>()

  const engine = {
    process: { run },
    http: { fetch: fetchVia },
    fs: {
      // A missing file rejects as the engine's own read does, ` failed: ENOENT` last.
      read: async (path: string) => {
        if (!(await fs.exists(path))) throw new Error(`$.fs.read(${path}) failed: ENOENT`)
        return fs.readFile(path, 'utf8')
      },
      write: (path: string, data: string) => fs.writeFile(path, data, 'utf8'),
      exists: (path: string) => fs.exists(path),
      list: async (path: string) => (await fs.readdir(path)).map(entry => entry.name),
    },
    env: { get: async (name: string) => (name === 'HOME' ? getHome() : undefined) },
    clock: { now: async () => Date.now() },
    store: {
      get: async (key: string) => {
        const raw = storage()?.getItem(STORE_PREFIX + key)
        return raw == null ? memory.get(key) : JSON.parse(raw)
      },
      set: async (key: string, value: unknown) => {
        memory.set(key, value)
        try {
          storage()?.setItem(STORE_PREFIX + key, JSON.stringify(value))
        } catch {
          // A full or missing storage keeps the value in memory only.
        }
      },
      delete: async (key: string) => {
        memory.delete(key)
        storage()?.removeItem(STORE_PREFIX + key)
      },
      keys: async () => [...memory.keys()],
    },
    ui: { log: (...args: unknown[]) => console.log(...args) },
  }

  return engine as unknown as EngineInterface
}
