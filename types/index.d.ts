export type Forge = 'github' | 'forgejo'
export type Kind = 'issue' | 'pr'
// Whose move it is, most urgent first: mine (ready, review, mentioned, inprogress, todo), others'
// (waiting, stalled), nobody's yet (tobeassigned).
export type Status = 'ready' | 'review' | 'mentioned' | 'inprogress' | 'todo' | 'waiting' | 'stalled' | 'tobeassigned'
// 'required': branch protection wants an approval no one has given yet (GitHub only).
export type ReviewDecision = 'approved' | 'changes' | 'required' | 'none'
// Why the item is in the list: the clauses of the selection that matched it, or
// `following` for an item followed from the Activities page.
export type Role = 'assignee' | 'author' | 'reviewer' | 'mentioned' | 'following'

// One open issue or PR, normalised across forges. `hasCommits` and
// `hasLinkedPr` come from the issue timeline; for PRs they stay false.
// The review fields are for PRs: `requestedReviewers` holds the reviews still
// pending, and `isMergeable` / `isCiGreen` stay false on issues. `mentionUrl` points at the
// latest mention of me nobody has answered with a comment of mine since; '' when there is none.
export type Item = {
  forge: Forge
  repo: string
  number: number
  kind: Kind
  title: string
  url: string
  updatedAt: string
  author: string
  assignees: string[]
  isDraft: boolean
  reviewDecision: ReviewDecision
  requestedReviewers: string[]
  isMergeable: boolean
  isCiGreen: boolean
  hasCommits: boolean
  hasLinkedPr: boolean
  mentionUrl: string
  roles: Role[]
  status: Status
}

// What the pane shows: an empty list means no restriction on that field.
export type Filter = {
  roles: Role[]
  statuses: Status[]
  forges: Forge[]
  text: string
}

// The last refresh: when it ended, what went wrong, whether one is running.
export type Meta = { refreshedAt: number; errors: string[]; isLoading: boolean }

// A repository whose activity the Activities page shows.
export type Followed = { forge: Forge; repo: string }

// An issue or PR followed from the Activities page: the desk reads it on every refresh.
export type FollowedItem = { forge: Forge; repo: string; number: number }

// One event on a followed repository, normalised across forges: `actor` did
// `verb` on `target` (an issue or PR title, a branch), `url` opens it. `number` and
// `kind` name the issue or PR the event is about; 0 and '' when it is about none.
export type Activity = {
  id: string
  forge: Forge
  repo: string
  actor: string
  verb: string
  target: string
  url: string
  createdAt: string
  number: number
  kind: Kind | ''
}

// The three pages of the pane: the Claude sessions, the issues and PRs, the followed repositories.
export type Page = 'sessions' | 'desk' | 'activities'

// A merge style both forges know.
export type MergeMethod = 'merge' | 'squash' | 'rebase'

// The merge under way on one PR of the desk, by item key; '' when none. `checking` reads the PR
// again, `confirm` offers the styles the repo allows, `running` merges, `failed` says why it did not.
// `sha` and `deleteBranch` carry what the check saw to the merge.
export type MergeState = {
  key: string
  phase: 'checking' | 'confirm' | 'running' | 'failed'
  text: string
  methods: MergeMethod[]
  preferred: MergeMethod | ''
  sha: string
  deleteBranch: boolean
}

// The assignment under way on one issue of the desk, by item key; '' when none. `running` reads
// the issue again and assigns it, `failed` says why it did not.
export type AssignState = { key: string; phase: 'running' | 'failed'; text: string }

// The Select bar's last run of Assign to me on several issues: under way, or what came of it.
export type BulkState = { isRunning: boolean; isFailed: boolean; text: string }

// Where a Claude session on this machine stands: mid-turn, or waiting for me on a question,
// a permission prompt, or a finished turn.
export type SessionState = 'running' | 'question' | 'permission' | 'done'

// Where a session's `item` comes from: the desk action that opened it, a reference naming its
// repository in a prompt, a forge command or a new branch the session ran, or a reference naming
// its repository in an answer.
export type ItemSource = 'desk' | 'prompt' | 'command' | 'answer'

// One Claude session, as it published itself under ~/.claude/forge-desk/sessions. `item` is the
// `owner/repo#n` it works on, the first one found, '' when none is; `itemFrom` says how it was found
// (absent on rows of earlier versions, whose item came from the desk). `link` opens it in Claude Desktop, ''
// outside it. `since` is when `state` began, `seenAt` when the session last wrote the row.
// `titledFor` is the item whose reference the session's title was given, once. `parentId` is the id
// of the session this one was started from, as Claude Desktop records it; never written to the file.
export type SessionRow = {
  id: string
  title: string
  project: string
  cwd: string
  item: string
  itemFrom?: ItemSource
  link: string
  state: SessionState
  since: number
  seenAt: number
  // When the session wrote its first row: the place it keeps in the list. Missing on rows of earlier versions.
  startedAt?: number
  titledFor?: string
  parentId?: string
}

declare module 'claude-code' {
  interface PluginState {
    'forge-desk': {
      items: Shaped<Item[]>
      filter: Shaped<Filter>
      showFilters: Shaped<boolean>
      meta: Shaped<Meta>
      page: Shaped<Page>
      followed: Shaped<Followed[]>
      activities: Shaped<Activity[]>
      activityMeta: Shaped<Meta>
      followDraft: Shaped<Followed>
      followedItems: Shaped<FollowedItem[]>
      merging: Shaped<MergeState>
      assigning: Shaped<AssignState>
      expanded: Shaped<string>
      sessions: Shaped<SessionRow[]>
      // The ids of the sessions whose child sessions are folded under them.
      folded: Shaped<string[]>
      selecting: Shaped<boolean>
      selected: Shaped<string[]>
      bulk: Shaped<BulkState>
      // Whether the + under the header shows the folders a new session can start in.
      launching: Shaped<boolean>
      // Whether the Activities page shows its feed below the followed repositories.
      showFeed: Shaped<boolean>
      // Why 🖥 could not open the desktop app, and what to do instead; '' once it opened.
      appNotice: Shaped<string>
    }
  }
}
