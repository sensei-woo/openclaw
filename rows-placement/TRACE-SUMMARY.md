# Bot API traces, buttons inside rich messages

## Real Telegram

Production Telegram, our staging test bot, an isolated Gateway. December 31, 2026, times are UTC. Each line is one call or one press: message ID, block types, the rows inside the message (`a | b` is one row), and the keyboard in the request (`[]` clears it, `-` means none was sent). Message IDs are the bot's own. Chat and user IDs are removed. A press line shows the message as it came with the press.

Each case names its build. "Same source as this head" means that only a test file changed after it. The earlier build is from before the last fixes to edits, channels and quoted messages.

### 1 and 2. Three-item report in a private chat, then Approve A, then Approve B

_same source as this head_

```text
21:16:58.321  sendRichMessage id 212 ok blocks ['paragraph', 'buttons', 'paragraph', 'buttons', 'paragraph', 'buttons'] rows ['::approve a | ::skip a', '::approve b | ::skip b', '::approve c | ::skip c'] keyboard -
21:17:17.085  press '::approve a' on 212 carrying rows ['::approve a | ::skip a', '::approve b | ::skip b', '::approve c | ::skip c'] edit_date none
21:17:18.336  editMessageText id 212 ok blocks ['paragraph', 'paragraph', 'buttons', 'paragraph', 'buttons'] rows ['::approve b | ::skip b', '::approve c | ::skip c'] keyboard []
21:17:26.944  editMessageText id 213 ok blocks ['paragraph', 'paragraph', 'paragraph'] rows [] keyboard -
21:17:36.450  press '::approve b' on 212 carrying rows ['::approve b | ::skip b', '::approve c | ::skip c'] edit_date set
21:17:36.977  editMessageText id 212 ok blocks ['paragraph', 'paragraph', 'paragraph', 'buttons'] rows ['::approve c | ::skip c'] keyboard []
21:17:41.389  editMessageText id 214 ok blocks ['paragraph', 'paragraph'] rows [] keyboard -
```

### 3. Approve A and Approve C pressed together

_same source as this head_

```text
21:18:04.421  sendRichMessage id 215 ok blocks ['paragraph', 'buttons', 'paragraph', 'buttons', 'paragraph', 'buttons'] rows ['::approve a | ::skip a', '::approve b | ::skip b', '::approve c | ::skip c'] keyboard -
21:18:07.458  press '::approve c' on 215 carrying rows ['::approve a | ::skip a', '::approve b | ::skip b', '::approve c | ::skip c'] edit_date none
21:18:07.568  press '::approve a' on 215 carrying rows ['::approve a | ::skip a', '::approve b | ::skip b', '::approve c | ::skip c'] edit_date none
21:18:07.957  editMessageText id 215 ok blocks ['paragraph', 'buttons', 'paragraph', 'buttons', 'paragraph'] rows ['::approve a | ::skip a', '::approve b | ::skip b'] keyboard []
21:18:09.957  editMessageText id 215 ok blocks ['paragraph', 'paragraph', 'buttons', 'paragraph'] rows ['::approve b | ::skip b'] keyboard []
21:18:16.307  editMessageReplyMarkup id 216 ok keyboard []
```

### 4. A photo with the same buttons (a file upload, which this trace does not unpack; see the picture)

_same source as this head_

```text
21:20:17.607  sendPhoto id 222 ok keyboard -
```

### 5. A streamed reply finished in place, then Approve A

_earlier build of this revision, same day_. `tgstop` is the Stop button that OpenClaw shows while a reply streams.

```text
20:07:20.233  sendRichMessage id 184 ok blocks ['paragraph'] rows [] keyboard [['tgstop']]
20:07:20.995  editMessageText id 184 ok blocks ['paragraph', 'paragraph', 'paragraph', 'paragraph'] rows [] keyboard -
20:07:22.051  editMessageText id 184 ok blocks ['paragraph', 'paragraph', 'buttons', 'paragraph', 'buttons', 'paragraph', 'buttons'] rows ['::approve a | ::skip a', '::approve b | ::skip b', '::approve c | ::skip c'] keyboard []
20:07:27.298  press '::approve a' on 184 carrying rows ['::approve a | ::skip a', '::approve b | ::skip b', '::approve c | ::skip c'] edit_date set
20:07:27.793  editMessageText id 184 ok blocks ['paragraph', 'paragraph', 'paragraph', 'buttons', 'paragraph', 'buttons'] rows ['::approve b | ::skip b', '::approve c | ::skip c'] keyboard []
20:07:31.186  sendRichMessage id 185 ok blocks ['paragraph'] rows [] keyboard [['tgstop']]
20:07:31.895  editMessageText id 185 ok blocks ['paragraph', 'paragraph'] rows [] keyboard -
```

