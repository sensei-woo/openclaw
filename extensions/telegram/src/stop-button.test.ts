// Fork: who a tap on the progress message's Stop button stops for, through the real callback router.
import { buildChannelInboundEventContext } from "openclaw/plugin-sdk/channel-inbound";
import { createOpenClawTestState } from "openclaw/plugin-sdk/test-state";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { makeTelegramConfig } from "./bot.config.test-support.js";
import { telegramBotInfoForTest } from "./bot.create-telegram-bot.test-support.js";
import { createTelegramCallbackContext } from "./bot.test-helpers.js";
import { buildTelegramStopButtonMarkup, precheckTelegramStopPress } from "./stop-button.js";

const { editMessageReplyMarkupSpy, getLoadConfigMock, getOnHandler, replySpy, sendMessageSpy } =
  await import("./bot.create-telegram-bot.test-harness.js");
const { createTelegramBotCore } = await import("./bot-core.js");

const KEY = Symbol.for("openclaw.abortContinue");
const globals = globalThis as Record<symbol, unknown>;
const realCore = globals[KEY];
const OWNER = 800;
const STARTER = 801;
const OUTSIDER = 802;
const chat = { id: -1005678, type: "supergroup", title: "Shared room" };
const REFUSED = "Only the person who asked, or the owner, can stop this.";
const cfg = {
  ...makeTelegramConfig({
    groupPolicy: "open",
    groups: { "-1005678": { requireMention: false } },
    capabilities: { inlineButtons: "all" },
  }),
  commands: { native: true, allowFrom: { telegram: [String(OWNER)] } },
};
const checkStop = vi.fn(({ senderId }: { senderId: string }) =>
  senderId === String(STARTER)
    ? { allowed: true }
    : { allowed: false, reason: "refused", message: REFUSED },
);

beforeEach(async ({ onTestFinished }) => {
  const state = await createOpenClawTestState({ layout: "state-only" });
  onTestFinished(() => state.cleanup());
  checkStop.mockClear();
  replySpy.mockClear();
  sendMessageSpy.mockClear();
  editMessageReplyMarkupSpy.mockClear();
  globals[KEY] = { version: 1, parseValue: () => undefined, checkPress: vi.fn(), checkStop };
  getLoadConfigMock().mockReturnValue(cfg);
});
afterEach(() => {
  globals[KEY] = realCore;
});

async function tap(senderId: number) {
  await createTelegramBotCore({
    buildContext: buildChannelInboundEventContext,
    token: "tok",
    botInfo: telegramBotInfoForTest,
  });
  const markup = buildTelegramStopButtonMarkup();
  await getOnHandler("callback_query")(
    createTelegramCallbackContext({
      id: `stop-${senderId}`,
      data: markup.inline_keyboard[0]![0]!.callback_data,
      from: { id: senderId, first_name: "Member" },
      message: { chat, reply_markup: markup },
    }),
  );
  return replySpy.mock.calls.map(([ctx]) => ctx);
}

it("is a plain /stop for someone who may use /stop", async () => {
  const [ctx] = await tap(OWNER);
  expect(ctx).toMatchObject({ CommandBody: "/stop", CommandAuthorized: true });
  // Its id is the press's, not a message's: the Stop must not be placed in the chat by it.
  expect(ctx).toMatchObject({ MessageSidIsEvent: true, Timestamp: expect.any(Number) });
  expect(ctx).not.toHaveProperty("StopRunOnly");
  expect(checkStop).not.toHaveBeenCalled();
});

it("passes the run's starter on, limited to that run and without command access", async () => {
  const [ctx] = await tap(STARTER);
  expect(ctx).toMatchObject({
    CommandBody: "/stop",
    SenderId: String(STARTER),
    StopRunOnly: true,
    CommandAuthorized: false,
  });
  expect(checkStop).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      provider: "telegram",
      senderId: String(STARTER),
      sessionKey: expect.stringContaining("-1005678"),
    }),
  );
  expect(editMessageReplyMarkupSpy).not.toHaveBeenCalled();
});

it("refuses an outsider in a shared room and leaves the button alone", async () => {
  expect(await tap(OUTSIDER)).toEqual([]);
  expect(checkStop).toHaveBeenCalledOnce();
  expect(editMessageReplyMarkupSpy).not.toHaveBeenCalled();
});

it("answers a refused tap so that only the presser sees it", async () => {
  const sendMessage = vi.fn(async () => ({}));
  const outcome = await precheckTelegramStopPress({
    api: { raw: { sendMessage } } as never,
    cfg,
    accountId: "default",
    senderId: String(OUTSIDER),
    chatId: chat.id,
    isGroup: true,
    isForum: false,
    threadSpec: { scope: "none" },
    effectiveGroupAllow: { entries: [], hasWildcard: false, hasEntries: false } as never,
    resolveSessionKey: async () => "agent:main:telegram:group:-1005678",
    callbackQueryId: "cq",
  });
  expect(outcome).toBe("stop");
  expect(sendMessage).toHaveBeenCalledExactlyOnceWith({
    chat_id: chat.id,
    text: REFUSED,
    ephemeral_message_parameters: { receiver_user_id: OUTSIDER, callback_query_id: "cq" },
  });
});

it("stays /stop's own check under a core without this one", async () => {
  delete globals[KEY];
  expect(await tap(STARTER)).toEqual([]);
});
