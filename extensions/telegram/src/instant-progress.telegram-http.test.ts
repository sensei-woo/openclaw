// Fork: the progress message and its Stop button appear when the run starts, not at its first tool.
import { describe, expect, it, vi } from "vitest";
import type { ReplyResolverOptions } from "./bot-message-dispatch.telegram-http.test-support.js";
import { createTelegramDispatchHttpFixture } from "./bot-message-dispatch.telegram-http.test-support.js";
import { INSTANT_PROGRESS_DELAY_MS } from "./instant-progress-start.js";
import { buildTelegramStopButtonMarkup, buildTelegramStopButtonRow } from "./stop-button.js";

describe("Telegram progress at the start of a run", () => {
  const http = createTelegramDispatchHttpFixture();
  type Scenario = NonNullable<Parameters<typeof http.dispatchProgressTurn>[1]>;
  const dispatch = (
    events: (options: NonNullable<ReplyResolverOptions>) => Promise<void>,
    scenario: Partial<Scenario> = {},
  ) =>
    http.dispatchProgressTurn(async (options) => await events(options!), {
      mode: "progress",
      toolProgress: true,
      ...scenario,
    });
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const sentTexts = () => http.callsFor("sendMessage").map((call) => String(call.fields.text));

  it("shows Thinking… with Stop before any tool, then the work, then only the answer", async () => {
    await dispatch(
      async (options) => {
        await options.onRunProgressStart?.();
        await wait(INSTANT_PROGRESS_DELAY_MS - 100);
        expect(http.texts()).toEqual([]);
        await wait(100);
        await http.waitForContaining("Thinking…", "sendMessage");
        const [messageId] = [...http.visibleMessages.keys()];
        expect(http.visibleMarkup.get(messageId!)).toEqual(buildTelegramStopButtonMarkup());
        await http.emitToolStart(options, { name: "exec", phase: "start", toolCallId: "t1" });
        await wait(2_000);
        await http.waitForMethod("editMessageText");
        expect(http.texts()).toHaveLength(1);
        expect(http.texts()[0]).not.toContain("Thinking…");
      },
      { finalReply: { text: "Done." } },
    );
    expect(http.texts()).toEqual(["Done."]);
  });

  it("keeps Stop inside the message with richButtons, on the first send and on edits", async () => {
    const lastBlock = (call: { fields: Record<string, unknown> }) =>
      (call.fields.rich_message as { blocks: unknown[] }).blocks.at(-1);
    await dispatch(
      async (options) => {
        await options.onRunProgressStart?.();
        await wait(INSTANT_PROGRESS_DELAY_MS);
        await http.waitForMethod("sendRichMessage");
        await http.emitToolStart(options, { name: "exec", phase: "start", toolCallId: "t1" });
        await wait(2_000);
        await http.waitForMethod("editMessageText");
        const calls = [...http.callsFor("sendRichMessage"), ...http.callsFor("editMessageText")];
        expect(calls.length).toBeGreaterThan(1);
        for (const call of calls) {
          expect(lastBlock(call)).toEqual(buildTelegramStopButtonRow());
          expect(call.fields).not.toHaveProperty("reply_markup");
        }
      },
      {
        telegramCfg: { richMessages: true, richButtons: true },
        finalReply: { text: "Done." },
      },
    );
    expect(http.texts()).toHaveLength(1);
    expect(http.texts()[0]).toContain("Done.");
    expect(http.texts()[0]).not.toContain("🛑");
  });

  it("stops saying Thinking… at the first tool even when tools are not listed", async () => {
    await dispatch(
      async (options) => {
        await options.onRunProgressStart?.();
        await wait(INSTANT_PROGRESS_DELAY_MS);
        await http.waitForContaining("Thinking…", "sendMessage");
        await http.emitToolStart(options, { name: "exec", phase: "start", toolCallId: "t1" });
        await wait(2_000);
        await http.waitForMethod("editMessageText");
        expect(http.texts()).toHaveLength(1);
        expect(http.texts()[0]).not.toContain("Thinking…");
      },
      { toolProgress: false, finalReply: { text: "Done." } },
    );
    expect(http.texts()).toEqual(["Done."]);
  });

  it("posts nothing extra for a quick reply", async () => {
    await dispatch(
      async (options) => {
        await options.onRunProgressStart?.();
        await wait(INSTANT_PROGRESS_DELAY_MS - 200);
      },
      { finalReply: { text: "Hi." } },
    );
    await wait(5_000);
    expect(sentTexts()).toEqual(["Hi."]);
  });

  it("leaves no Thinking… message when the turn has no answer", async () => {
    await dispatch(
      async (options) => {
        await options.onRunProgressStart?.();
        await wait(INSTANT_PROGRESS_DELAY_MS);
        await http.waitForContaining("Thinking…", "sendMessage");
      },
      { finalReply: [] },
    );
    expect(http.texts().join("\n")).not.toContain("Thinking…");
    expect([...http.visibleMarkup.values()]).toEqual([]);
  });

  it("leaves no Thinking… message and no Stop button after a failed turn", async () => {
    await dispatch(
      async (options) => {
        await options.onRunProgressStart?.();
        await wait(INSTANT_PROGRESS_DELAY_MS);
        await http.waitForContaining("Thinking…", "sendMessage");
        throw new Error("model failed");
      },
      { allowErrors: true },
    );
    expect(http.texts().join("\n")).not.toContain("Thinking…");
    expect([...http.visibleMarkup.values()]).toEqual([]);
  });

  it("posts nothing for an ambient room event", async () => {
    const context = http.createContext();
    context.ctxPayload.InboundEventKind = "room_event";
    await dispatch(
      async (options) => {
        await options.onRunProgressStart?.();
        await wait(INSTANT_PROGRESS_DELAY_MS * 3);
      },
      { context, finalReply: [] },
    );
    expect(sentTexts()).toEqual([]);
  });

  it("posts nothing early while Telegram types the answer out live", async () => {
    await dispatch(
      async (options) => {
        await options.onRunProgressStart?.();
        await wait(INSTANT_PROGRESS_DELAY_MS * 3);
        expect(sentTexts()).toEqual([]);
      },
      { mode: "partial", finalReply: { text: "Done." } },
    );
  });

  it("keeps a configured label", async () => {
    await dispatch(
      async (options) => {
        await options.onRunProgressStart?.();
        await wait(INSTANT_PROGRESS_DELAY_MS);
        await http.waitForContaining("On it", "sendMessage");
      },
      {
        telegramCfg: { streaming: { mode: "progress", progress: { label: "On it" } } },
        finalReply: { text: "Done." },
      },
    );
    expect(sentTexts().join("\n")).not.toContain("Thinking…");
  });

  it("gives a queued follow-up its own message", async () => {
    let queued: ReplyResolverOptions;
    await http.dispatchProgressTurn(
      async (_options, channelOptions) => {
        queued = channelOptions;
        await channelOptions?.onRunProgressStart?.();
        await wait(INSTANT_PROGRESS_DELAY_MS);
        await http.waitForContaining("Thinking…", "sendMessage");
      },
      { mode: "progress", toolProgress: true, finalReply: { text: "Done." } },
    );
    expect(http.texts()).toEqual(["Done."]);

    await queued?.onQueuedFollowupAdmitted?.();
    await queued?.onRunProgressStart?.();
    await wait(INSTANT_PROGRESS_DELAY_MS);
    await vi.waitFor(() =>
      expect(http.texts()).toEqual(["Done.", expect.stringContaining("Thinking…")]),
    );
    await queued?.onQueuedFollowupSettled?.();
    // Retired drafts are deleted a few seconds later, apart from the turn.
    await wait(4_100);
    await vi.waitFor(() => expect(http.texts()).toEqual(["Done."]));
  });
});
