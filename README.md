# forge-desk

[![Documentation Status](https://readthedocs.org/projects/forge-desk/badge/?version=latest)](https://forge-desk.readthedocs.io/en/latest/)

A side pane for the Claude Desktop Code tab that lists, in one grid, your open issues and pull
requests across **GitHub** and **Forgejo** (`hub.genro.com`).

New here? Read the [guide](docs/guide.md): what the statuses mean and a worked flow from
assignment to merge, with screenshots.

Each item is one line: a dot colored by its status, `repo#number`, the title (cut with an ellipsis
when long) and its last update. A click on the title opens its details: the full title as a link,
the status, forge, owner/repo, kind and assignee, and its actions.

Statuses say whose move it is, most urgent first:

| Status | Meaning |
|---|---|
| `ready` | your PR has CI green and no conflicts, and is approved — or out of draft with no review asked nor required: merge it |
| `review` | someone else's PR, review requested from you |
| `mentioned` | someone mentioned you (`@you`) and no comment of yours follows it: answer it |
| `inprogress` | your move: draft PR, changes requested, PR whose required review was never asked, PR with red CI or conflicts; issue with a commit or a linked PR. Idle work of yours stays here |
| `todo` | issue assigned to you, no commit and no linked PR |
| `waiting` | others' move: PR with a review pending from someone else, item assigned to someone else |
| `stalled` | waiting with no update for 7+ days: nudge it |
| `tobeassigned` | issue you created, nobody assigned |

A pending review request wins over an earlier "changes requested": it is the re-request after the
fixes. A review request wins over a mention; a mention wins over every other status. CI counts as green when the head commit has no checks at all.

Actions per row, each a request to Claude in a new Claude Desktop session in the local checkout
(found by scanning git remotes under `~/sviluppo`), opened through the `claude://code/new` link, so
the project's `CLAUDE.md` applies. Without a checkout, the actions on code ask whether to clone it;
the others run in the current session.
- **Solve** on issues, **Review** on other people's PRs, **Work on it** on your own PRs; Review
  posts nothing without your OK;
- **Get an update**: a read-only summary;
- **Nudge**: drafts a comment, posts only after your OK;
- **Discuss**, on `mentioned` items: Claude reads the thread, explains what the mention asks of you,
  discusses it and drafts the reply, posted only after your OK.

A `ready` PR offers only **Merge**, which needs no session: the pane reads the PR again and, if it is
still approved, green and conflict-free, offers the merge styles the repository allows (its default
highlighted). Picking one merges it at once, pinned to the head just checked; otherwise the row says
why not. On the browser board, Merge still opens a session. A `stalled` item offers only
Get an update and Nudge. A `mentioned` item offers Discuss, then its main action when it is yours
beyond the mention.

A `tobeassigned` issue offers **Assign to me** first, which needs no session either: the pane reads
the issue again and, if it is still open and nobody holds it, assigns it to you; otherwise the row
says why not. On the browser board, Assign to me opens a session.

**Select**, beside Filters, puts a checkbox on every row. With two or more rows checked, a bar above
the list offers what fits them, each with the number of rows it applies to: **Assign to me** on the
issues nobody holds, run in the pane one issue at a time; **Solve** on the issues and **Merge** on the
`ready` PRs, which open one session per repository with all its checked items. A Solve session lists
the issues, asks first whether to work on one branch with one PR or on a branch and a PR per issue,
then hands each issue to a subagent. A Merge session checks each PR again right before merging it and
skips the ones no longer ready. A filter hides a checked row from the bar as well.

At the top right of the pane, 🔄 refreshes the page (⏳ while it runs); beside it, one button switches
between the desk and Activities, showing the icon of the page it leads to (📋 desk, ⚡ Activities),
and 🌐 opens the same board as a local page,
`~/.claude/forge-desk/desk.html`, rewritten on every refresh. There too every action opens a new
Desktop session. The page holds no token. Last, 🖥 opens the [desktop app](#desktop-app).

## New session

The **+** at the top left, on both pages, opens a new Claude Desktop session without the app's
sidebar. It lists under the header the folders to start in: first the checkout of each followed
repository (see Activities), then the folders recent sessions ran in, latest first (up to eight,
worktrees left out, kept across sessions), then **Other folder…**, which opens Desktop's new
session screen to pick one there. A pick opens `claude://code/new?folder=<path>`; Desktop asks to
adopt a folder it does not know yet. The session starts in the main checkout: whether to work on a
branch or in a worktree is for that session to ask.

## Sessions

Above the grid, the desk lists the Claude sessions on this machine: **This chat**, the one you
are in, on top; then **Other sessions** in the order they started, so a row keeps its place
whatever its state (a question open, a permission prompt, a finished turn, at work) and every
session shows the same order. A session started from another one (a side session, a child
session in another folder, as Claude Desktop records it) stands indented under it, marked `↳`, at
any depth; one started from this chat stays with it on top. `▾` right after a parent's dot folds
its branch, which then shows `+n`, the sessions it hides, and how many of them wait for you; the
dots of the sessions on one level stay in line. Each row shows the session's name (Claude Desktop's title, else the desk's title
when a desk action opened it, else its first prompt's first line) and how long it has stood so.
In front of the name stands the `repo#n` the session works on, unless the name already holds it.
It is the first one found, and it stays: the issue or PR a desk action opened it on; else one a
prompt names with its repository (an issue or PR URL, `owner/repo#n`); else the first forge
command on one issue or PR the session runs (`gh`/`fj` `issue`/`pr` with a number), or the first
branch it creates named for an issue (`git switch -c fix/42-…`), in the repository the command
names or the one of the folder it ran in; else an issue or PR URL in one of its answers. A bare
`#42` is never taken, nor the branch a session finds checked out when it starts: the session's
folder is not always the repository the work is on. A click on the
name brings the session up in Claude Desktop; `▸` shows its folder and the issue or PR; `✕`, on a
waiting row or on this chat's, takes the session off the desk until its next turn. The issues and PRs follow under
their own heading, with the views and filters.

At the end of a turn, once Claude Desktop has named the session, the same `repo#n` is put in front
of the session's own title, once per item, through the app's `set_session_title` tool: a title
the app generated is replaced at once, one you set yourself is changed only if you approve.
This goes through the app's session tools rather than a `UserPromptSubmit` hook, since a managed
security plugin may send that hook's event past the user's plugins. For the same reason, a
permission prompt is caught both by `PermissionRequest` and by the app's `permission_prompt`
notification.

Every session the mod runs in writes its own row to `~/.claude/forge-desk/sessions/<id>.json`
on each change of state; the pane reads the folder every 10 seconds. A row is removed when its
session ends for good (`/clear`, exit, logout, resume), when Claude Desktop marks the session
archived, and when a clear in Desktop moved the session on to another id. A session Desktop pauses
to free memory keeps its row: it still waits for you, and a turn the pause cut short shows as
done. A running row silent for 30 minutes, or a waiting one older than 3 days, is dropped.
Sessions without the mod (cloud sessions) are not seen. A session keeps the version of the mod it
started with: a change to the mod reaches an open session when it restarts.

The link and the title come from Claude Desktop's own session files
(`~/Library/Application Support/Claude/claude-code-sessions/`), so a session still running an
earlier version of the mod opens too. That format is the app's and undocumented: where it cannot
be read, a row keeps the link and the name its session wrote.

## Activities

The pane has two pages, **Forge desk** (the grid above) and **Activities**: a feed of what happens
on the repositories you follow — pushes, branches and tags, issues and PRs opened, closed and
merged, reviews and comments — newest first, each line linked.

Follow a repository from the Activities page: pick the forge and write `owner/repo`, or paste
its URL (the host decides the forge). The list is kept across sessions, one row per repository:
its **+** opens a new session in its local checkout (`no checkout` when none is found under
`~/sviluppo`), `×` stops following. The feed sits below, folded until its line is clicked.
The forges' own "watch" is not used: on Forgejo everything is watched by default.

An event about an issue or PR offers **Follow issue** / **Follow PR**: the item joins the desk with
the `following` role and shows in Focus — also when nobody is assigned — and the pane switches to
it. Followed items are read on every refresh (by number in a GitHub GraphQL request of their own,
one REST call each on Forgejo); their status is computed as for any other item, a PR you only follow counting as
someone else's. **Unfollow** on the desk row drops it; an item found closed or merged leaves the
list on its own. Nothing is changed on the forge.

The feed is polled in the background every 2 minutes, one call per repository
(`/repos/{repo}/events` through `gh`, `/repos/{repo}/activities/feeds` on Forgejo). GitHub calls
carry the last ETag, so an unchanged feed answers 304, which does not count against the rate
limit. The browser board shows the same page on its own Activities tab: the followed
repositories, each with its **+**, above the feed.

## Time log

forge-desk records how long development sessions are active, so the time can be summed per issue
by tools that read it (p2kit's timesheets). There is no timer: a session's active time is its
turns, from the prompt to the end of the answer, plus the gap before the next prompt when it is
15 minutes or less; a longer gap is idle and left out. Subagents' turns add nothing.

Each turn appends one line to `~/.claude/timelog/<yyyy-mm-dd>.jsonl`, split at midnight:

```json
{"start":"2026-11-26T10:02:00+01:00","end":"2026-11-26T10:08:00+01:00","remote":"hub.genro.com/acme/app","ref":"#7","kind":"dev","source":"forge-desk"}
```

`remote` is the checkout's origin, so worktrees of one repository count together. `ref` is the
issue or PR a session was opened on from the desk (Solve, Review, Work on it, …), when it runs in
that item's repository; any other session has `null`. Sessions outside a repository with a remote
are not logged. The lines are contiguous intervals: sum them, never merge them by hand.

## Desktop app

The desk also runs as an app of its own, outside the Code tab: a Claude artifact installed from the
Claude desktop app (**Install as app**), with its own window, a count in the macOS menu bar and on
the Dock (items `ready`, `review` and `mentioned`), and a menu there listing them.

It shows the same grid, with the same views, filters and statuses: it runs the mod's own modules
(`refresh`, `status`, `filter`, `actions`, `assign`, `checkouts`) unchanged. **Assign to me** works
in place; the other actions open a new Desktop session in the local checkout, **Merge** included.
The list refreshes every 5 minutes.

On first start the app asks for access to the Mac (`full-access`) and for the menu bar item: it
needs them to run `gh`, read the token `fj auth` stored and scan `~/sviluppo` for checkouts.
Forgejo calls go through `curl`, since the page itself may reach no other host; the token reaches
curl on its standard input, never on a command line.

Not in the app yet: the sessions list, followed items, Activities, Select and merging in place.
The app reads the forges by itself, so it needs nothing from the mod, but the sessions it would
show are written by the mod's hooks.

`full-access` is granted only on an artifact of your own organization, so everyone publishes
their own copy: ask Claude for `/forge-desk:fd-app`. It builds the page (`node artifact/build.mjs`),
publishes or updates your artifact, declares its `desktop` capability and writes its link to
`~/.claude/forge-desk/app.json`. Then open the link in the Claude desktop app and choose
**Install as app**.

**🖥** in the pane header opens the installed app. When it is not installed the header says how
to install it, with your copy's link, or to run `/forge-desk:fd-app` first.

`artifact/shim.ts` rebuilds the mod's `$` on the artifact's desktop API; `artifact/main.ts` is
the page. The app keeps the system title bar: a hidden one with a drag strip swallowed every click.

## Development

The repository root is the plugin. Data layer: `hooks/github.ts` (`gh api graphql`, one request per
search clause plus one for the followed items, all in parallel; a clause past 100 matches reads its next pages in turn, up to GitHub's 1000), `hooks/forgejo.ts` (REST, one search per clause, one cached timeline call
per issue, and per PR its detail, reviews and head-commit status), `hooks/status.ts` (whose move it is), `hooks/activities.ts` (the followed repositories' feeds), `hooks/timelog.ts` (the time log), `hooks/launcher.ts` (the folders the + offers). Pane: `hooks/register.tsx`, filters and views in
`hooks/filter.ts` (Focus, the default: assigned to me, review requests, unanswered mentions and
followed items). A mention is unanswered while no comment of mine follows it; items there
only for an answered mention drop out.

To load it in every session, name the repository in the `env` block of `~/.claude/settings.json`:
`"CLAUDE_CODE_PLUGIN_DIRS": "<path to this repo>"`. `/forge-desk` opens the pane.

```bash
claude plugin validate .
```

```bash
claude plugin test .
```
