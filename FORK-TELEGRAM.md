# OpenClaw with Telegram buttons inside messages (private fork branch)

Branch `sensei/telegram-rich-buttons` of [sensei-woo/openclaw](https://github.com/sensei-woo/openclaw):
the upstream release tag the gateway runs (now `v2026.12.12`) plus our Telegram commits. It runs on
the Oracle gateway in place of the stock npm `openclaw` package. Asked for by the owner on
2026-12-19 (voice note to CISCO, about 11:04 pm ET).

## Why a whole-core fork, not a plugin fork

Telegram is bundled in core (`extensions/telegram`, shipped inside `dist/`), unlike Discord, which
is the separate npm package `@openclaw/discord` and is forked as `sensei-woo/openclaw-discord`.
Its code is split across core's content-hashed chunks, and a source build does not reproduce the
published `dist/` byte for byte (2,407 changed and 4,271 renamed files for a one-feature change),
so there is no small set of files to overlay. A `plugins.load.paths` copy with id `telegram` would
load as an external plugin, which is fenced and cannot carry owner authority. So the fork is the
full `openclaw` package of the same version, built and packed from this branch and installed the
way a release is.

## What the branch adds

All of it is in `extensions/telegram/src` plus one key in `src/config/types.telegram.ts`.

- **`channels.telegram.richButtons`** (also per account; needs `richMessages: true`; default off).
  Each presentation `buttons`/`select` block becomes a Bot API 10.3 button row
  (`RichBlockButtons`) at its own place in the rich message, under the block before it, instead of
  joining the keyboard below the message. One report can carry a row per item.
  - `rich-button-rows.ts`: rows travel through the markdown -> rich-block pipeline as
    `<tg-button-row data-row=… data-sig=…>` HTML islands. `data-row` is the hex JSON of the
    buttons `button-types.ts` already built and sanitized; `data-sig` is an HMAC with a
    per-process key, so agent-authored text cannot mint callback buttons. An unsigned or
    tampered row, or one queued before a restart and sent after it, renders as its labels.
  - `interactive-fallback.ts`: `canonicalizeTelegramPresentationPayload(…, {richButtons})` puts
    the island where the control block was; every presentation call site passes the flag.
- **Single-use presses** (`callback-press.ts`, `rich-buttons.ts`), with richButtons on.
  - An agent button press is claimed in plugin state (`telegram.button-presses`, 30 days,
    `registerIfAbsent`) before the turn starts. A rich row is claimed per row, a keyboard per
    message.
  - Then the pressed row (rich) or the whole keyboard greys out in place with native disabled
    buttons, the pressed one marked `✓`. Stock removes the keyboard instead.
  - A repeat press (fast double tap, a press after a restart, a replayed update) starts no turn.
    Once a button is greyed, Telegram itself also refuses its data (`DATA_INVALID`).
  - A message holding blocks that cannot be sent back as input (photos and other media) is not
    re-rendered; its buttons stay visible and only the claim guards them.
  - Ephemeral messages are edited with `editEphemeralMessageText`/`…ReplyMarkup`.
- **Ephemeral sends**: the message tool's `send` takes `ephemeralTo` (a member's numeric user id).
  The message goes out with `ephemeral_message_parameters.receiver_user_id`, plain, rich and media
  alike. Groups only, and the bot must be an admin there (Bot API rule; otherwise only within 15 s
  of a callback or ephemeral command). An ephemeral message has `message_id` 0 and never joins the
  group's shared history or other members' prompt context.
- **Agent prompt**: with richButtons on, the Telegram formatting rules tell the agent that control
  blocks land in place and that a pressed row greys out.

Not built: ephemeral commands (`BotCommand.is_ephemeral`; the reply to one must be ephemeral too,
within 15 s or as an admin, which needs a reply-path change), and a "show me privately" button
that answers a tap with an ephemeral reply via `callback_query_id` (possible within 15 s of the
tap, without admin rights).

## Continue on a stopped run (`sensei/abort-continue`, owner ask 2026-12-21)

"⚙️ Agent was aborted." gets a **▶️ Continue** button on Discord and Telegram. Pressing it resumes
the stopped run in the same session, with its transcript. Code: `src/auto-reply/reply/abort-continue.ts`
(tests beside it), hooked into the two Stop reply paths (`dispatch-from-config.prepare-operation.ts`
fast abort, `commands-session-abort.ts`) and, for the press, into `prepareDispatchOperation` right
after the fast abort. Channel pre-checks: `extensions/telegram/src/abort-continue-press.ts` here and
`src/monitor/abort-continue-precheck.ts` in the Discord plugin fork, through
`Symbol.for("openclaw.abortContinue")`.

- **Who:** the person whose message started the run (latest person-sent non-command turn in that
  session, remembered in memory at dispatch), or anyone in `commands.ownerAllowFrom`. Others get a
  private refusal (Discord ephemeral, Telegram ephemeral in groups) and the button stays live.
- **As whom:** the press turn's sender fields, role ids and `CommandAuthorized` are replaced by the
  requester's snapshot, so the resumed turn has exactly the requester's access; the prompt names
  the owner who pressed.
- **Once:** claim in core plugin state (`core:abort-continue`/`claims`), then the channel greys the
  button (Discord agent-control tap, Telegram richButtons ✓).
- **Moved on:** refused with a note unless the session still has the same id, the same last-run
  `startedAt` and `abortedLastRun: true`.
- **Restart:** tickets (`core:abort-continue`/`tickets`, 7 days) carry the requester snapshot.
- **Outside actions:** the resumed turn lists the stopped run's tool calls from the transcript
  (completed / error / no result) with rules not to redo completed ones and to check state first.
- No config key: nothing to unset before a rollback.

## Build

In a worktree of this branch with the monorepo's dependencies installed (`pnpm install
--frozen-lockfile --ignore-scripts`, then `node scripts/prepare-protocol-validators.mjs`):

```bash
pnpm build:package                                     # ~10 min on Oracle
OPENCLAW_PREPACK_PREPARED=1 pnpm pack --pack-destination <dir>
```

The tarball has the same file count as the official package (22,068 for 2026.12.12) and its
`dist/build-info.json` carries this branch's commit, which `openclaw --version` prints in
parentheses. `@openclaw/ai` stays the published release (the branch does not change it).

Tests: `pnpm test:extension telegram` (182 files, 2,395 tests on 2026.12.12), and the new files
`extensions/telegram/src/rich-buttons.test.ts` and `callback-press.test.ts`.

## Install and roll back (Oracle)

`openclaw-telegram-fork` (chezmoi `_repo/scripts/`, copied to `~/.local/bin`): `status`, `check`,
`go-live <tgz>` (LiveCall and idle checks, a #devops notice, stop, `npm install -g` the tarball,
start, channel check) and `rollback`. Tarballs live in
`/mnt/openclaw/apps/openclaw-telegram-fork/builds/<version>-<sha>/`.

**Rollback order: unset `channels.telegram.richButtons` first, while the fork still runs, then
reinstall stock.** Stock at any version rejects the key, so a stock gateway with it set fails
config validation and crash-loops, and a stock CLI refuses the config. `openclaw-telegram-fork
rollback` does both in that order.

`openclaw-smart-update` holds every update while the fork is enabled
(`~/.local/state/openclaw-telegram-fork/enabled`): roll back first, or rebuild this branch on the
new release (merge the release tag into the branch, rebuild, `go-live`), then update.

## Upstream

The same change, rebased on upstream `main`, is proposed upstream (see the claw-ops skill for the
PR link). When it ships in a release, drop this branch: roll back to stock of that release and keep
the config key.
