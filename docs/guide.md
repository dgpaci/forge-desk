# forge-desk guide

forge-desk is one grid of **your** open issues and pull requests, across GitHub and Forgejo,
inside the Claude Desktop Code tab. Each row carries a status that answers one question —
*whose move is it?* — and a few links that open a Claude session to make that move.

You stop checking two forges, a mailbox of notifications and a list of PRs: you open the desk,
read it top-down (most urgent first) and click.

The screenshots below are the browser version of the desk (🌐 in the pane) with demo data:
repositories `acme/*`, a project manager `pm-anna`, a developer `dev-marco`.

## The statuses

| Status | Whose move | What to do |
|---|---|---|
| `ready` | yours | your PR is approved (or needs no review), green, no conflicts: **Merge** |
| `review` | yours | someone asked you to review their PR: **Review** |
| `mentioned` | yours | someone wrote `@you` and you have not answered: **Discuss** |
| `inprogress` | yours | work you have started: an issue with commits or a PR, a draft, a PR with changes requested or red CI |
| `todo` | yours | an issue assigned to you, not started yet: **Solve** |
| `waiting` | someone else's | assigned to someone else, or your PR waiting for a reviewer |
| `stalled` | someone else's | waiting, but nothing moved for 7 days: **Nudge** |
| `tobeassigned` | nobody's | an issue you opened that nobody has taken |

Every action but Merge and Assign to me opens a new Claude session in your local checkout of that
repository, so the project's own rules apply. Nothing is posted or commented without your OK.
**Merge** runs in the pane: it checks the PR once more, then asks which merge style to use, and that
pick is the OK. **Assign to me**, the first action on a `tobeassigned` issue, runs in the pane too:
it checks the issue is still open and nobody's, then assigns it to you.

**Select**, beside Filters, puts a checkbox on every row, so several items take one click: with two
or more checked, a bar above the list offers Assign to me, Solve and Merge on the rows each fits.
Solve and Merge open one session per repository; a Solve session on several issues asks you first
whether they go on one branch with one PR or on a branch and a PR each, then gives each issue to a
subagent.

## A worked flow: from assignment to merge

**1. The PM assigns an issue.** Anna opens `acme/webshop#42` *Add coupon codes at checkout* and
assigns it to Marco.

**2. The developer finds it on the desk as `todo`.** No notification to dig out: it is a row on
Marco's desk: one line with its status, repo and age, and a click on it
opens the full title, who holds it and **Solve**. The same desk also tells him that one of his PRs is
`ready` to merge, that Lucia is waiting for his review, and that an issue he follows has been
`stalled` for nine days.

![The developer's desk](images/developer-desk.png)

**3. Work starts: `inprogress`.** Marco clicks **Solve**: a Claude session opens in his
checkout, reads the issue and works on a branch. As soon as the branch has a commit that
references the issue, or a PR linked to it, the row turns `inprogress`.

**4. The PR asks for review: `review` on the PM's desk.** Marco opens PR `#46` and requests a
review from Anna. On Marco's desk the PR shows `waiting` (the move is Anna's); on Anna's desk it
shows `review`, at the top. Anna clicks **Review**: Claude reviews the PR and reports the
findings to her; nothing is posted on the PR until she says so. The issue `#42`, which
Anna follows, shows `waiting` on Marco.

![The PM's desk](images/pm-desk.png)

**5. Approved and green: `ready` for the author.** Once Anna approves and CI is green with no
conflicts, the PR turns `ready` on Marco's desk. He clicks **Merge**: the pane checks once more
that it is still approved, green and conflict-free, offers the repository's merge styles, and
merges on his pick — no session needed.

**6. Done.** The PR is merged and the issue closed: both leave the desks. Nobody has to tidy
anything up.

Along the way:

- **`mentioned`** — Marco asks Anna `@pm-anna, guest checkout: keep or drop?` in an issue. It
  shows on her desk until she replies; **Discuss** explains what is being asked and drafts the
  answer.
- **`waiting` / `stalled`** — work in someone else's hands. After 7 quiet days it turns
  `stalled`, and **Nudge** drafts a polite reminder for the assignee.

## Sessions

Above the issues and PRs, the desk lists your Claude sessions on this machine. **This chat** is
the session you are in, on top, with its own `✕`. **Other sessions** follow in the order they
started, oldest first: a row never moves when its state changes, so every session shows the list
in the same order. The dot and the label say the state — a question open, a permission prompt or a
finished turn waits for you; blue is at work. A click on a name brings the session up in Claude
Desktop, and the list is read again as you get there. A finished turn does not always mean the
session still needs you: `✕` takes a waiting session, or the one you are in, off the desk, and it
comes back at its next turn.

A session started from another one — a side session, or a child session opened in another
folder — stands indented right under the session it came from, marked `↳`, in the order they
started, at any depth; one started from this chat stays with it on top. Claude Desktop records the
link, so a session started some other way has none, and one whose parent has left the list stands
on its own. `▾` right after a parent's dot folds its branch, and the dots of the sessions on one
level stay in line: folded, the parent shows `+n`, the sessions it hides, and how many of them
wait for you, so a question asked in a folded branch is not lost. `▸` opens it again.

Each row names the issue or PR its session works on, as `repo#n` in front of its title: the item
a desk action opened it on, else the first one the session names with its repository — in your
prompt (`owner/repo#42`, a URL), in a `gh`/`fj` command or a new `fix/42-…` branch, in an answer.
The first one found stays. A bare `#42` is not enough, since the session's folder may not be the
repository the work is on; a session with no such reference shows none. The session's own title in
Claude Desktop gets the same prefix at the end of a turn; if you renamed the session yourself, the
app asks you first.

A session Claude Desktop pauses to free memory stays listed, since it still waits for you; one
you archive, clear or exit leaves the list. A session keeps the version of the mod it started
with, so a change to the mod reaches an open session when it restarts.

## New session

The **+** at the top left opens a new Claude Desktop session, so the app's sidebar can stay
closed. It lists the checkouts of the repositories you follow, then the folders your recent
sessions ran in, then **Other folder…** for Desktop's own pick. A click opens the session there.

## Activities

The ⚡ button at the top right switches to **Activities**. On top, the repositories you follow, one
per row, each with a **+** that opens a new session in its local checkout. Below, folded until you
click it, a feed of what happens on them — pushes, branches, tags, issues and PRs opened,
reviewed, merged — newest first. In the pane, follow a repository by writing `owner/repo` or
pasting its URL. An event about an
issue or PR offers **Follow**: the item joins your desk even if it is not assigned to you, which
is how a PM keeps an eye on an issue handed to a developer.

![Activities](images/activities.png)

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

## With p2kit

forge-desk is the desk of **one person**: what is on my plate. [p2kit](https://github.com/dgpaci/p2kit)
is the desk of **the project**: the PM groups issues and PRs into work packages, plans stages and
reports to the board. The two meet on the issue — the row Marco sees as `todo` is, on the project
desk, part of a work package; when the branch is run with the phased workflow plugin (`wf`), the
work package also shows the workflow's phases as they are completed.
