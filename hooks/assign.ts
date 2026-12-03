import type { EngineInterface } from 'claude-code'

import { getJson, HOST, readToken, sendJson } from './forgejo'
import { runGh } from './github'
import type { Item } from './model'

// The issue as read again right before assigning it.
export type AssignRead = { me: string; isOpen: boolean; assignees: string[] }

/** Why the issue read as `fresh` is no longer to be assigned; undefined when it still is. */
export function getAssignBlocker(fresh: AssignRead): string | undefined {
  if (!fresh.isOpen) return 'it is no longer open'
  if (fresh.assignees.length > 0) return `it is assigned to ${fresh.assignees.join(', ')} now`

  return undefined
}

const GITHUB_READ = `query($owner: String!, $name: String!, $number: Int!) { viewer { login }
  repository(owner: $owner, name: $name) { issue(number: $number) { state assignees(first: 10) { nodes { login } } } } }`

export type GithubAssignRead = {
  data?: {
    viewer: { login: string }
    repository: { issue: { state: string; assignees: { nodes: { login: string }[] } } | null } | null
  }
  errors?: { message: string }[]
}

async function readGithub($: EngineInterface, item: Item): Promise<AssignRead> {
  const [owner = '', name = ''] = item.repo.split('/')
  const answer = JSON.parse(await runGh($, [
    'api', 'graphql', '-f', `query=${GITHUB_READ}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${item.number}`,
  ])) as GithubAssignRead
  const issue = answer.data?.repository?.issue
  if (!answer.data || !issue) throw new Error(answer.errors?.[0]?.message ?? 'the issue was not found')

  return { me: answer.data.viewer.login, isOpen: issue.state === 'OPEN', assignees: issue.assignees.nodes.map(one => one.login) }
}

/**
 * Assigns `item` to me, after reading it again: still open and still nobody's. Returns my login;
 * throws with the reason when the issue changed or the forge refuses.
 */
export async function assignToMe($: EngineInterface, item: Item): Promise<string> {
  if (item.forge === 'github') {
    const fresh = await readGithub($, item)
    const reason = getAssignBlocker(fresh)
    if (reason) throw new Error(reason)
    await runGh($, ['issue', 'edit', String(item.number), '-R', item.repo, '--add-assignee', fresh.me])

    return fresh.me
  }
  const token = await readToken($)
  if (!token) throw new Error(`no ${HOST} token: run fj auth login`)
  const path = `/repos/${item.repo}/issues/${item.number}`
  const [me, issue] = await Promise.all([
    getJson<{ login: string }>($, token, '/user'),
    getJson<{ state: string; assignees: { login: string }[] | null }>($, token, path),
  ])
  const reason = getAssignBlocker({ me: me.login, isOpen: issue.state === 'open', assignees: (issue.assignees ?? []).map(one => one.login) })
  if (reason) throw new Error(reason)
  await sendJson($, token, 'PATCH', path, { assignees: [me.login] })

  return me.login
}
