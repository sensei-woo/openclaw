import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertTelegramEphemeralSendSupported,
  readTelegramEphemeralReceiver,
} from "./action-params.js";
import { consumeTelegramButtonPress } from "./callback-press.js";
import {
  setTelegramButtonPressStoreForTests,
  type TelegramButtonPressRecord,
} from "./rich-buttons.js";
import { toTelegramRichMessageContextParams } from "./rich-message.js";

const cfg = { channels: { telegram: { richMessages: true, richButtons: true } } };
const USER = 4242;
const GROUP = -1004242;

function fakeApi() {
  const raw = {
    editMessageText: vi.fn(async () => true),
    editMessageReplyMarkup: vi.fn(async () => true),
    editEphemeralMessageText: vi.fn(async () => true),
    editEphemeralMessageReplyMarkup: vi.fn(async () => true),
  };
  return { raw, api: { raw } as never };
}

const rowA = { type: "buttons", buttons: [{ text: "Approve A", callback_data: "test approve a" }] };
const rowB = { type: "buttons", buttons: [{ text: "Approve B", callback_data: "test approve b" }] };
const richMessage = {
  message_id: 77,
  date: 1,
  chat: { id: USER },
  rich_message: {
    blocks: [
      { type: "paragraph", text: "TEST line A" },
      rowA,
      { type: "paragraph", text: "TEST line B" },
      rowB,
    ],
  },
};

let claims: Map<string, TelegramButtonPressRecord>;
beforeEach(() => {
  claims = new Map();
  setTelegramButtonPressStoreForTests({
    registerIfAbsent: async (key, value) => {
      if (claims.has(key)) {
        return false;
      }
      claims.set(key, value);
      return true;
    },
    lookup: async (key) => claims.get(key),
  });
});
afterEach(() => setTelegramButtonPressStoreForTests());

function press(
  api: never,
  callbackData: string,
  callbackQueryId: string,
  callbackMessage: object = richMessage,
) {
  return consumeTelegramButtonPress({
    api,
    cfg,
    accountId: "default",
    callbackMessage,
    callbackData,
    callbackQueryId,
    senderId: String(USER),
    callbackDataOnKeyboard: false,
  });
}

describe("consumeTelegramButtonPress", () => {
  it("greys out the pressed rich row once and refuses another tap", async () => {
    const { raw, api } = fakeApi();
    expect(await press(api, "test approve a", "q1")).toBe("consumed");
    expect(await press(api, "test approve a", "q2")).toBe("repeat");
    expect(raw.editMessageText).toHaveBeenCalledOnce();
    expect(raw.editMessageText).toHaveBeenCalledWith({
      chat_id: USER,
      message_id: 77,
      rich_message: {
        blocks: [
          richMessage.rich_message.blocks[0],
          { type: "buttons", buttons: [{ text: "✓ Approve A", disabled: {} }] },
          richMessage.rich_message.blocks[2],
          rowB,
        ],
      },
    });
  });

  it("lets the callback that owns a press run again after a failure or restart", async () => {
    const { api } = fakeApi();
    // First delivery claims the row, then the turn never gets adopted (crash, retryable error).
    expect(await press(api, "test approve a", "q1")).toBe("consumed");
    // Telegram or the ingress spool delivers the same callback query again: it runs.
    expect(await press(api, "test approve a", "q1")).toBe("consumed");
    // A second tap is a different callback query: it does not.
    expect(await press(api, "test approve a", "q2")).toBe("repeat");
  });

  it("draws the edit from every consumed row, not the tap's stale snapshot", async () => {
    const { raw, api } = fakeApi();
    expect(await press(api, "test approve a", "q1")).toBe("consumed");
    // The second tap left the client before the first edit landed: its snapshot shows row A live.
    expect(await press(api, "test approve b", "q2")).toBe("consumed");
    expect(raw.editMessageText).toHaveBeenLastCalledWith(
      expect.objectContaining({
        rich_message: {
          blocks: [
            richMessage.rich_message.blocks[0],
            { type: "buttons", buttons: [{ text: "Approve A", disabled: {} }] },
            richMessage.rich_message.blocks[2],
            { type: "buttons", buttons: [{ text: "✓ Approve B", disabled: {} }] },
          ],
        },
      }),
    );
  });

  it("keeps rows with the same value independent", async () => {
    const { raw, api } = fakeApi();
    const twoSkips = {
      ...richMessage,
      rich_message: {
        blocks: [
          { type: "buttons", buttons: [{ text: "Skip", callback_data: "skip" }] },
          { type: "buttons", buttons: [{ text: "Skip", callback_data: "tgr1:1:skip" }] },
        ],
      },
    };
    expect(await press(api, "tgr1:1:skip", "q1", twoSkips)).toBe("consumed");
    expect(raw.editMessageText).toHaveBeenLastCalledWith(
      expect.objectContaining({
        rich_message: {
          blocks: [
            { type: "buttons", buttons: [{ text: "Skip", callback_data: "skip" }] },
            { type: "buttons", buttons: [{ text: "✓ Skip", disabled: {} }] },
          ],
        },
      }),
    );
    expect(await press(api, "skip", "q2", twoSkips)).toBe("consumed");
  });

  it("keeps stock behaviour for keyboards when richButtons is off", async () => {
    const { raw, api } = fakeApi();
    const outcome = await consumeTelegramButtonPress({
      api,
      cfg: { channels: { telegram: { richMessages: true } } },
      callbackMessage: {
        message_id: 5,
        chat: { id: 1 },
        reply_markup: { inline_keyboard: [[{ text: "Yes", callback_data: "yes" }]] },
      },
      callbackData: "yes",
      callbackQueryId: "q1",
      senderId: "1",
      callbackDataOnKeyboard: true,
    });
    expect(outcome).toBe("stock");
    expect(raw.editMessageReplyMarkup).not.toHaveBeenCalled();
  });

  it("greys out an ephemeral message's keyboard through the ephemeral edit", async () => {
    const { raw, api } = fakeApi();
    const callbackMessage = {
      message_id: 0,
      date: 9,
      ephemeral_message_id: 3,
      receiver_user: { id: USER },
      chat: { id: GROUP },
      reply_markup: {
        inline_keyboard: [
          [
            { text: "Yes, refund", callback_data: "test yes" },
            { text: "No", callback_data: "test no" },
          ],
        ],
      },
    };
    const keyboardPress = (callbackData: string, callbackQueryId: string) =>
      consumeTelegramButtonPress({
        api,
        cfg,
        callbackMessage,
        callbackData,
        callbackQueryId,
        senderId: String(USER),
        callbackDataOnKeyboard: true,
      });
    expect(await keyboardPress("test yes", "q1")).toBe("consumed");
    // The whole keyboard is consumed: "No" after "Yes" is a repeat too.
    expect(await keyboardPress("test no", "q2")).toBe("repeat");
    expect(raw.editEphemeralMessageReplyMarkup).toHaveBeenCalledWith({
      chat_id: GROUP,
      receiver_user_id: USER,
      ephemeral_message_id: 3,
      reply_markup: {
        inline_keyboard: [
          [
            { text: "✓ Yes, refund", disabled: {} },
            { text: "No", disabled: {} },
          ],
        ],
      },
    });
    expect(raw.editMessageReplyMarkup).not.toHaveBeenCalled();
  });

  it("still refuses another tap when greying out fails", async () => {
    const { raw, api } = fakeApi();
    raw.editMessageText.mockRejectedValueOnce(new Error("Bad Request: message is not modified"));
    expect(await press(api, "test approve a", "q1")).toBe("consumed");
    expect(await press(api, "test approve a", "q2")).toBe("repeat");
  });
});