_same source as this head_. The `sendRichMessage` that opened message 220 is missing here: this run's log was not kept in full.

```text
21:19:30.062  editMessageText id 220 ok blocks ['paragraph', 'paragraph', 'paragraph', 'paragraph'] rows [] keyboard -
21:19:31.018  editMessageText id 220 ok blocks ['paragraph', 'paragraph', 'buttons', 'paragraph', 'buttons', 'paragraph', 'buttons'] rows ['::approve a | ::skip a', '::approve b | ::skip b', '::approve c | ::skip c'] keyboard []
21:19:50.006  press '::approve a' on 220 carrying rows ['::approve a | ::skip a', '::approve b | ::skip b', '::approve c | ::skip c'] edit_date set
21:19:50.511  editMessageText id 220 ok blocks ['paragraph', 'paragraph', 'paragraph', 'buttons', 'paragraph', 'buttons'] rows ['::approve b | ::skip b', '::approve c | ::skip c'] keyboard []
21:19:57.417  editMessageText id 221 ok blocks ['paragraph', 'paragraph'] rows [] keyboard -
```

### 6. The same presses in a group. The bot reacts to each press, which moves the edit date

_same source as this head_

```text
21:18:40.509  sendRichMessage id 18 ok blocks ['paragraph', 'buttons', 'paragraph', 'buttons', 'paragraph', 'buttons'] rows ['::approve a | ::skip a', '::approve b | ::skip b', '::approve c | ::skip c'] keyboard -
21:18:43.427  press '::approve a' on 18 carrying rows ['::approve a | ::skip a', '::approve b | ::skip b', '::approve c | ::skip c'] edit_date none
21:18:44.899  editMessageText id 18 ok blocks ['paragraph', 'paragraph', 'buttons', 'paragraph', 'buttons'] rows ['::approve b | ::skip b', '::approve c | ::skip c'] keyboard []
21:18:49.901  press '::approve b' on 18 carrying rows ['::approve b | ::skip b', '::approve c | ::skip c'] edit_date set
21:18:50.962  editMessageText id 18 ok blocks ['paragraph', 'paragraph', 'paragraph', 'buttons'] rows ['::approve c | ::skip c'] keyboard []
21:18:51.963  editMessageText id 19 ok blocks ['paragraph', 'paragraph'] rows [] keyboard -
21:18:53.150  sendRichMessage id 20 ok blocks ['paragraph'] rows [] keyboard -
21:18:56.166  sendRichMessage id 21 ok blocks ['paragraph', 'paragraph'] rows [] keyboard -
```

### 7. richButtons: false

_earlier build of this revision, same day_

```text
20:11:03.981  sendRichMessage id 204 ok blocks ['paragraph', 'paragraph', 'paragraph'] rows [] keyboard [['::approve a', '::skip a'], ['::approve b', '::skip b'], ['::approve c', '::skip c']]
20:11:07.645  press '::approve a' on 204 carrying rows [] edit_date none
20:11:08.115  editMessageReplyMarkup id 204 ok keyboard []
20:11:12.508  editMessageText id 205 ok blocks ['paragraph', 'paragraph'] rows [] keyboard -
```

### 8. A rich message Telegram rejects, then a press on the fallback keyboard

_earlier build of this revision, same day_

```text
20:08:20.267  sendRichMessage id None REFUSED: Bad Request: RICH_MESSAGE_EMOJI_INVALID blocks ['paragraph', 'buttons', 'paragraph', 'buttons'] rows ['::approve a | ::skip a', '::approve b | ::skip b'] keyboard -
20:08:21.202  sendMessage id 186 ok keyboard [['::approve a', '::skip a'], ['::approve b', '::skip b']]
20:08:24.853  press '::approve b' on 186 carrying rows [] edit_date none
20:08:25.308  editMessageReplyMarkup id 186 ok keyboard []
20:08:30.488  editMessageText id 187 ok blocks ['paragraph', 'paragraph', 'list', 'paragraph'] rows [] keyboard -
```

### 9. A browser-step Gateway question, answered

_earlier build of this revision, same day_

```text
20:09:20.975  sendRichMessage id 195 ok blocks ['paragraph', 'paragraph', 'paragraph', 'list', 'paragraph'] rows [] keyboard [['url:Open link'], ['tgq1:ask_<id>:0'], ['tgq1:ask_<id>:1']]
20:09:25.213  press 'tgq1:ask_<id>' on 195 carrying rows [] edit_date none
20:09:26.420  editMessageReplyMarkup id 195 ok keyboard []
20:09:27.221  editMessageReplyMarkup id 195 REFUSED: Bad Request: message is not modified: specified new message content and reply markup are exactly the same as a current content and reply markup of the message keyboard []
20:09:28.238  editMessageText id 195 ok blocks ['paragraph', 'paragraph', 'paragraph', 'list', 'paragraph', 'paragraph'] rows [] keyboard -
20:09:29.444  sendMessage id 196 ok keyboard -
20:09:33.231  editMessageText id 197 ok blocks ['paragraph', 'paragraph'] rows [] keyboard -
```

