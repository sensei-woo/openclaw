import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import {
  ABORT_CONTINUE_TEXT,
  buildAbortContinuePrompt,
  checkAbortContinuePress,
  collectStoppedRunToolCalls,
  createAbortContinueReplyParts,
  handleAbortContinuePress,
  matchAbortContinuePress,
  rememberAbortContinueRequester,
  setAbortContinueTestSeams,
  type AbortContinueTicket,
} from "./abort-continue.js";
import { buildTestCtx } from "./test-ctx.js";

const SESSION = "agent:main:discord:channel:555";
const OWNER = "111";
const REQUESTER = "222";
const STRANGER = "333";

function memoryStore<T>() {
  const rows = new Map<string, T>();
  return {
    rows,
    register: async (key: string, value: T) => {
      rows.set(key, value);
    },
    registerIfAbsent: async (key: string, value: T) => {
      if (rows.has(key)) {
        return false;
      }
      rows.set(key, value);
      return true;
    },
    lookup: async (key: string) => rows.get(key),
  };
}

let tickets: ReturnType<typeof memoryStore<AbortContinueTicket>>;
let claims: ReturnType<typeof memoryStore<{ at: number; by: string }>>;
let session: { sessionId?: string; startedAt?: number; abortedLastRun?: boolean } | null;
let transcript: unknown[];

const cfg = {
  commands: { ownerAllowFrom: [`discord:${OWNER}`], allowFrom: { "*": ["*"] } },
} as unknown as OpenClawConfig;

function seams() {
  setAbortContinueTestSeams({
    stores: { tickets, claims },
    readSession: async () => session,
    readTranscript: async () => transcript,
  });
}

beforeEach(() => {
  tickets = memoryStore();
  claims = memoryStore();
  session = { sessionId: "s1", startedAt: 1_000, abortedLastRun: false };
  transcript = [];
  seams();
});
afterEach(() => setAbortContinueTestSeams());

function discordCtx(senderId: string, body: string, extra: Record<string, unknown> = {}) {
  return buildTestCtx({
    Provider: "discord",
    Surface: "discord",
    OriginatingChannel: "discord",
    From: "discord:channel:555",
    To: "channel:555",
    ChatType: "channel",
    AccountId: "default",
    SenderId: senderId,
    SenderName: `user${senderId}`,
    Body: body,
    CommandBody: body,
    RawBody: body,
    CommandAuthorized: true,
    ...extra,
  });
}

/** A run by REQUESTER, then a Stop that aborted it; returns the ticket id on the button. */
async function stopRun(stopper = OWNER): Promise<string> {
  rememberAbortContinueRequester(
    SESSION,
    discordCtx(REQUESTER, "post the weekly report", {
      CommandAuthorized: false,
      MemberRoleIds: ["creator-role"],
    }),
  );
  session = { sessionId: "s1", startedAt: 1_000, abortedLastRun: true };
  const parts = (await createAbortContinueReplyParts({
    cfg,
    ctx: discordCtx(stopper, "/stop"),
    targetSessionKey: SESSION,
  })) as { presentation: { blocks: unknown[] } };
  const block = parts.presentation.blocks[0] as { buttons: Array<{ action: { value: string } }> };
  const value = block.buttons[0]!.action.value;
  expect(value.startsWith("::abortcont:")).toBe(true);
  return matchAbortContinuePress(`callback_data: ${value.slice(2)}`)!;
}

function press(senderId: string, id: string, sessionKey = SESSION) {
  const ctx = discordCtx(senderId, `callback_data: abortcont:${id}`);
  return { ctx, result: handleAbortContinuePress({ cfg, ctx, ticketId: id, sessionKey }) };
}

describe("abort-continue button", () => {
  it("is offered only on button channels with a known requester", async () => {
    expect(
      await createAbortContinueReplyParts({
        cfg,
        ctx: discordCtx(OWNER, "/stop"),
        targetSessionKey: SESSION,
      }),
    ).toBeUndefined();
    rememberAbortContinueRequester(SESSION, discordCtx(REQUESTER, "hi"));
    const slack = buildTestCtx({ Provider: "slack", Surface: "slack", SenderId: OWNER });
    expect(
      await createAbortContinueReplyParts({ cfg, ctx: slack, targetSessionKey: SESSION }),
    ).toBeUndefined();
    expect(
      await createAbortContinueReplyParts({
        cfg,
        ctx: discordCtx(OWNER, "/stop"),
        targetSessionKey: SESSION,
      }),
    ).toBeDefined();
  });

  it("does not take a command or a bot as the run's requester", async () => {
    rememberAbortContinueRequester(SESSION, discordCtx(REQUESTER, "do the thing"));
    rememberAbortContinueRequester(SESSION, discordCtx(OWNER, "/status"));
    rememberAbortContinueRequester(SESSION, discordCtx("999", "beep", { SenderIsBot: true }));
    await createAbortContinueReplyParts({
      cfg,
      ctx: discordCtx(OWNER, "/stop"),
      targetSessionKey: SESSION,
    });
    expect([...tickets.rows.values()][0]?.requester.senderId).toBe(REQUESTER);
  });
});