describe("ephemeralTo", () => {
  it("accepts a user id for groups only", () => {
    expect(readTelegramEphemeralReceiver({ ephemeralTo: String(USER) }, String(GROUP))).toBe(USER);
    expect(readTelegramEphemeralReceiver({}, String(GROUP))).toBeUndefined();
    for (const blank of ["", "  "]) {
      expect(() => readTelegramEphemeralReceiver({ ephemeralTo: blank }, String(GROUP))).toThrow(
        /ephemeralTo is empty/,
      );
    }
    expect(() => readTelegramEphemeralReceiver({ ephemeralTo: "@someone" }, String(GROUP))).toThrow(
      /user id/,
    );
    expect(() =>
      readTelegramEphemeralReceiver({ ephemeralTo: String(USER) }, String(USER)),
    ).toThrow(/only in groups/);
  });

  it("refuses sends that have no recipient-only form, before anything is sent", () => {
    const base = { ephemeralReceiverUserId: USER };
    expect(() => assertTelegramEphemeralSendSupported({ ...base, location: true })).toThrow(
      /location or venue/,
    );
    expect(() => assertTelegramEphemeralSendSupported({ ...base, mediaCount: 2 })).toThrow(/album/);
    expect(() => assertTelegramEphemeralSendSupported({ ...base, pin: true })).toThrow(/pinning/);
    expect(() => assertTelegramEphemeralSendSupported({ ...base, reaction: true })).toThrow(
      /reaction/,
    );
    expect(() => assertTelegramEphemeralSendSupported({ ...base, mediaCount: 1 })).not.toThrow();
    expect(() =>
      assertTelegramEphemeralSendSupported({ location: true, mediaCount: 3, pin: true }),
    ).not.toThrow();
  });

  it("carries the receiver onto rich sends", () => {
    expect(
      toTelegramRichMessageContextParams({
        message_thread_id: 4,
        ephemeral_message_parameters: { receiver_user_id: USER },
      }),
    ).toEqual({
      message_thread_id: 4,
      ephemeral_message_parameters: { receiver_user_id: USER },
    });
  });
});

describe("ephemeral sends stay out of shared history", () => {
  it("records no prompt context for a message without an id", async () => {
    const { recordOutboundMessageForPromptContext } = await import("./outbound-message-context.js");
    expect(
      await recordOutboundMessageForPromptContext({
        cfg: {},
        account: { accountId: "default" } as never,
        chatId: GROUP,
        message: { message_id: 0, chat: { id: GROUP, type: "supergroup" } },
        messageId: 0,
        text: "TEST private",
      }),
    ).toBe(false);
  });
});
