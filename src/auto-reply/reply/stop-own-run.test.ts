// Fork: who may use the Stop button without /stop access, and what their press stops.
import path from "node:path";
import { expectDefined } from "@openclaw/normalization-core/expect";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clearRuntimeConfigSnapshot, setRuntimeConfigSnapshot } from "../../config/config.js";
import { loadSessionEntry, replaceSessionEntry } from "../../config/sessions/session-accessor.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import type { ReplyOperation } from "../../sessions/session-controller.contracts.js";
import { captureSessionTarget } from "../../sessions/session-controller.lifecycle.js";
import { createReplyOperation } from "../../sessions/session-controller.operation.js";
import { resetSessionControllerStateForTest } from "../../sessions/session-lifecycle-admission.test-support.js";
import { createSuiteTempRootTracker } from "../../test-helpers/temp-dir.js";
import {
  createAbortContinueReplyParts,
  handleAbortContinuePress,
  matchAbortContinuePress,
  rememberAbortContinueRequester,
  setAbortContinueTestSeams,
  type AbortContinueTicket,
} from "./abort-continue.js";
import {
  readAbortCutoffFromSessionEntry,
  resolveAbortCutoffFromContext,
  shouldSkipMessageByAbortCutoff,
} from "./abort-cutoff.js";
import { tryFastAbortFromMessage } from "./abort.js";
import { enqueueFollowupRun } from "./queue.js";
import { createQueueTestRun } from "./queue.test-helpers.js";
import { clearSessionQueues } from "./queue/cleanup.js";
import { getExistingFollowupQueue } from "./queue/state.js";
import { prepareReplyToolAuthority } from "./reply-tool-authority.js";
import { checkStopButtonPress, STOP_BUTTON_TEXT } from "./stop-button-check.js";
import { buildTestCtx } from "./test-ctx.js";

const SESSION = "agent:main:discord:channel:555";
const OWNER = "111";
const STARTER = "222";
const CREATOR = "333";
const OUTSIDER = "444";

const dirs = createSuiteTempRootTracker({ prefix: "openclaw-stop-own-run-" });
let cfg: OpenClawConfig;
let storePath: string;
const running: ReplyOperation[] = [];

beforeAll(() => dirs.setup());
afterAll(() => dirs.cleanup());
beforeEach(async () => {
  storePath = path.join(await dirs.make("case"), "sessions.json");
  // A shared room as it is run for real: only the owner is on the command list.
  cfg = {
    session: { store: storePath },
    commands: { ownerAllowFrom: [`discord:${OWNER}`], allowFrom: { discord: [OWNER] } },
  } as unknown as OpenClawConfig;
  setRuntimeConfigSnapshot(cfg);
  await replaceSessionEntry(
    { storePath, sessionKey: SESSION },
    { sessionId: "session-a", updatedAt: Date.now() },
  );
});
afterEach(() => {
  for (const operation of running.splice(0)) {
    operation.complete();
  }
  clearSessionQueues([SESSION], "reset");
  resetSessionControllerStateForTest();
  clearRuntimeConfigSnapshot();
  setAbortContinueTestSeams();
});

function ctxFrom(senderId: string, body: string, extra: Record<string, unknown> = {}) {
  return buildTestCtx({
    Provider: "discord",
    Surface: "discord",
    OriginatingChannel: "discord",
    From: "discord:channel:555",
    To: "channel:555",
    ChatType: "channel",
    AccountId: "default",
    SenderId: senderId,
    Body: body,
    CommandBody: body,
    RawBody: body,
    CommandAuthorized: false,
    SessionKey: SESSION,
    CommandTargetSessionKey: SESSION,
    ...extra,
  });
}

function followupFrom(senderId: string, prompt: string) {
  return createQueueTestRun(
    { prompt, originatingChannel: "discord" },
    {
      agentId: "main",
      sessionKey: SESSION,
      sessionId: "session-a",
      messageProvider: "discord",
      agentAccountId: "default",
      senderId,
      config: cfg,
    },
  );
}

/** A run in progress that `senderId` started, on a backend that ends when it is cancelled. */
async function startRun(senderId: string) {
  const target = captureSessionTarget({
    storeScope: storePath,
    sessionKey: SESSION,
    incarnation: "session-a",
    agentId: "main",
  });
  const operation = createReplyOperation({
    agentId: "main",
    sessionKey: target.sessionKey,
    sessionId: expectDefined(target.incarnation, "operation session"),
    target,
    resetTriggered: false,
  });
  running.push(operation);
  await operation.bindToolAuthoritySnapshotAsync(
    prepareReplyToolAuthority(followupFrom(senderId, "work")),
  );
  operation.setPhase("running");
  operation.attachBackend({
    kind: "embedded",
    runId: "run-a",
    isStreaming: () => true,
    cancel: () => queueMicrotask(() => operation.complete()),
  });
  return operation;
}