describe("abort-continue press", () => {
  it("lets the requester resume their own run, as themselves", async () => {
    const id = await stopRun();
    const { ctx, result } = press(REQUESTER, id);
    expect((await result).kind).toBe("continue");
    expect(ctx.SenderId).toBe(REQUESTER);
    expect(ctx.CommandAuthorized).toBe(false);
    expect(ctx.BodyForAgent).toContain("[Continue after stop]");
    expect(ctx.commandText).not.toContain("abortcont");
  });

  it("runs an owner's press with the requester's identity and access, never the owner's", async () => {
    const id = await stopRun();
    const { ctx, result } = press(OWNER, id);
    expect((await result).kind).toBe("continue");
    expect(ctx.SenderId).toBe(REQUESTER);
    expect(ctx.SenderName).toBe(`user${REQUESTER}`);
    expect(ctx.CommandAuthorized).toBe(false);
    expect(ctx.MemberRoleIds).toEqual(["creator-role"]);
    expect(ctx.BodyForAgent).toContain(`user${OWNER} (id ${OWNER}), an owner, pressed Continue`);
  });

  it("refuses anyone else and leaves the button usable", async () => {
    const id = await stopRun();
    const refused = await press(STRANGER, id).result;
    expect(refused).toMatchObject({ kind: "reply", text: ABORT_CONTINUE_TEXT.refused });
    expect(claims.rows.size).toBe(0);
    expect((await press(REQUESTER, id).result).kind).toBe("continue");
  });

  it("is single-use: a second press does nothing", async () => {
    const id = await stopRun();
    expect((await press(REQUESTER, id).result).kind).toBe("continue");
    expect(await press(OWNER, id).result).toMatchObject({ kind: "silent", reason: "claimed" });
  });

  it("refuses once a newer run started or the session was replaced", async () => {
    const id = await stopRun();
    // The stopped run's own end event may rewrite startedAt: not a newer run.
    session = { sessionId: "s1", startedAt: 1_500, abortedLastRun: true };
    expect((await press(REQUESTER, id).result).kind).toBe("continue");
    claims.rows.clear();
    seams();
    const later = Date.now() + 1_000;
    session = { sessionId: "s1", startedAt: later, abortedLastRun: false };
    expect(await press(REQUESTER, id).result).toMatchObject({
      kind: "reply",
      text: ABORT_CONTINUE_TEXT.movedOn,
    });
    session = { sessionId: "s1", startedAt: later, abortedLastRun: true };
    expect((await press(OWNER, id).result).kind).toBe("reply");
    session = { sessionId: "s2", startedAt: 1_000, abortedLastRun: true };
    seams(); // past the per-person press limit
    expect((await press(OWNER, id).result).kind).toBe("reply");
    expect(claims.rows.size).toBe(0);
  });

  it("still works after a restart (memory gone, tickets persisted)", async () => {
    const id = await stopRun();
    seams(); // a restart: in-memory requesters and press times are gone, the stores remain
    expect((await press(REQUESTER, id).result).kind).toBe("continue");
  });

  it("says an unknown or expired ticket expired", async () => {
    expect(await press(REQUESTER, "nosuchticket").result).toMatchObject({
      kind: "reply",
      text: ABORT_CONTINUE_TEXT.expired,
    });
  });

  it("refuses a press routed to another conversation", async () => {
    const id = await stopRun();
    expect(await press(REQUESTER, id, "agent:main:discord:channel:777").result).toMatchObject({
      text: ABORT_CONTINUE_TEXT.otherChat,
    });
  });

  it("rate-limits rapid presses per person", async () => {
    const id = await stopRun();
    await press(STRANGER, id).result;
    expect(await press(STRANGER, id).result).toMatchObject({ reason: "rate-limited" });
  });
});

