# Bot API traces: buttons inside rich messages, placement only

All times are UTC, December 31, 2026. Message IDs are the bot's own. Chat and user IDs are removed.

## 1. This head (`133d2ad87b2`), against a local stand-in for the Bot API

The Gateway is built from this head and the agent turns are real. Telegram is a local stand-in that answers as the real API was measured to: an edit replaces the content and drops the keyboard when none is sent, a keyboard-only edit changes only the keyboard, an edit that changes nothing is refused, and a press carries the message as it is at that moment.

Not run against production Telegram: this head itself, a keyboard-only edit of a message that has rows (the rule above was measured on messages without rows), and rows in a message whose text has a picture in it.

| Case | Checked | |
|---|---|---|
| report | each item has its own row, and there is no keyboard | pass |
| report | Approve A reaches the agent, and the message stays as it is | pass |
| report | pressed again, it reaches the agent again | pass |
| two | A and C pressed together: both reach the agent, and the message stays | pass |
| photo | a photo keeps its buttons in the keyboard | pass |
| streamed | the streamed message itself gets the rows, by an edit, with no keyboard left | pass |
| streamed | a press on it reaches the agent, and the message stays | pass |
| group | in a group, two presses reach the agent, and the message stays | pass |
| channel | in a channel, a press reaches the agent, and the post stays | pass |
| off | richButtons false: the buttons are the keyboard, as before | pass |
| off | a press clears that keyboard, as before | pass |
| rejected | a refused rich message arrives as text with all buttons in its keyboard | pass |
| rejected | a button of that keyboard works, and the keyboard is cleared as before | pass |
| question | a browser-step question keeps its link and choices on the keyboard | pass |
| question | answering it clears that keyboard | pass |
| pages | a long report spans two messages, each with the rows of its own items | pass |
| sizes | five choices take two rows under their item | pass |
| sizes | one of them reaches the agent, and the message stays | pass |
| edit | a message edit with text replaces the message and its rows | pass |
| edit | a press from before that edit still reaches the agent, and changes nothing | pass |
| buttons | an edit with only buttons adds a keyboard, and the rows stay | pass |
| plugin | a plugin that clears the buttons runs once, and the rows stay | pass |
| cross | the agent's report in another chat has its rows | pass |
| cross | that chat's history stores the readable text | pass |
| cross | no row markup in any of the 119 events stored in this round | pass |

## 2. Production Telegram, on earlier builds

Our staging test bot and an isolated Gateway. These runs were made before this version, on two builds:

- **Build P:** the source of `0493ad91555`, the previous head of this PR.
- **Build E:** an unpublished build of that revision from earlier the same day.

The code that places the rows is the same in both builds and in this head, apart from comments and one dropped check: those builds kept the keyboard when the text had a picture or other media in it.

**Left out:** after a press, those builds also edited the message to take the pressed buttons out. This version does not, so those edits, and later presses on a message that had lost a row that way, are not shown here. In this version the rows stay.

Each line is one call or one press: message ID, block types, the rows inside the message (`a | b` is one row), and the keyboard in the request (`[]` clears it, `-` means none was sent). A press line shows the message as it came with the press. Other message IDs are the agent's own answers. `tgstop` is the Stop button that OpenClaw shows while a reply streams.

### A report in a private chat, and a press

_Build P_

```text
21:16:58.321  sendRichMessage id 212 ok blocks ['paragraph', 'buttons', 'paragraph', 'buttons', 'paragraph', 'buttons'] rows ['::approve a | ::skip a', '::approve b | ::skip b', '::approve c | ::skip c'] keyboard -
21:17:17.085  press '::approve a' on 212 carrying rows ['::approve a | ::skip a', '::approve b | ::skip b', '::approve c | ::skip c'] edit_date none
21:17:26.944  editMessageText id 213 ok blocks ['paragraph', 'paragraph', 'paragraph'] rows [] keyboard -
```

### A streamed reply that gets its rows when it finishes

_Build E_