const check = (senderId: string, provider = "discord") =>
  checkStopButtonPress({ cfg, provider, accountId: "default", senderId, sessionKey: SESSION });
const press = (senderId: string) =>
  tryFastAbortFromMessage({ ctx: ctxFrom(senderId, "/stop", { StopRunOnly: true }), cfg });

describe("Stop button without /stop access", () => {
  it("refuses everyone in a shared room but the owner and the run's starter", async () => {
    const operation = await startRun(STARTER);
    expect(check(STARTER)).toEqual({ allowed: true });
    expect(check(OWNER)).toEqual({ allowed: true });
    for (const senderId of [CREATOR, OUTSIDER]) {
      expect(check(senderId)).toEqual({
        allowed: false,
        reason: "refused",
        message: STOP_BUTTON_TEXT.refused,
      });
      // The channel's check is not the only gate: a press that got past it stops nothing.
      expect(await press(senderId)).toEqual({ handled: true, aborted: false });
    }
    expect(operation.abortSignal.aborted).toBe(false);
  });

  it("does not take the same id on another channel for the starter", async () => {
    await startRun(STARTER);
    expect(check(STARTER, "telegram")).toMatchObject({ allowed: false, reason: "refused" });
  });

  it.each([STARTER, OWNER])("lets %s stop the run in progress", async (senderId) => {
    const operation = await startRun(STARTER);
    const result = await press(senderId);
    expect(result).toMatchObject({
      handled: true,
      aborted: true,
      startedBy: JSON.stringify(["discord", "default", STARTER]),
    });
    expect(operation.abortSignal.aborted).toBe(true);
  });

  it("keeps the run its starter's when someone else writes into it, and keeps their message", async () => {
    const operation = await startRun(STARTER);
    enqueueFollowupRun(
      SESSION,
      followupFrom(CREATOR, "and then this"),
      { mode: "collect", debounceMs: 0, cap: 20, dropPolicy: "summarize" },
      "none",
    );
    expect(check(CREATOR)).toMatchObject({ allowed: false, reason: "refused" });
    expect(await press(STARTER)).toMatchObject({ aborted: true });
    expect(operation.abortSignal.aborted).toBe(true);
    expect(getExistingFollowupQueue(SESSION)?.items.map((item) => item.prompt)).toEqual([
      "and then this",
    ]);
  });

  it("stops nothing once the run is over", async () => {
    const operation = await startRun(STARTER);
    operation.complete();
    expect(check(STARTER)).toEqual({
      allowed: false,
      reason: "idle",
      message: STOP_BUTTON_TEXT.idle,
    });
    expect(await press(STARTER)).toEqual({ handled: true, aborted: false });
  });

  it("does not stop the next person's run for the previous starter", async () => {
    (await startRun(STARTER)).complete();
    const next = await startRun(CREATOR);
    expect(check(STARTER)).toMatchObject({ allowed: false, reason: "refused" });
    expect(await press(STARTER)).toEqual({ handled: true, aborted: false });
    expect(next.abortSignal.aborted).toBe(false);
  });

  it.each([
    { who: "someone with /stop", senderId: OWNER, extra: { CommandAuthorized: true } },
    { who: "the run's starter", senderId: STARTER, extra: { StopRunOnly: true } },
  ])("answers the message after a Stop pressed by $who", async ({ who, senderId, extra }) => {
    const operation = await startRun(STARTER);
    const pressed = ctxFrom(senderId, "/stop", {
      ...extra,
      MessageSid: "317093238396409026",
      MessageSidIsEvent: true,
      Timestamp: 5000,
    });
    expect((await tryFastAbortFromMessage({ ctx: pressed, cfg })).aborted, who).toBe(true);
    expect(operation.abortSignal.aborted).toBe(true);
    const entry = loadSessionEntry({ storePath, sessionKey: SESSION });
    expect(entry?.abortedLastRun).toBe(true);
    expect(entry?.abortCutoffMessageSid).toBeUndefined();
    const cutoff = readAbortCutoffFromSessionEntry(entry);
    const next = resolveAbortCutoffFromContext(
      ctxFrom(senderId, "and now?", { MessageSid: "61", Timestamp: 6000 }),
    );
    expect(
      shouldSkipMessageByAbortCutoff({
        cutoffMessageSid: cutoff?.messageSid,
        cutoffTimestamp: cutoff?.timestamp,
        messageSid: next?.messageSid,
        timestamp: next?.timestamp,
      }),
    ).toBe(false);
  });

  it("leaves typed /stop refused for the starter", async () => {
    const operation = await startRun(STARTER);
    const result = await tryFastAbortFromMessage({ ctx: ctxFrom(STARTER, "/stop"), cfg });
    expect(result.aborted).toBe(false);
    expect(operation.abortSignal.aborted).toBe(false);
  });

  it("offers Continue to the run's starter, not to whoever wrote last", async () => {
    const tickets = new Map<string, AbortContinueTicket>();
    const store = {
      register: async (key: string, value: AbortContinueTicket) => {
        tickets.set(key, value);
      },
      registerIfAbsent: async () => true,
      lookup: async (key: string) => tickets.get(key),
    };
    setAbortContinueTestSeams({
      stores: { tickets: store, claims: store as never },
      readSession: async () => ({ sessionId: "session-a", startedAt: 1, abortedLastRun: true }),
      readTranscript: async () => [],
    });
    rememberAbortContinueRequester(SESSION, ctxFrom(STARTER, "post the report"));
    rememberAbortContinueRequester(SESSION, ctxFrom(CREATOR, "nice"));
    await startRun(STARTER);
    const { startedBy } = await press(STARTER);
    const parts = (await createAbortContinueReplyParts({
      cfg,
      ctx: ctxFrom(STARTER, "/stop"),
      targetSessionKey: SESSION,
      startedBy,
    })) as { presentation: { blocks: Array<{ buttons: Array<{ action: { value: string } }> }> } };
    const value = parts.presentation.blocks[0]!.buttons[0]!.action.value;
    const ticket = tickets.get(matchAbortContinuePress(`callback_data: ${value.slice(2)}`)!);
    expect(JSON.stringify(ticket)).toContain(STARTER);
    expect(JSON.stringify(ticket)).not.toContain(CREATOR);
  });

  it.each([
    { who: "the starter", presser: STARTER },
    { who: "an owner", presser: OWNER },
  ])("a run resumed by $who is still the starter's to stop", async ({ presser }) => {
    const tickets = new Map<string, AbortContinueTicket>();
    const claims = new Set<string>();
    setAbortContinueTestSeams({
      stores: {
        tickets: {
          register: async (key: string, value: AbortContinueTicket) => {
            tickets.set(key, value);
          },
          lookup: async (key: string) => tickets.get(key),
        },
        claims: {
          registerIfAbsent: async (key: string) => !claims.has(key) && Boolean(claims.add(key)),
          lookup: async () => undefined,
        },
      },
      readSession: async () => ({ sessionId: "session-a", startedAt: 1, abortedLastRun: true }),
      readTranscript: async () => [],
    });
    rememberAbortContinueRequester(SESSION, ctxFrom(STARTER, "post the report"));
    const first = await startRun(STARTER);
    const { startedBy } = await press(STARTER);
    await expect.poll(() => running.includes(first) && first.abortSignal.aborted).toBe(true);
    first.complete();
    await createAbortContinueReplyParts({
      cfg,
      ctx: ctxFrom(STARTER, "/stop"),
      targetSessionKey: SESSION,
      startedBy,
    });
    const ticketId = [...tickets.keys()][0]!;
    const ctx = ctxFrom(presser, `callback_data: abortcont:${ticketId}`);
    const outcome = await handleAbortContinuePress({ cfg, ctx, ticketId, sessionKey: SESSION });
    expect(outcome.kind).toBe("continue");

    // Dispatch goes on with the context the press left behind.
    const resumed = await startRun(ctx.SenderId!);
    expect(check(STARTER)).toEqual({ allowed: true });
    expect(check(OWNER)).toEqual({ allowed: true });
    expect(check(OUTSIDER)).toMatchObject({ allowed: false, reason: "refused" });
    expect(await press(OUTSIDER)).toEqual({ handled: true, aborted: false });
    expect(resumed.abortSignal.aborted).toBe(false);
    expect((await press(STARTER)).aborted).toBe(true);
    expect(resumed.abortSignal.aborted).toBe(true);
  });
});