describe("telegram button", () => {
  it("is a native Telegram button, so its label is not echoed into the text", async () => {
    const tg = (senderId: string, body: string) =>
      buildTestCtx({ Provider: "telegram", Surface: "telegram", SenderId: senderId, Body: body, CommandBody: body, RawBody: body });
    rememberAbortContinueRequester(SESSION, tg(REQUESTER, "go"));
    const parts = await createAbortContinueReplyParts({ cfg, ctx: tg(OWNER, "/stop"), targetSessionKey: SESSION });
    expect(parts).toEqual({
      channelData: {
        telegram: {
          buttons: [[{ text: "▶️ Continue", callback_data: expect.stringMatching(/^::abortcont:/) }]],
        },
      },
    });
  });
});

describe("channel pre-check", () => {
  it("answers who may press without using the button up", async () => {
    const id = await stopRun();
    const value = `::abortcont:${id}`;
    const check = (senderId: string) =>
      checkAbortContinuePress({ cfg, value, provider: "discord", senderId });
    expect((await check(REQUESTER))?.allowed).toBe(true);
    expect((await check(OWNER))?.allowed).toBe(true);
    expect(await check(STRANGER)).toMatchObject({
      allowed: false,
      reason: "refused",
      message: ABORT_CONTINUE_TEXT.refused,
    });
    expect(await checkAbortContinuePress({ cfg, value: "::other", provider: "discord", senderId: OWNER })).toBeUndefined();
    await press(REQUESTER, id).result;
    expect(await check(OWNER)).toMatchObject({ allowed: false, reason: "claimed" });
  });
});

describe("what the resumed turn is told", () => {
  const messages = [
    { role: "user", content: "older request", timestamp: 500 },
    { role: "user", content: "post the weekly report", timestamp: 1_000 },
    {
      role: "assistant",
      timestamp: 1_100,
      content: [
        { type: "toolCall", id: "a", name: "read", arguments: { path: "report.md" } },
        { type: "toolCall", id: "b", name: "message", arguments: { action: "send", to: "#news" } },
        { type: "toolCall", id: "c", name: "cron", arguments: { action: "add" } },
      ],
    },
    { role: "toolResult", toolCallId: "a", content: [{ type: "text", text: "ok" }], timestamp: 1_200 },
    { role: "toolResult", toolCallId: "b", content: [{ type: "text", text: "sent" }], timestamp: 1_300 },
    {
      role: "toolResult",
      toolCallId: "c",
      isError: true,
      content: [{ type: "text", text: "Tool call aborted" }],
      timestamp: 1_400,
    },
  ];

  it("lists the completed calls and the ones with an unknown outcome", () => {
    const calls = collectStoppedRunToolCalls(messages, 1_000);
    expect(calls.map((c) => [c.name, c.status])).toEqual([
      ["read", "completed"],
      ["message", "completed"],
      ["cron", "unknown"],
    ]);
    const prompt = buildAbortContinuePrompt({
      ticket: { requester: { label: "Ada (id 222)" } as never, stoppedBy: { label: "Bo" } },
      calls,
      transcriptRead: true,
    });
    expect(prompt).toContain("do NOT run them again");
    expect(prompt).toContain('- message {"action":"send","to":"#news"}');
    expect(prompt).toContain("outcome is UNKNOWN");
    expect(prompt).toContain("check the current state first");
  });

  it("falls back to the last person message and reads Claude-style blocks", () => {
    const calls = collectStoppedRunToolCalls([
      { role: "user", content: "go" },
      { role: "assistant", content: [{ type: "tool_use", id: "x", name: "Bash", input: { command: "git push" } }] },
    ]);
    expect(calls).toEqual([{ id: "x", name: "Bash", args: '{"command":"git push"}', status: "unknown" }]);
  });

  it("never claims there were no tool calls when none were recorded", () => {
    const prompt = buildAbortContinuePrompt({
      ticket: { requester: { label: "Ada" } as never },
      calls: [],
      transcriptRead: true,
    });
    expect(prompt).not.toContain("made no tool calls");
    expect(prompt).toContain("Use your own record of what you already did");
  });

  it("says so when the transcript could not be read", () => {
    const prompt = buildAbortContinuePrompt({
      ticket: { requester: { label: "Ada" } as never },
      calls: [],
      transcriptRead: false,
    });
    expect(prompt).toContain("could not be read back");
  });
});