```text
20:07:20.233  sendRichMessage id 184 ok blocks ['paragraph'] rows [] keyboard [['tgstop']]
20:07:20.995  editMessageText id 184 ok blocks ['paragraph', 'paragraph', 'paragraph', 'paragraph'] rows [] keyboard -
20:07:22.051  editMessageText id 184 ok blocks ['paragraph', 'paragraph', 'buttons', 'paragraph', 'buttons', 'paragraph', 'buttons'] rows ['::approve a | ::skip a', '::approve b | ::skip b', '::approve c | ::skip c'] keyboard []
20:07:27.298  press '::approve a' on 184 carrying rows ['::approve a | ::skip a', '::approve b | ::skip b', '::approve c | ::skip c'] edit_date set
20:07:31.186  sendRichMessage id 185 ok blocks ['paragraph'] rows [] keyboard [['tgstop']]
20:07:31.895  editMessageText id 185 ok blocks ['paragraph', 'paragraph'] rows [] keyboard -
```

### The same on build P (the first line, which opened message 220, was not kept)

_Build P_

```text
21:19:30.062  editMessageText id 220 ok blocks ['paragraph', 'paragraph', 'paragraph', 'paragraph'] rows [] keyboard -
21:19:31.018  editMessageText id 220 ok blocks ['paragraph', 'paragraph', 'buttons', 'paragraph', 'buttons', 'paragraph', 'buttons'] rows ['::approve a | ::skip a', '::approve b | ::skip b', '::approve c | ::skip c'] keyboard []
21:19:50.006  press '::approve a' on 220 carrying rows ['::approve a | ::skip a', '::approve b | ::skip b', '::approve c | ::skip c'] edit_date set
21:19:57.417  editMessageText id 221 ok blocks ['paragraph', 'paragraph'] rows [] keyboard -
```

### A report in a group, and a press

_Build P_

```text
21:18:40.509  sendRichMessage id 18 ok blocks ['paragraph', 'buttons', 'paragraph', 'buttons', 'paragraph', 'buttons'] rows ['::approve a | ::skip a', '::approve b | ::skip b', '::approve c | ::skip c'] keyboard -
21:18:43.427  press '::approve a' on 18 carrying rows ['::approve a | ::skip a', '::approve b | ::skip b', '::approve c | ::skip c'] edit_date none
```

### A photo with the same buttons: they stay in the keyboard (a file upload, which this trace does not unpack; see the picture)

_Build P_

```text
21:20:17.607  sendPhoto id 222 ok keyboard -
```

### `richButtons: false`: the keyboard, cleared by a press as on `main`

_Build E_

```text
20:11:03.981  sendRichMessage id 204 ok blocks ['paragraph', 'paragraph', 'paragraph'] rows [] keyboard [['::approve a', '::skip a'], ['::approve b', '::skip b'], ['::approve c', '::skip c']]
20:11:07.645  press '::approve a' on 204 carrying rows [] edit_date none
20:11:08.115  editMessageReplyMarkup id 204 ok keyboard []
20:11:12.508  editMessageText id 205 ok blocks ['paragraph', 'paragraph'] rows [] keyboard -
```

### A rich message Telegram rejects: text with the buttons in its keyboard, and a press on it

_Build E_

```text
20:08:20.267  sendRichMessage id None REFUSED: Bad Request: RICH_MESSAGE_EMOJI_INVALID blocks ['paragraph', 'buttons', 'paragraph', 'buttons'] rows ['::approve a | ::skip a', '::approve b | ::skip b'] keyboard -
20:08:21.202  sendMessage id 186 ok keyboard [['::approve a', '::skip a'], ['::approve b', '::skip b']]
20:08:24.853  press '::approve b' on 186 carrying rows [] edit_date none
20:08:25.308  editMessageReplyMarkup id 186 ok keyboard []
20:08:30.488  editMessageText id 187 ok blocks ['paragraph', 'paragraph', 'list', 'paragraph'] rows [] keyboard -
```

### A browser-step Gateway question: on the keyboard, cleared when answered

_Build E_

