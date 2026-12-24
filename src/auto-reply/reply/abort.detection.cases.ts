import { expect, it } from "vitest";
import { resolveAbortCutoffFromContext, shouldSkipMessageByAbortCutoff } from "./abort-cutoff.js";
import { getAbortMemory, isAbortRequestText } from "./abort-primitives.js";

export function registerAbortDetectionCases(
  setTrackedAbortMemory: (key: string, value: boolean) => void,
) {
  it("isAbortRequestText aligns abort command semantics", () => {
    const started = performance.now();
    expect(isAbortRequestText("/stop")).toBe(true);
    expect(isAbortRequestText("/STOP")).toBe(true);
    expect(isAbortRequestText("/stop!!!")).toBe(true);
    expect(isAbortRequestText("stop")).toBe(false);
    expect(isAbortRequestText("STOP")).toBe(false);
    expect(isAbortRequestText("stop action")).toBe(false);
    expect(isAbortRequestText(`stop${"!".repeat(40_000)}`)).toBe(false);
    expect(isAbortRequestText("停下来")).toBe(false);
    expect(isAbortRequestText("暂停")).toBe(false);
    expect(isAbortRequestText("やめて")).toBe(false);
    expect(isAbortRequestText("остановись")).toBe(false);
    expect(isAbortRequestText("halt")).toBe(false);
    expect(isAbortRequestText("stopp")).toBe(false);
    expect(isAbortRequestText("pare")).toBe(false);
    expect(isAbortRequestText(" توقف ")).toBe(false);
    expect(isAbortRequestText("/stop@openclaw_bot", { botUsername: "openclaw_bot" })).toBe(true);
    expect(isAbortRequestText("/Stop@openclaw_bot", { botUsername: "openclaw_bot" })).toBe(true);
    expect(
      isAbortRequestText("/stop@unresolved_bot", {
        targetedCommandMode: "pre-identity",
      }),
    ).toBe(true);
    expect(
      isAbortRequestText("/stop@unresolved_bot!", {
        targetedCommandMode: "pre-identity",
      }),
    ).toBe(true);
    expect(
      isAbortRequestText("/queue@unresolved_bot", {
        targetedCommandMode: "pre-identity",
      }),
    ).toBe(false);
    expect(
      isAbortRequestText("/stop@some_other_bot", {
        botUsername: "openclaw_bot",
        targetedCommandMode: "pre-identity",
      }),
    ).toBe(false);

    expect(isAbortRequestText("/status")).toBe(false);
    expect(isAbortRequestText(`${"!".repeat(40_000)}a`)).toBe(false);
    expect(isAbortRequestText("please wait")).toBe(false);
    expect(isAbortRequestText("do not do that")).toBe(false);
    expect(isAbortRequestText("please do not do that")).toBe(false);
    expect(isAbortRequestText("/abort")).toBe(false);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("removes abort memory entry when flag is reset", () => {
    setTrackedAbortMemory("session-1", true);
    expect(getAbortMemory("session-1")).toBe(true);

    setTrackedAbortMemory("session-1", false);
    expect(getAbortMemory("session-1")).toBeUndefined();
  });

  it("caps abort memory tracking to a bounded max size", () => {
    for (let i = 0; i < 2105; i += 1) {
      setTrackedAbortMemory(`bounded-memory-session-${i}`, true);
    }
    expect(getAbortMemory("bounded-memory-session-0")).toBeUndefined();
    expect(getAbortMemory("bounded-memory-session-2104")).toBe(true);
  });

  it("treats numeric message IDs at or before cutoff as stale", () => {
    expect(
      shouldSkipMessageByAbortCutoff({
        cutoffMessageSid: "200",
        messageSid: "199",
      }),
    ).toBe(true);
    expect(
      shouldSkipMessageByAbortCutoff({
        cutoffMessageSid: "200",
        messageSid: "200",
      }),
    ).toBe(true);
    expect(
      shouldSkipMessageByAbortCutoff({
        cutoffMessageSid: "200",
        messageSid: "201",
      }),
    ).toBe(false);
  });

  it("places a button press by its time, whichever side of the Stop it is on", () => {
    const at = (MessageSid: string, Timestamp: number, MessageSidIsEvent?: boolean) =>
      resolveAbortCutoffFromContext({ MessageSid, Timestamp, MessageSidIsEvent });
    const skips = (cutoff: ReturnType<typeof at>, incoming: ReturnType<typeof at>) =>
      shouldSkipMessageByAbortCutoff({
        cutoffMessageSid: cutoff?.messageSid,
        cutoffTimestamp: cutoff?.timestamp,
        messageSid: incoming?.messageSid,
        timestamp: incoming?.timestamp,
      });
    const stopPress = at("317093238396409026", 5000, true);
    // The message after a pressed Stop is answered; one queued before it is not.
    expect(skips(stopPress, at("61", 6000))).toBe(false);
    expect(skips(stopPress, at("59", 4000))).toBe(true);
    // So is a pressed Continue, whose id may be below the Stop's.
    expect(skips(stopPress, at("217093238396409026", 7000, true))).toBe(false);
    expect(skips(at("63", 5000), at("12", 6000, true))).toBe(false);
    // A /stop typed in Discord does not silence the same session's Telegram chat.
    expect(skips(at("1453219876543210987", 5000), at("61", 6000))).toBe(false);
    expect(skips(at("1453219876543210987", 5000), at("61", 4000))).toBe(true);
    // Telegram times are whole seconds, so the id still decides within one.
    expect(skips(at("63", 5000), at("62", 5000))).toBe(true);
    expect(skips(at("63", 5000), at("64", 5000))).toBe(false);
  });

  it("falls back to timestamp cutoff when message IDs are unavailable", () => {
    expect(
      shouldSkipMessageByAbortCutoff({
        cutoffTimestamp: 2000,
        timestamp: 1999,
      }),
    ).toBe(true);
    expect(
      shouldSkipMessageByAbortCutoff({
        cutoffTimestamp: 2000,
        timestamp: 2000,
      }),
    ).toBe(true);
    expect(
      shouldSkipMessageByAbortCutoff({
        cutoffTimestamp: 2000,
        timestamp: 2001,
      }),
    ).toBe(false);
  });
}