### 10a. A select report across a message boundary (textChunkLimit: 1000)

_earlier build of this revision, same day_

```text
20:10:34.301  sendRichMessage id 202 ok blocks ['paragraph', 'paragraph', 'paragraph', 'buttons'] rows ['::size a s | ::size a m | ::size a l'] keyboard -
20:10:35.220  sendRichMessage id 203 ok blocks ['paragraph', 'paragraph', 'paragraph', 'buttons', 'paragraph', 'buttons'] rows ['::size b s | ::size b m | ::size b l', '::approve c | ::skip c'] keyboard -
```

### 10b. Five choices, one press

_earlier build of this revision, same day_

```text
20:17:03.563  sendRichMessage id 210 ok blocks ['paragraph', 'buttons', 'buttons', 'paragraph', 'buttons'] rows ['::size f s | ::size f m | ::size f l', '::size f xl | ::size f xxl', '::approve g'] keyboard -
20:17:09.462  press '::size f xl' on 210 carrying rows ['::size f s | ::size f m | ::size f l', '::size f xl | ::size f xxl', '::approve g'] edit_date none
20:17:10.042  editMessageText id 210 ok blocks ['paragraph', 'paragraph', 'buttons'] rows ['::approve g'] keyboard []
```

### 11. Approve D, then the shared Skip, both pressed on the first version

_earlier build of this revision, same day_

```text
20:08:38.352  sendRichMessage id 188 ok blocks ['paragraph', 'buttons', 'paragraph', 'buttons'] rows ['::approve d | ::skip this quote for today and keep it on the list for tomorrow', '::approve e | ::skip this quote for today and keep it on the list for tomorrow'] keyboard -
20:08:41.882  press '::approve d' on 188 carrying rows ['::approve d | ::skip this quote for today and keep it on the list for tomorrow', '::approve e | ::skip this quote for today and keep it on the list for tomorrow'] edit_date none
20:08:42.236  press '::skip this quote for today and ke' on 188 carrying rows ['::approve d | ::skip this quote for today and keep it on the list for tomorrow', '::approve e | ::skip this quote for today and keep it on the list for tomorrow'] edit_date none
20:08:42.374  editMessageText id 188 ok blocks ['paragraph', 'paragraph', 'buttons'] rows ['::approve e | ::skip this quote for today and keep it on the list for tomorrow'] keyboard []
20:08:48.987  editMessageText id 189 ok blocks ['paragraph', 'paragraph'] rows [] keyboard -
```

### 12. Approve A is held back until after a message edit

_earlier build of this revision, same day_

```text
20:12:00.231  {"method": "sendRichMessage", "ok": true, "result": {"messageId": 206, "blocks": ["paragraph", "buttons", "paragraph", "buttons", "paragraph", "buttons"], "rows": [["::approve a", "::skip a"], ["::approve b", "::skip b"], ["::approve c", "::skip c"]]}}
20:12:05.887  {"event": "presses fetched", "presses": [{"data": "::approve a", "pressedMessage": {"messageId": 206, "blocks": ["paragraph", "buttons", "paragraph", "buttons", "paragraph", "buttons"], "rows": [["::approve a", "::skip a"], ["::approve b", "::skip b"], ["::approve c", "::skip c"]]}}], "held": true}
20:12:30.833  {"method": "editMessageText", "ok": true, "result": {"messageId": 206, "editDate": <id>, "blocks": ["paragraph"], "rows": []}}
20:12:31.058  {"event": "presses delivered to the gateway", "presses": ["::approve a"]}
20:12:31.488  {"method": "answerCallbackQuery", "ok": false, "error": "Bad Request: query is too old and response timeout expired or query ID is invalid"}
20:12:31.711  {"method": "answerCallbackQuery", "ok": false, "error": "Bad Request: query is too old and response timeout expired or query ID is invalid"}
20:12:39.100  {"method": "editMessageText", "ok": true, "result": {"messageId": 207, "editDate": <id>, "blocks": ["paragraph", "paragraph"], "rows": []}}
```

### 13. The same, and Telegram's answer to that edit is thrown away

_earlier build of this revision, same day_

