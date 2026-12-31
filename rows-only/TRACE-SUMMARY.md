# Live proof, rows only, Dec 31, 2026

Isolated Gateway built from the PR head, with its own state, config and port, polling
our staging test bot (not a production bot). One human member, synthetic content only.
A test-only preload traced every Bot API request: method, block types, button callback
values and their byte length, and whether a keyboard was attached. No token, chat id or
user id is recorded here. Model: a small hosted model through a local proxy.

Times in the tables are US Eastern. The clock shown inside the captures is UTC
(ET + 5 hours).

## Presses, head `99be2b870ea`

The final head `8e5c32b118c` differs from `99be2b870ea` only by the bot account in the
row-memory key and a code comment.

| # | Time (ET) | Case | What Telegram received | Turns | Capture |
|---|-----------|------|------------------------|-------|---------|
| 1 | 6:29 AM | Three-item report, DM | `sendRichMessage` blocks `paragraph, buttons` ×3; rows `[::approve a, ::skip a]`, `[::approve b, ::skip b]`, `[::approve c, ::skip c]`; no `reply_markup` | — | 01 |
| 2 | 6:29 AM | Press Approve A | `editMessageText` of the report, rows B and C left | 1 | 02a |
| 3 | 6:30 AM | Press Approve B | `editMessageText` of the report, row C left | 1 | 02b |
| 4 | 6:31 AM | Fresh report, Approve A and Approve C tapped at the same moment (both callbacks answered 15 ms apart) | first edit: rows B and C; second edit: row B only | 1 each | 03 |
| 5 | 6:32 AM | Two rows sharing one 64-byte Skip value, press Skip | no edit of the report; the agent got the value as written | 1 | 09 |
| 6 | 6:33–6:34 AM | Group: three-item report, press A, then B | edits leave rows B and C, then row C | 1 each | 06 (upper report) |
| 7 | 6:35 AM | Group: fresh report, A and C tapped at the same moment | first edit: rows A and B; second edit: row B only | 1 each | 06 (lower report) |

## Unchanged paths, head `f70976134b7`

These captures come from the earlier build of the same PR. The code they cover (sends with
media, sends with `richButtons` off, streamed finalization) did not change after it; only
press handling and the agent prompt line did.

| # | Time (ET) | Case | What Telegram received | Capture |
|---|-----------|------|------------------------|---------|
| 8 | 4:40 AM | Photo with the same buttons | `sendPhoto`; keyboard under the caption | 04 |
| 9 | 4:49–4:51 AM | `richButtons: false` | report and streamed reply with the same values as a keyboard; a press clears the keyboard (`editMessageReplyMarkup`), one turn | 07 |
| 10 | 4:56 AM | Streamed agent reply (a tool that delivers the finished reply) | preview of the model's sentence, then the final `sendRichMessage` with three `buttons` blocks and no `reply_markup` | 08 |

Notes:

- Before the fix in `99be2b870ea`, case 4 failed live on intermediate builds: the second
  tap's edit put row A back. Two causes: the two callbacks were handled at the same time,
  and a removed row's other button value was not remembered. Both are fixed and covered by
  tests ("removes both rows when two taps on different rows arrive together").
- Streamed finalization ran three times with rows on (4:38, 4:43, 4:56 AM). The final
  message had its rows every time and no keyboard. At 4:38 and 4:43 the preview holding the
  model's one-sentence preface was replaced by the report; at 4:56 the preface stayed as its
  own message, as in the run with rows off. The HTTP test harness handles that sequence the
  same way with rows on and off.
- The in-place edit of a streamed preview whose final payload adds buttons did not occur
  live; `bot-message-dispatch.preview.telegram-http.test.ts` covers it and fails with the
  footer keyboard reattached when the dispatcher change is reverted.
- Afterwards: the staging bot was restored to its saved webhook, menu and commands and
  checked with a message; the test group was deleted; the web session was signed out; the
  token was deleted.
