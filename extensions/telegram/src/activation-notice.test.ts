import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildTelegramCatchupPrompt,
  handleTelegramCatchupPress,
  isTelegramCatchupData,
  resetTelegramActivationOffersForTests,
  selectTelegramActivationBacklog,
} from "./activation-notice.js";
import { buildTelegramStopButtonMarkup, isTelegramStopButtonData } from "./stop-button.js";

const cfg = {
  commands: { ownerAllowFrom: ["telegram:42"] },
  channels: { telegram: { activationNotice: { enabled: true } } },
} as never;

afterEach(() => resetTelegramActivationOffersForTests());

describe("telegram activation catch-up", () => {
  it("offers only person messages, no commands, nothing too old", () => {
    const now = Date.now();
    const backlog = selectTelegramActivationBacklog(
      [
        { sender: "Ada", body: "what does shipping cost?", timestamp: now - 1_000 },
        { sender: "Bo", body: "/status", timestamp: now - 900 },
        { sender: "Cy", body: "old", timestamp: now - 3 * 24 * 3_600_000 },
        { sender: "Di", body: "  ", timestamp: now - 800 },
      ],
      { maxMessages: 50, maxAgeMs: 24 * 3_600_000 },
      now,
    );
    expect(backlog.map((entry) => entry.sender)).toEqual(["Ada"]);
  });

  it("asks for one consolidated answer", () => {
    const prompt = buildTelegramCatchupPrompt({
      switcher: "@owner",
      backlog: [{ sender: "Ada", body: "what does shipping cost?" }],
    });
    expect(prompt).toContain("[Activation catch-up] @owner");
    expect(prompt).toContain("ONE message");
    expect(prompt).toContain("Ada:\nwhat does shipping cost?");
  });

  it("ignores a non-owner tap and closes an unknown offer as expired", async () => {
    const editMessageText = vi.fn(async () => ({}));
    const press = (senderId: string, data = "::actcatchup:go=1") =>
      handleTelegramCatchupPress({
        api: { editMessageText } as never,
        cfg,
        data,
        senderId,
        senderLabel: "@x",
        chatId: -100,
        messageId: 7,
        messageText: "🔔 I now answer every message here\nAnswer the 2 messages?",
      });
    expect(isTelegramCatchupData("::actcatchup:go=1")).toBe(true);
    expect(await press("99")).toBe("done");
    expect(editMessageText).not.toHaveBeenCalled();
    expect(await press("42")).toBe("done");
    expect(editMessageText).toHaveBeenCalledWith(
      -100,
      7,
      "🔔 I now answer every message here\n(This catch-up offer has expired.)",
      { reply_markup: { inline_keyboard: [] } },
    );
  });
});

describe("telegram progress Stop button", () => {
  it("is the native /stop command", () => {
    const data = buildTelegramStopButtonMarkup().inline_keyboard[0]![0]!.callback_data;
    expect(isTelegramStopButtonData(data)).toBe(true);
    expect(isTelegramStopButtonData("::abortcont:x")).toBe(false);
  });
});