```text
20:12:46.507  {"method": "sendRichMessage", "ok": true, "result": {"messageId": 208, "blocks": ["paragraph", "buttons", "paragraph", "buttons", "paragraph", "buttons"], "rows": [["::approve a", "::skip a"], ["::approve b", "::skip b"], ["::approve c", "::skip c"]]}}
20:12:50.396  {"event": "presses fetched", "presses": [{"data": "::approve a", "pressedMessage": {"messageId": 208, "blocks": ["paragraph", "buttons", "paragraph", "buttons", "paragraph", "buttons"], "rows": [["::approve a", "::skip a"], ["::approve b", "::skip b"], ["::approve c", "::skip c"]]}}], "held": true}
20:13:15.652  {"method": "editMessageText", "ok": true, "result": {"messageId": 208, "editDate": <id>, "blocks": ["paragraph"], "rows": []}}
20:13:15.652  {"event": "that edit was made, its answer was thrown away"}
20:13:15.894  {"method": "editMessageText", "ok": false, "error": "Bad Request: message is not modified: specified new message content and reply markup are exactly the same as a current content and reply markup of the message"}
20:13:16.163  {"event": "presses delivered to the gateway", "presses": ["::approve a"]}
20:13:17.254  {"event": "presses fetched", "presses": [{"data": "::approve a", "pressedMessage": {"messageId": 208, "blocks": ["paragraph", "buttons", "paragraph", "buttons", "paragraph", "buttons"], "rows": [["::approve a", "::skip a"], ["::approve b", "::skip b"], ["::approve c", "::skip c"]]}}], "held": false}
20:13:17.254  {"event": "presses delivered to the gateway", "presses": ["::approve a"]}
20:13:17.661  {"method": "answerCallbackQuery", "ok": false, "error": "Bad Request: query is too old and response timeout expired or query ID is invalid"}
20:13:17.873  {"method": "answerCallbackQuery", "ok": false, "error": "Bad Request: query is too old and response timeout expired or query ID is invalid"}
20:13:22.222  {"method": "editMessageText", "ok": true, "result": {"messageId": 209, "editDate": <id>, "blocks": ["paragraph", "paragraph"], "rows": []}}
```

### 14. The agent sends the report into another chat

_earlier build of this revision, same day_

```text
20:09:47.717  sendRichMessage id 11 ok blocks ['paragraph', 'buttons', 'paragraph', 'buttons'] rows ['::approve a | ::skip a', '::approve b | ::skip b'] keyboard -
20:09:49.720  sendRichMessage id 201 ok blocks ['paragraph'] rows [] keyboard -
```

- Stored in that chat's history: '**TEST quote A** · 3 items, CN¥120, ships in 4 days\n\n**TEST quote B** · 1 item, CN¥45, ships in 2 days'
- Events stored in this round: 100, with row markup: 0

## The same cases on this head's source, against a local stand-in for the Bot API

All cases again, with the real Gateway build and real agent turns. The stand-in answers as the real API was measured to: edits replace the content and move the edit date, an unchanged edit is refused, a press carries the message as it is at that moment, and a reaction moves the edit date in a group. It also stages what Telegram cannot: a press delivered late, and an answer that never arrives.

| Case | Checked | |
|---|---|---|
| report | each item has its own row, and there is no keyboard | pass |
| report | Approve A removes the buttons of A only | pass |
| report | then Approve B removes those of B | pass |
| report | the agent got both values, as written | pass |
| two | A and C pressed together: both go, B stays | pass |
| photo | a photo keeps its buttons in the keyboard | pass |
| streamed | the streamed message itself gets the rows, by an edit, with no keyboard left | pass |
| streamed | a press on it removes the buttons of that item | pass |
| group | Approve A removes the buttons of A | pass |
| group | the bot reacted to the message in between | pass |
| group | Approve B still removes its buttons after that reaction | pass |
| off | richButtons false: the buttons are the keyboard, as before | pass |
| off | a press clears that keyboard, as before | pass |
| rejected | a refused rich message arrives as text with all buttons in its keyboard | pass |
| rejected | a button of that keyboard works | pass |
| question | a browser-step question keeps its link and choices on the keyboard | pass |
| question | answering it clears that keyboard | pass |
| pages | a long report spans two messages, each with the rows of its own items | pass |
| sizes | five choices take two rows | pass |
| sizes | one press removes all five, and leaves the next item | pass |
| shared | Approve D removes D; the Skip that E shares removes nothing | pass |
| shared | both values reached the agent | pass |
| late | a press from before an edit changes nothing | pass |
| late | its value still reaches the agent | pass |
| lost | a press from before an edit whose answer was lost changes nothing | pass |
| lost | its value still reaches the agent | pass |
| lost | the retry found the edit already made | pass |
| cross | the agent's report in another chat has its rows | pass |
| cross | that chat's history stores the readable text | pass |
| cross | no row markup in any of the 112 events stored in this round | pass |
| channel | in a channel the value arrives and the post is left alone | pass |
| channel | an admin's edit survives a press that was made before it | pass |
