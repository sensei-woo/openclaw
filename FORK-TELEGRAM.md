# OpenClaw with Telegram buttons inside messages (private fork branch)

Branch `sensei/update-2026.12.27` of [sensei-woo/openclaw](https://github.com/sensei-woo/openclaw):
upstream release tag `v2026.12.27` plus our commits. It runs on the Oracle gateway in place of the
stock npm `openclaw` package. Asked for by the owner on 2026-12-19 (voice note to CISCO, about
11:04 pm ET).

One branch per release since 2027-01-02. Start new work from the newest `sensei/update-<version>`;
the branches named below are where each feature began, on `v2026.12.12`. Two branches built side by
side cost a fix once: see "Moving to a new release", step 1.

## Two parts: Telegram alone, and core

Since 2026-12-24 a Telegram change no longer needs a core build or a Gateway restart.

| You changed | Build | Put live | Restart |
|---|---|---|---|
| only `extensions/telegram/` | `scripts/fork/build-telegram-plugin.mts`, about 20 s | `openclaw-telegram-fork reload` | no |
| `src/`, `packages/`, or a Telegram **config key** | `pnpm build:package`, about 8 min, plus pack | `openclaw-telegram-fork go-live <tgz>` | yes |

Partly in core, so in the second row: stop-own-run, abort-continue, `onRunProgressStart`, the Claude
thinking levels and the config schema.

Another OpenClaw version is neither row: `go-live` refuses a tarball whose version differs from the
installed one. See "Moving to a new release".

**How it works.** Core's build splits Telegram over its shared, hashed chunks. The plugin build
instead makes a complete `dist/extensions/telegram` that reaches core only through
`openclaw/plugin-sdk/*`, like an external plugin, and marks it with `fork-build.json`. Core
(`src/plugins/bundled-plugin-split.ts`) sees the marker and always loads that folder as a private
copy read from disk, so `openclaw plugins reload telegram` picks up new files.

**Why it stays in core's folder.** Owner authority is given only to plugins with
`origin: "bundled"` or `trustedOfficialInstall` (`src/plugins/registry-runtime.ts`, "cannot admit
authenticated owner authority", and the channel admission check in `registry-runtime-channel.ts`).
A copy loaded from `plugins.load.paths` or installed from a path gets neither
(`installed-plugin-record-match.ts`: `origin-path`), and Telegram has no official package to install.
Discord has one, which is why its fork overlays that install. Keeping Telegram's folder where it is
keeps `origin: "bundled"`, so **no trust check was changed**. The marker works for the id `telegram`
only and is read only after core has already called the plugin bundled.

**Why not only `OPENCLAW_DEV_RELOAD_BUNDLED_PLUGINS=1`.** Upstream's development switch reloads
bundled code too, but a later config reload of the plugin goes back to the code the Gateway started
with (its docs, `docs/cli/plugins/uninstall-and-update.md`), whose files the swap has replaced. It
also turns this on for every bundled plugin. The switch is not needed here and is not set.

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
  The Stop's place in the chat is upstream's since 2026.12.22 (#232836): a pressed Stop is stamped
  `callback:<id>` one second before it arrived, and ids are compared with their times, so neither a
  press nor a `/stop` typed in Discord makes CISCO skip later messages. Our own version of this
  (`MessageSidIsEvent`, 2026-12-23) is gone. It also skipped a button pressed just before a typed
  `/stop` and not yet dispatched; upstream answers that one.
- **Activation notice and catch-up** (`extensions/telegram/src/activation-notice.ts`,
  `channels.telegram.activationNotice {enabled, maxMessages, maxAgeHours}`, same shape as
  Discord's). Stock Telegram already obeys `/activation`; it only never told the group. A change
  posts a notice; a switch to always with skipped messages offers Yes/No to owners. Telegram bots
  cannot read history, so the backlog is the chat window OpenClaw kept (the command turn's
  InboundHistory, up to `historyLimit`), snapshotted with the offer in memory; an offer from
  before a restart answers "expired". **Unset the key before any rollback** (stock rejects it).
- **Continue button on Telegram** is a native keyboard button (`channelData.telegram.buttons`):
  a portable presentation on the command-reply path echoed "[▶️ Continue]" into the text.
- **Claude 5 thinking levels** (`src/plugins/provider-claude-thinking.ts`): every Claude 5 profile
  keeps its levels when the catalog row has no reasoning flag (the `reasoning: true` config entries
  only covered models listed in the config), and a minor newer than upstream's table takes the
  newest known one's levels instead of the 5.0 ones. Upstream lists 5.6 itself since 2026.12.18:
  Sonnet 5.6 then has `low` to `max`, default `medium`, and no `off`.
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
--frozen-lockfile --ignore-scripts`, then `node scripts/prepare-protocol-validators.mjs`).

Telegram alone:

```bash
B=/mnt/openclaw/apps/openclaw-telegram-fork/plugin-builds/<version>-$(git rev-parse --short=12 HEAD)
node --import ./scripts/tsx.mjs scripts/fork/build-telegram-plugin.mts --out "$B"
openclaw-telegram-fork reload        # takes the newest build
```

The bundling takes about a second; the rest is the type check and the schema check, which run beside
it. It refuses uncommitted changes (`--dirty` allows them and marks the build). It waits while a core
build runs in the same worktree. A changed `config-schema.ts` stops it: core validates
`channels.telegram` against the schema compiled into core.

Core:

```bash
pnpm build:package                                     # ~8 min on Oracle
OPENCLAW_PREPACK_PREPARED=1 pnpm pack --pack-destination <dir>
```

The tarball's `dist/build-info.json` carries this branch's commit, which `openclaw --version` prints
in parentheses. `@openclaw/ai` stays the published release (the branch does not change it).

Tests: `pnpm test:extension telegram` (190 files, 2,866 tests on 2026.12.27, about 20 min), which
includes ours. Unset `https_proxy` and `ALL_PROXY` first: an agent session that has one set fails
`bot.forum-ingress.response-body-timeout`, on stock too.

## Install and roll back (Oracle)

`openclaw-telegram-fork` (chezmoi `_repo/scripts/`, copied to `~/.local/bin`): `status`, `check`,
`go-live <tgz>` (LiveCall and idle checks, a #devops notice, stop, `npm install -g` the tarball,
start, channel check), `reload` and `rollback`. Tarballs live in
`/mnt/openclaw/apps/openclaw-telegram-fork/builds/<version>-<sha>/`, Telegram builds in
`plugin-builds/` beside it.

**`reload [BUILD]`** (about 40 s, most of it OpenClaw's own replacement):

1. Loads and registers the build in a separate process against the installed core. A build that fails
   here never reaches the Gateway.
2. Copies it over `dist/extensions/telegram`: new chunks first, old chunks left for code still running.
3. Runs `openclaw plugins reload telegram`. Running turns finish on the old code, for up to 60 s or 10
   min with `--wait`; if they have not ended, OpenClaw refuses and keeps the old code. New turns queue.
4. Accepts it only if the receipt shows code read from disk and the channel is running. Otherwise the
   files before it go back.

`reload --previous` returns to the build before, `reload --core` to the Telegram that came with the
core package.

**Never copy a build in by hand and reload it.** When new code throws while registering, OpenClaw
2026.12.12 cannot put the old instance back either ("Bundled companion is outside the plugin's
captured module graph") and restarts the whole Gateway to recover. Discord behaves the same. Step 1 is
there for that; if it happens anyway, the command waits for the Gateway to return.

A core package brings its own Telegram, so `go-live <tgz>` replaces what `reload` put in. Pass the
Telegram build as a second argument to keep it: `go-live <tgz> <BUILD>`. The installed core must have
`src/plugins/bundled-plugin-split.ts` before the first `reload`; the command checks.

**Rollback order: unset `channels.telegram.richButtons` and `activationNotice` first, while the fork
still runs, then reinstall stock.** Stock at any version rejects the keys, so a stock gateway with one
set fails config validation and crash-loops, and a stock CLI refuses the config.
`openclaw-telegram-fork rollback` unsets `richButtons` itself; unset `activationNotice` by hand.

`openclaw-smart-update` holds every update while the fork is enabled
(`~/.local/state/openclaw-telegram-fork/enabled`), because it would install the stock package.

## Moving to a new release

Done this way for 2026.12.27 (2027-01-02).

1. **List what is live, then look past it.** `openclaw-telegram-fork status` names the core and the
   Telegram build; they can come from different branches. Also run `git log <other branch> --not
   <live branches>` for every `sensei/*` branch: the fix "show Stop on the run after a Stop" ran on
   2026-12-24 and was gone the next day, because the next build came from a branch without it.
2. **Merge.** New worktree and branch on the release tag. Release tags fetched with `--depth 1` share
   no history, so a plain merge says "unrelated histories"; give the old tag as the base:
   `git merge-tree --merge-base=v<old> v<new> <our branch>`. Commit with two parents (the tag and our
   branch) so our history stays.
3. **Upstream removed most source comments between 2026.12.12 and 2026.12.27**, and that is what most
   conflicts are. Take the comments upstream deleted out of the old tag and out of our side, then run
   `git merge-file` on the three: 21 conflicting files became 12. Syntax-check every touched file
   afterwards (esbuild, a second); a text merge can leave half a comment.
4. **Drop what upstream now does**, and read its release notes for the files we touch.
5. **Regenerate** `src/config/bundled-channel-config-metadata.generated.ts` with its script.
6. **Build** core and Telegram from the same commit, and the Discord fork for the same version
   (`FORK.md` there).
7. **Rehearse on copies, then put it live** with the `go-live.sh` beside the core tarball: `stage`
   while CISCO runs, then `switch`; `rollback` undoes it. It stages the new npm plugins too, Matrix
   included, whose record is pinned to a version. The first start of any new core build is slow:
   OpenClaw plans its config upgrade once per build, 45 s in the rehearsal and over 3 minutes on
   2026-12-31, when the box was at load 110. Pick a quiet moment. A release can add one-time work of
   its own, so rehearse with full-size databases **and** the agents' `memory/` folders; without those
   folders the slowest step of 2026.12.27 did not show. The scripts that do it, sealed off from the
   network and with a config copy that holds no secrets, are in `rehearsal/` beside the tarball; they
   name a scratch folder that is gone, so set a new one.
8. **The Macs last:** `openclaw-clients-update <version>` once the gateway has been checked. They only
   move up, so a gateway rolled back afterwards has newer Macs.

**First start of 2026.12.27.** It moves the agent databases from schema 47 to 48 in place (new empty
tables). 2026.12.12 opens them again, tried on copies of ours, so a rollback needs no restore, only
the old `openclaw.json`. It also retires Dreaming, which is off here: about 10,800 rows go, and the
files in each `memory/.dreams` with no copy kept. While such files exist it first copies and checks
every agent database, so `go-live.sh` moves those folders aside. Rehearsed on copies: ready 6 min
after the stop, 15 min with the folders left in place, and 4 min for the rollback.

What 2026.12.27 changed for our features: progress messages arrive silently, and a reply that is only
buttons goes under the answer before it instead of a new "Choose an option." message. The
#231569 backport (a second message during a history repair) is upstream's since 2026.12.21.

## Upstream

The same change, rebased on upstream `main`, is proposed upstream (see the claw-ops skill for the
PR link). When it ships in a release, drop this branch: roll back to stock of that release and keep
the config key.
