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

## Discord-fork parity on Telegram (owner 2026-12-22: "the same type of stuff on Telegram")

- **Stop button** (`extensions/telegram/src/stop-button.ts`): 🛑 on the live progress
  message (progress streaming mode, answer lane only), kept on every draft edit. No label and no
  colour (owner 2026-12-25). With `richButtons` it is a left-aligned button row, the last block
  inside the message. Without it, or when Telegram refuses the rich form and that send or edit goes
  out as plain text, it is the same button as a keyboard under the message, whose width Telegram
  sets. The row is left out of the recorded chat history. A tap is the
  native `/stop` through the callback router; the tap is never claimed and the button never
  cleared, so a refused tap leaves it for someone allowed. The progress message is deleted with its
  button when the reply arrives; one that stays after a failed turn keeps a harmless button
  ("Nothing was running"). No config key. When it appears and who may use it: next section.
  A press carries `MessageSidIsEvent`: its id is not in message order, so the Stop's place in the
  chat is kept by time only (as an id it made CISCO skip every later message, 2026-12-23).
  A message whose time is later than the Stop is never skipped, whatever the two ids
  (`abort-cutoff.ts`): Discord and Telegram DMs share a session, and their ids do not compare.
- **Activation notice and catch-up** (`extensions/telegram/src/activation-notice.ts`,
  `channels.telegram.activationNotice {enabled, maxMessages, maxAgeHours}`, same shape as
  Discord's). Stock Telegram already obeys `/activation`; it only never told the group. A change
  posts a notice; a switch to always with skipped messages offers Yes/No to owners. Telegram bots
  cannot read history, so the backlog is the chat window OpenClaw kept (the command turn's
  InboundHistory, up to `historyLimit`), snapshotted with the offer in memory; an offer from
  before a restart answers "expired". **Unset the key before any rollback** (stock rejects it).
- **Continue button on Telegram** is a native keyboard button (`channelData.telegram.buttons`):
  a portable presentation on the command-reply path echoed "[▶️ Continue]" into the text.
- **Claude 5 thinking levels** (`src/plugins/provider-claude-thinking.ts`): a 5.x minor newer than
  5.5 (Opus/Sonnet 5.6, …) takes the 5.5 profile instead of the 5.0 one, and every Claude 5
  profile keeps its levels when the catalog row has no reasoning flag (the `reasoning: true`
  config entries only covered models listed in the config).
- **No Telegram equivalent, not built:** voice archive, record/meeting/per-channel voice modes,
  follow backoff and the live call view (bots cannot join Telegram voice chats); component
  `ttlMs` and plugin component specs (Discord's component registry; Telegram callback data does
  not expire and presses are already claimed); private threads (no such thing; ephemeral sends
  cover "only one person sees it"); per-message link previews (stock has the channel-level
  `linkPreview`). **Possible, not asked:** thread titles (bots can name forum topics, our groups
  are not forums) and per-group `streaming` (stock has it per account only).

## Stop button from the start of a run (`sensei/instant-stop`, owner ask 2026-12-23)

- **When:** core calls the reply option `onRunProgressStart` once, when a run (or a queued
  follow-up) really starts. In progress mode Telegram and Discord then post the progress message as
  "Thinking…" with Stop after one second (`extensions/telegram/src/instant-progress-start.ts`),
  instead of at the first tool. A quicker reply posts nothing. It obeys the gates other progress
  obeys (room events, required visible replies, send policy), shows a configured
  `streaming.progress.label` instead of "Thinking…", and is deleted even after a failed turn if no
  work was ever shown in it.
- **Who:** whoever may use `/stop`, unchanged, plus an owner or the person whose message started the
  run in progress, for that run only (`src/auto-reply/reply/stop-button-check.ts`, which shares the
  owner check with Continue). The starter is the run's own `requesterPrincipalKey`, so someone who
  writes into the run later does not take it over. Others get a private refusal and the button stays.
- **What a starter's press does:** `StopRunOnly` on the turn context, handled by
  `src/auto-reply/reply/stop-own-run.ts`: it checks again, then cancels that one run. Queued
  messages of other people stay. It grants no command access: `CommandAuthorized` is false and typed
  `/stop` stays refused.
- **Known limit:** a run started under a linked operator profile is keyed to the profile, not the
  channel account, so its starter needs `/stop` access as before.
- **Continue** after a button or fast `/stop` belongs to the stopped run's starter, not to whoever
  wrote last in the session.
- **Busy groups** (`sensei/stop-button-busy-group`): Telegram allows a bot about 20 calls a minute
  in one group, and `extensions/telegram/src/account-throttler.ts` holds back previews once 15 are
  used. One turn makes 8 to 11 calls, four or five of them status emojis, so a second or third turn
  in the same minute got no message and no Stop button until the minute had passed. Now status
  emojis get 6 of the 20 and the rest wait; the message with the button may use 18; reading the chat
  (`getChat`) no longer counts. The last two stay with the answer and the total is still 20, so a
  group that is busier than that can still get the button late. Private chats have no such limit.
  A waiting emoji holds back nothing else (`sensei/continue-shows-stop`): it used to block the
  delete of the message it sat on, which a Stop press always causes, and that hid the button on the
  next run, resumed or new, until the emoji went out.
- **After Continue** the resumed run shows the button like any other, and the person who started the
  stopped run may stop it, also when an owner pressed Continue.
- No config key: nothing to unset before a rollback.

**Telegram needs progress mode for the button.** Set `channels.telegram.streaming.mode` to
`"progress"` (from `"partial"`); streaming settings reload without a restart. The reader then sees a
temporary status message with Stop and gets the finished answer as its own message, instead of the
answer typing itself out. Back to live typing: set it to `"partial"`. Both values are stock.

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