```text
20:09:20.975  sendRichMessage id 195 ok blocks ['paragraph', 'paragraph', 'paragraph', 'list', 'paragraph'] rows [] keyboard [['url:Open link'], ['tgq1:ask_<id>:0'], ['tgq1:ask_<id>:1']]
20:09:25.213  press 'tgq1:ask_<id>' on 195 carrying rows [] edit_date none
20:09:26.420  editMessageReplyMarkup id 195 ok keyboard []
20:09:27.221  editMessageReplyMarkup id 195 REFUSED: Bad Request: message is not modified: specified new message content and reply markup are exactly the same as a current content and reply markup of the message keyboard []
20:09:28.238  editMessageText id 195 ok blocks ['paragraph', 'paragraph', 'paragraph', 'list', 'paragraph', 'paragraph'] rows [] keyboard -
20:09:29.444  sendMessage id 196 ok keyboard -
20:09:33.231  editMessageText id 197 ok blocks ['paragraph', 'paragraph'] rows [] keyboard -
```

### A `select` report across a message boundary (`textChunkLimit: 1000`)

_Build E_

```text
20:10:34.301  sendRichMessage id 202 ok blocks ['paragraph', 'paragraph', 'paragraph', 'buttons'] rows ['::size a s | ::size a m | ::size a l'] keyboard -
20:10:35.220  sendRichMessage id 203 ok blocks ['paragraph', 'paragraph', 'paragraph', 'buttons', 'paragraph', 'buttons'] rows ['::size b s | ::size b m | ::size b l', '::approve c | ::skip c'] keyboard -
```

### Five choices for one item

_Build E_

```text
20:17:03.563  sendRichMessage id 210 ok blocks ['paragraph', 'buttons', 'buttons', 'paragraph', 'buttons'] rows ['::size f s | ::size f m | ::size f l', '::size f xl | ::size f xxl', '::approve g'] keyboard -
20:17:09.462  press '::size f xl' on 210 carrying rows ['::size f s | ::size f m | ::size f l', '::size f xl | ::size f xxl', '::approve g'] edit_date none
```

### Two presses, and what the agent received

_Build E_

```text
20:08:38.352  sendRichMessage id 188 ok blocks ['paragraph', 'buttons', 'paragraph', 'buttons'] rows ['::approve d | ::skip this quote for today and keep it on the list for tomorrow', '::approve e | ::skip this quote for today and keep it on the list for tomorrow'] keyboard -
20:08:41.882  press '::approve d' on 188 carrying rows ['::approve d | ::skip this quote for today and keep it on the list for tomorrow', '::approve e | ::skip this quote for today and keep it on the list for tomorrow'] edit_date none
20:08:42.236  press '::skip this quote for today and ke' on 188 carrying rows ['::approve d | ::skip this quote for today and keep it on the list for tomorrow', '::approve e | ::skip this quote for today and keep it on the list for tomorrow'] edit_date none
20:08:48.987  editMessageText id 189 ok blocks ['paragraph', 'paragraph'] rows [] keyboard -
```

Stored for the agent, as user messages:

```text
callback_data: approve d
callback_data: skip this quote for today and keep it on the list for tomorrow
```

### `message edit` with text on a report with rows

_Build E_

```text
20:12:00.231  sendRichMessage id 206 ok blocks ['paragraph', 'buttons', 'paragraph', 'buttons', 'paragraph', 'buttons'] rows ['::approve a | ::skip a', '::approve b | ::skip b', '::approve c | ::skip c']
20:12:30.833  editMessageText id 206 ok blocks ['paragraph'] rows []
```

### The agent sends the report into another chat

_Build E_

```text
20:09:47.717  sendRichMessage id 11 ok blocks ['paragraph', 'buttons', 'paragraph', 'buttons'] rows ['::approve a | ::skip a', '::approve b | ::skip b'] keyboard -
20:09:49.720  sendRichMessage id 201 ok blocks ['paragraph'] rows [] keyboard -
```

Stored in that chat's history: '**TEST quote A** · 3 items, CN¥120, ships in 4 days\n\n**TEST quote B** · 1 item, CN¥45, ships in 2 days'

Of the 100 events stored in that round, none contains row markup.

