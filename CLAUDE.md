# forge-desk

A Claude Code mod (plugin with a hooks module) that shows a side pane in the Claude Desktop
Code tab: one grid of the user's open issues and PRs across GitHub and Forgejo
(`hub.genro.com`), with a computed status and click actions.

## Maintainer

dgpaci (Davide Paci) — owns the repo and reviews its PRs.

## Target branch for PRs

`main`.

## Language

English for issues, PRs, review comments, code comments and documentation. Identifiers and
commit messages are English as everywhere. Conversations with the user stay in Italian.

## Forge

GitHub, public repo `dgpaci/forge-desk` (MIT), CLI `gh`. Not a Softwell repo: Claude attribution in
commits and PRs is allowed.

The mod itself talks to two forges:
- GitHub through `gh` (search API);
- Forgejo `hub.genro.com` through its REST API, with the token `fj auth` stored in
  `keys.json` (`.hosts["hub.genro.com"].token`): on macOS in
  `~/Library/Application Support/forgejo-cli.forgejo-cli/`, on Linux in
  `$XDG_DATA_HOME/forgejo-cli/` (`~/.local/share/forgejo-cli/` by default). Read it at runtime;
  never print it, log it or write it to a file.

## Guidelines

- Ask the user whether a new branch should be a worktree or a plain branch.
- Branches: `feature/<n>-<desc>`, `fix/<n>-<desc>`. Commits reference their issue
  (`Refs #n` / `Closes #n`).
- Reference mod in the same style: `~/sviluppo/claude/claude-phased-workflow/plugins/wf-bar`.

## Desktop app artifact

`artifact/` builds the desk as a Claude artifact installed as a desktop app (see the README).
dgpaci's copy is the artifact `72b65b77-dd00-45ba-a760-e9f59ac923de`, capability `desktop`
declared. After a change to `artifact/` or to the modules it imports: `node artifact/build.mjs`,
type-check with `artifact/tsconfig.json`, then republish `artifact/dist/index.html` to that slug
with `publish_files`.

Keep the system title bar (`titleBarStyle: 'default'`): with `hiddenInset`, a `dragHeight` strip
and `app-region: drag` on the header, no click reached the page in the installed app (found
2026-12-11). Script errors show in a red banner at the bottom, so a broken click is visible.
