---
name: fd-app
description: Publish or update the user's own copy of the Forge desk desktop app — the Claude artifact built from this plugin's artifact/ folder, which reads GitHub and Forgejo with gh and the fj token on the user's Mac — and record its link in ~/.claude/forge-desk/app.json so 🖥 in the Forge desk pane opens it. Use when the user asks to install, set up, publish, update or reinstall the forge desk desktop app, or asks for /fd-app.
---

# Publish the Forge desk desktop app

The desktop app runs `gh`, reads the token `fj auth` stored and scans `~/sviluppo` for checkouts,
which needs the `full-access` permission of the artifact `desktop` capability. That permission is
granted only on an artifact of the user's own organization, so every user publishes **their own
copy**: never point a user at someone else's artifact.

The page is built from `artifact/` in this plugin's root, two folders above this skill's base
directory. It carries no data: it reads the forges each time it runs.

## Steps

1. Build the page: `node <plugin root>/artifact/build.mjs`. It writes
   `<plugin root>/artifact/dist/index.html`. Stop and report if it fails.
2. Read `~/.claude/forge-desk/app.json` (`{ "slug", "url" }`) if it exists.
3. **Update** — with a slug there, call `get_artifact` on it.
   - If it answers, republish with `publish_files`: `slug`, `base_version` from that answer,
     `shared_live` when its read value is `users`, `org` or `public`, and
     `files: [{ "as": "index.html", "path": "<plugin root>/artifact/dist/index.html" }]`. Keep
     title and icon. Then `read_declaration`: if `desktop` is not declared, call
     `declare_capabilities` with `{ "desktop": {} }`.
   - If it is gone, deleted or not the user's, go on as for a new one.
4. **New** — call `publish_files` with no slug, `title: "Forge desk"`, `icon: "list"` and the same
   file, then `declare_capabilities` on the new slug and version with `{ "desktop": {} }` (publish
   first, then declare).
5. Write `~/.claude/forge-desk/app.json` as `{ "slug": "<slug>", "url": "<url>" }`, two-space JSON
   with a final newline. Leave the other files of `~/.claude/forge-desk/` alone.
6. Tell the user, in a few lines:
   - the link;
   - first time: open the link in the Claude desktop app, choose **Install as app**, then in the
     app press **Allow access** (access to the Mac and the menu bar item);
   - an update reaches an installed app the next time it opens, and asks for access again once;
   - from then on 🖥 in the Forge desk pane opens it.

The artifact starts private to the user; do not share it, and never add forge data or tokens to
the page.
