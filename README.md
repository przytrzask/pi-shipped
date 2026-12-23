# pi-shipped

Draft a portfolio Shipped log from public GitHub activity. Local TypeScript CLI, Pi Durable 1.10.0, SQLite, Effect Schema. No website runtime changes.

## Run

Use Node 24.18+ (`fnm use`), pnpm 11, authenticated `gh` and Pi with OpenAI OAuth (`pi auth check --provider openai`), or `OPENAI_API_KEY`. The default model is `gpt-6.3-astra`; override with `SHIPPED_MODEL`. Model calls may consume quota. Keep `portfolio` next to this checkout or set `SHIPPED_PORTFOLIO`.

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm shipped sweep --repo portfolio --discover-only
pnpm shipped sweep --repo portfolio --dry-run
pnpm shipped sweep
pnpm shipped pending
pnpm shipped history
```

`--discover-only` lists dates and proof URLs without model calls. `--dry-run` calls the model but doesn't save drafts, conversations or processing decisions. Default: last seven rolling days, all public non-fork repos owned by the authenticated user, plus their merged PRs to other people's public repos. Backfill with `sweep --days 30` (1–90). Run a backfill after long interruptions. Large histories can hit GitHub rate limits; narrow the window or select a repo by short name.

Review the exact text, claims and proof URLs in `pending`. Each accomplishment has a content key. Use these commands with real keys:

```sh
pnpm shipped edit KEY --what "Shortened preview stalls" --impact "Reduced playback stalls in the measured test."
pnpm shipped reject KEY
pnpm shipped approve KEY1,KEY2
```

Editing a headline or impact rotates its key; inspect the new draft before approving. Rejections leave sources processed. The last 20 decisions (including before/after wording) are supplied to the model as editorial examples, not evidence. Keep edits public-safe. Pending and submitted entries and curated repository headlines, impact, dates and skills inform semantic duplicate detection. Exact duplicate headlines in that context are skipped. Existing pending batches are split once, preserving the original in history.

Approval **pushes a branch and opens a PR on przytrzask/portfolio**, not a merge or deploy. Select all related keys together to avoid competing PRs for the same week. A detached worktree from origin/main groups selections by Saturday–Friday, appending to compatible curated files or creating new ones. Conflicting proof, headlines or weekly headers stop publication. The publisher runs a frozen install, checks, tests and regular hooks. Retry the same selection after a failed push or PR creation. History tracks submissions, not subsequent PR outcomes.

## Interactive Pi review

After building, run `node scripts/install-extension.mjs` once with Node 24, then `/reload` and `/shipped` in interactive Pi. This creates a loader at `~/.pi/agent/extensions/shipped.ts` without overwriting existing files. Remove that loader to uninstall. Reinstall after moving the checkout or changing Node paths.

Use ↑/↓ to navigate, Space to mark multiple drafts, **a** to approve, **r** to reject, **e** to edit the highlighted headline or impact, **p** to open GitHub evidence, **s** to sweep, and **q** to close. Approval and rejection apply to marked drafts if any, otherwise the highlighted one. Approval asks for confirmation before pushing a branch and opening a PR. No model is called just to review the queue.

## Daily drafts on macOS

```sh
node scripts/schedule.mjs preview | plutil -lint -
node scripts/schedule.mjs install
node scripts/schedule.mjs remove
```

Install and remove are alternatives. Install only after a successful manual sweep. The launch agent runs the compiled CLI at 22:00 local time while logged in, with default settings and Pi OAuth. It records the current Node path and PATH, not shell credentials. Rebuild with `pnpm build` after edits. Reinstall after moving the repo or changing Node paths. Logs: `~/Library/Logs/pi-shipped/`. The scheduler cannot approve a draft.

## Data and recovery

GitHub CLI collects your merged PRs and direct default-branch commits, omitting commits already covered by your merged PRs. In repos you don't own it collects only your merged PRs. Public titles, truncated descriptions/messages, changed filenames and line counts plus curated context and editorial examples are sent to the model. No raw patches, private repositories or checkout source are requested. Use only with public-safe metadata. The model has no tools. The program binds its source indices to GitHub dates and URLs and rejects malformed output. Review remains necessary.

State lives in `~/.local/state/pi-shipped/` (`SHIPPED_STATE` to override). A transaction records the batch and draft together. Unfinished evidence waits for new activity in its repo. Previously processed URLs don't trigger model calls. Each repository prompt has a separate durable SQLite session and stable request ID so an identical interrupted batch can reuse work. Changed inputs produce new prompts. Terminal model errors or invalid output are retried on the next sweep. Keep state and logs private; deleting state forgets decisions and can cause duplicate proposals.
