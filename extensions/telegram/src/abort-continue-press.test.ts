import { afterEach, describe, expect, it, vi } from "vitest";
import { precheckTelegramAbortContinuePress } from "./abort-continue-press.js";

const KEY = Symbol.for("openclaw.abortContinue");
type Check = { allowed: boolean; reason?: string; message?: string } | undefined;

function installCore(check: Check) {
  (globalThis as Record<symbol, unknown>)[KEY] = {
    version: 1,
    parseValue: (value: string | undefined) =>
      value?.replace(/^::/, "").startsWith("abortcont:") ? "id" : undefined,
    checkPress: vi.fn(async () => check),
  };
}

function run(params: { data?: string; isGroup?: boolean }) {
  const sendMessage = vi.fn(async () => ({}));
  const result = precheckTelegramAbortContinuePress({
    api: { raw: { sendMessage } } as never,
    cfg: {} as never,
    data: params.data ?? "::abortcont:abcdefgh",
    senderId: "42",
    chatId: -100,
    isGroup: params.isGroup ?? true,
    callbackQueryId: "cq",
  });
  return { result, sendMessage };
}

afterEach(() => {
  delete (globalThis as Record<symbol, unknown>)[KEY];
});

describe("telegram Continue pre-check", () => {
  it("passes other buttons and works without the core feature", async () => {
    installCore({ allowed: false, reason: "refused", message: "no" });
    expect(await run({ data: "::approve 1" }).result).toBe("pass");
    delete (globalThis as Record<symbol, unknown>)[KEY];
    expect(await run({}).result).toBe("pass");
  });

  it("passes an allowed press on to the normal claim", async () => {
    installCore({ allowed: true });
    const { result, sendMessage } = run({});
    expect(await result).toBe("pass");
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("refuses a stranger with a message only they see", async () => {
    installCore({ allowed: false, reason: "refused", message: "Only the person who asked" });
    const { result, sendMessage } = run({});
    expect(await result).toBe("stop");
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        chat_id: -100,
        text: "Only the person who asked",
        ephemeral_message_parameters: { receiver_user_id: 42, callback_query_id: "cq" },
      }),
    );
  });

  it("stops a repeat press silently", async () => {
    installCore({ allowed: false, reason: "claimed" });
    const { result, sendMessage } = run({});
    expect(await result).toBe("stop");
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("answers in a private chat with a plain message", async () => {
    installCore({ allowed: false, reason: "unknown", message: "expired" });
    const { result, sendMessage } = run({ isGroup: false });
    expect(await result).toBe("stop");
    expect(sendMessage).toHaveBeenCalledWith({ chat_id: -100, text: "expired" });
  });
});
