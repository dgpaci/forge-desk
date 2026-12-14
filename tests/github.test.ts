import type { EngineInterface } from 'claude-code'
import { expect, test } from 'claude-code/testing'

import { buildQueries, fetchGithub, parseGithub } from '../hooks/github'
import type { GithubResponse } from '../hooks/github'

const issue = (number: number, timeline: object[], updatedAt = '2026-10-29T10:00:00Z') => ({
  __typename: 'Issue', number, title: `issue ${number}`, url: `https://github.com/acme/app/issues/${number}`,
  updatedAt, repository: { nameWithOwner: 'acme/app' }, author: { login: 'me' },
  assignees: { nodes: [{ login: 'me' }] }, timelineItems: { nodes: timeline },
})
const pr = {
  __typename: 'PullRequest', number: 9, title: 'pr', url: 'https://github.com/acme/app/pull/9',
  updatedAt: '2026-10-28T10:00:00Z', isDraft: false, reviewDecision: 'APPROVED', mergeable: 'UNKNOWN',
  repository: { nameWithOwner: 'acme/app' }, author: { login: 'me' }, assignees: { nodes: [] },
  reviewRequests: { nodes: [{ requestedReviewer: { login: 'bob' } }, { requestedReviewer: { slug: 'core' } }] },
  commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
}
const search = (nodes: object[], issueCount = nodes.length) => ({ issueCount, nodes })

test('one query per clause, each with its search alone', async () => {
  const queries = buildQueries()
  expect(queries.map(query => query.match(/(\w+): search\(/g))).toEqual(
    ['assigned', 'created', 'prAssigned', 'prCreated', 'reviews', 'mentioned'].map(alias => [`${alias}: search(`]),
  )
})

test('items are merged across clauses and their timeline read', async () => {
  const response = {
    data: {
      viewer: { login: 'me' },
      assigned: search([issue(1, [{ __typename: 'ReferencedEvent', commit: { oid: 'abc' } }])]),
      created: search([
        issue(1, [{ __typename: 'ReferencedEvent', commit: { oid: 'abc' } }]),
        issue(2, [{ __typename: 'CrossReferencedEvent', source: { __typename: 'PullRequest' } }], '2026-10-30T10:00:00Z'),
        issue(3, [{ __typename: 'CrossReferencedEvent', source: { __typename: 'Issue' } }]),
      ], 120),
      prAssigned: search([]),
      prCreated: search([pr]),
      reviews: search([]),
    },
  } as unknown as GithubResponse

  const { me, items, errors } = parseGithub(response)

  expect(me).toBe('me')
  expect(items.map(item => item.number)).toEqual([2, 1, 3, 9])
  expect(items.find(item => item.number === 1)?.hasCommits).toBe(true)
  expect(items.find(item => item.number === 2)?.hasLinkedPr).toBe(true)
  expect(items.find(item => item.number === 3)?.hasLinkedPr).toBe(false)
  expect(items.find(item => item.number === 9)).toMatchObject({
    kind: 'pr', reviewDecision: 'approved', requestedReviewers: ['bob', 'core'], isMergeable: true, isCiGreen: true,
  })
  expect(items.find(item => item.number === 1)).toMatchObject({ reviewDecision: 'none', isCiGreen: false })
  expect(errors).toEqual(['created: showing 3 of 120'])
})

test('a red check and a conflict are read off the PR', async () => {
  const red = { ...pr, reviewDecision: 'CHANGES_REQUESTED', mergeable: 'CONFLICTING', commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE' } } }] } }
  const { items } = parseGithub({
    data: { viewer: { login: 'me' }, prCreated: search([red]) },
  } as unknown as GithubResponse)

  expect(items[0]).toMatchObject({ reviewDecision: 'changes', isMergeable: false, isCiGreen: false })
})

test('a GraphQL error comes back as an error, not a crash', async () => {
  expect(parseGithub({ errors: [{ message: 'Bad credentials' }] })).toEqual({ me: '', items: [], errors: ['Bad credentials'], closed: [] })
})

test('a mention is read off the thread, an answered one drops out', async () => {
  const thread = (number: number, comments: object[]) => ({
    ...issue(number, []), assignees: { nodes: [] }, author: { login: 'bob' }, body: 'opening',
    comments: { nodes: comments },
  })
  const comment = (login: string, body: string, url: string) => ({ url, body, author: { login } })
  const { items } = parseGithub({
    data: {
      viewer: { login: 'me' },
      created: search([issue(3, [])]),
      mentioned: search([
        thread(1, [comment('ann', 'cc @me', 'c1')]),
        thread(2, [comment('ann', 'cc @me', 'c2'), comment('me', 'done', 'c3')]),
        { ...thread(3, [comment('ann', 'and @me?', 'c4')]), author: { login: 'me' }, assignees: { nodes: [{ login: 'me' }] } },
      ]),
    },
  } as unknown as GithubResponse)

  expect(items.map(item => [item.number, item.mentionUrl])).toEqual([[3, 'c4'], [1, 'c1']])
  expect(items.find(item => item.number === 3)?.roles).toEqual(['author', 'mentioned'])
  expect(buildQueries().filter(query => query.includes('comments(last: 50)'))).toHaveLength(1)
})

test('followed items are read by number; an open one joins the list, a closed one is reported', async () => {
  const following = [{ forge: 'github', repo: 'acme/app', number: 4 }, { forge: 'github', repo: 'acme/lib', number: 5 }] as const
  const queries = buildQueries([...following])
  expect(queries).toHaveLength(7)
  const query = queries.at(-1)!
  expect(query.includes('follow0: repository(owner: "acme", name: "app") { issueOrPullRequest(number: 4)')).toBe(true)
  expect(query.includes('follow1: repository(owner: "acme", name: "lib") { issueOrPullRequest(number: 5)')).toBe(true)

  const open = { ...issue(4, []), state: 'OPEN', author: { login: 'bob' }, assignees: { nodes: [] }, comments: { nodes: [] }, body: '' }
  const closed = { ...issue(5, []), state: 'CLOSED' }
  const { items, closed: gone } = parseGithub({
    data: { viewer: { login: 'me' }, follow0: { issueOrPullRequest: open }, follow1: { issueOrPullRequest: closed } },
  } as unknown as GithubResponse, [...following])

  expect(items.map(item => [item.number, item.roles])).toEqual([[4, ['following']]])
  expect(gone).toEqual([following[1]])
})

test('a clause past 100 matches is read page after page, and no error is left', async () => {
  const ran = (data: object) => ({ exitCode: 0, stdout: JSON.stringify({ data }), stderr: '' })
  const page = (from: number, to: number, endCursor: string | null) => ({
    issueCount: 116,
    pageInfo: { hasNextPage: endCursor !== null, endCursor },
    nodes: Array.from({ length: to - from }, (_, at) => issue(from + at, [])),
  })
  const asked: string[] = []
  const run = async (argv: string[]) => {
    const query = argv.at(-1) ?? ''
    const alias = /(\w+): search\(/.exec(query)?.[1] ?? ''
    if (alias !== 'created') return ran({ viewer: { login: 'me' }, [alias]: { issueCount: 0, nodes: [] } })
    asked.push(/after: "(\w+)"/.exec(query)?.[1] ?? 'first')
    return ran({ viewer: { login: 'me' }, created: query.includes('after:') ? page(100, 116, null) : page(0, 100, 'c100') })
  }

  const { items, errors } = await fetchGithub({ process: { run } } as unknown as EngineInterface)

  expect(asked).toEqual(['first', 'c100'])
  expect(items).toHaveLength(116)
  expect(errors).toEqual([])
})
