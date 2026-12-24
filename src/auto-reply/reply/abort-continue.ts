// Fork (sensei-woo/openclaw): a Continue button on "⚙️ Agent was aborted." (owner 2026-12-21,
// via the PM hub: "like the play/continue button T3 Code has on a message"). Pressing it resumes
// the stopped run in the same session, with its transcript, instead of starting over.
//
// - Who: anyone in commands.ownerAllowFrom on any stopped run, or the person whose message
//   started that run, for their own run. Everyone else is refused (privately where the channel
//   can: the Discord fork and the Telegram callback router call checkAbortContinuePress first).
// - As whom: the resumed turn runs as the ORIGINAL requester, never the presser: the press
//   message's sender fields are replaced by the requester's, so owner checks, command access and
//   role facts are exactly what a "continue" typed by the requester would get. A press can never
//   give a non-owner's run owner powers.
// - Once: a ticket is claimed atomically (persisted), so a second press, a double tap or a press
//   replayed after a restart starts nothing.
// - Only while the stopped run is still the session's latest: the session must have the same id,
//   no run started after the Stop, and still be marked aborted. A newer run means the agent moved on, and
//   the press is refused with a short note (the button cannot be pulled back from every channel).
// - Survives a restart: tickets live in core plugin state (7 days); the requester snapshot is in
//   the ticket.
// - Outside actions are never repeated: the resumed turn is told every tool call the stopped run
//   made, which completed and which had no result, not to redo completed ones, and to check state
//   before any step with an outside effect.
//
// Native pieces reused: core already marks the session `abortedLastRun` and prefixes the next turn
// with "The previous agent run was interrupted…" (body.ts); this adds the button, the who/once/
// latest checks and the precise list of completed calls. Delete when upstream ships a resume
// control for stopped runs.
import { randomBytes } from "node:crypto";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { resolveSessionAgentId } from "../../agents/agent-scope.js";
import { resolveRequesterPrincipalKey } from "../../agents/requester-origin.js";
import { resolveSessionStorePathCore } from "../../config/sessions.js";
import { resolveSessionAbortTarget } from "../../config/sessions/session-accessor.js";
import { normalizeStoreSessionKey } from "../../config/sessions/store-entry.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import { logVerbose } from "../../globals.js";
import { stampAgentControlValue } from "../../interactive/agent-control.js";
import type { MessagePresentation } from "../../interactive/payload.js";
import { createCorePluginStateKeyedStore } from "../../plugin-state/plugin-state-store.js";
import { resolveCommandAuthorizationAsync } from "../command-auth.js";
import type { MsgContext } from "../templating.js";
import { checkStopButtonPress, ownerListMatches } from "./stop-button-check.js";

export const ABORT_CONTINUE_VALUE_PREFIX = "abortcont:";
const TICKET_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_TICKETS = 2_000;
const MAX_REQUESTERS = 1_000;
/** Channels that render the button and route its press back here. */
const BUTTON_PROVIDERS = new Set(["discord", "telegram"]);
const CONTINUE_LABEL = "▶️ Continue";

export const ABORT_CONTINUE_TEXT = {
  refused: "Only the person who asked, or the owner, can continue this.",
  expired: "This Continue button has expired. Send a new message instead.",
  movedOn:
    "The agent has moved on since this stop, so there is nothing to continue. Send a new message instead.",
  otherChat: "This Continue button belongs to another conversation.",
} as const;

export type AbortContinueRequester = {
  provider: string;
  accountId?: string;
  senderId: string;
  senderName?: string;
  senderUsername?: string;
  senderTag?: string;
  senderE164?: string;
  memberRoleIds?: string[];
  commandAuthorized: boolean;
  label: string;
  at: number;
};

export type AbortContinueTicket = {
  v: 1;
  id: string;
  sessionKey: string;
  agentId: string;
  storePath: string;
  sessionId: string;
  /** The session's last-run start when the Stop landed; only narrows the transcript read. */
  runStartedAt?: number;
  requester: AbortContinueRequester;
  stoppedBy?: { senderId?: string; label?: string };
  createdAt: number;
};

type ClaimRecord = { at: number; by: string };

type TicketStore = {
  register(key: string, value: AbortContinueTicket, opts?: { ttlMs?: number }): Promise<void>;
  lookup(key: string): Promise<AbortContinueTicket | undefined>;
};
type ClaimStore = {
  registerIfAbsent(key: string, value: ClaimRecord, opts?: { ttlMs?: number }): Promise<boolean>;
  lookup(key: string): Promise<ClaimRecord | undefined>;
};
type SessionRead = (ticket: AbortContinueTicket) => Promise<{
  sessionId?: string;
  startedAt?: number;
  abortedLastRun?: boolean;
} | null>;
type TranscriptRead = (ticket: AbortContinueTicket) => Promise<unknown[]>;

let stores: { tickets: TicketStore; claims: ClaimStore } | undefined;
let sessionReadOverride: SessionRead | undefined;
let transcriptReadOverride: TranscriptRead | undefined;

function openStores() {
  stores ??= {
    tickets: createCorePluginStateKeyedStore<AbortContinueTicket>({
      ownerId: "core:abort-continue",
      namespace: "tickets",
      maxEntries: MAX_TICKETS,
      overflowPolicy: "evict-oldest",
      defaultTtlMs: TICKET_TTL_MS,
    }),
    claims: createCorePluginStateKeyedStore<ClaimRecord>({
      ownerId: "core:abort-continue",
      namespace: "claims",
      maxEntries: MAX_TICKETS,
      overflowPolicy: "evict-oldest",
      defaultTtlMs: TICKET_TTL_MS,
    }),
  };
  return stores;
}

/** Test seam: in-memory stores and session/transcript readers. */
export function setAbortContinueTestSeams(seams?: {
  stores?: { tickets: TicketStore; claims: ClaimStore };
  readSession?: SessionRead;
  readTranscript?: TranscriptRead;
}): void {
  stores = seams?.stores;
  sessionReadOverride = seams?.readSession;
  transcriptReadOverride = seams?.readTranscript;
  requesters.clear();
  starters.clear();
  pressTimes.clear();
}

// ---------------------------------------------------------------------------------------------
// Who started the run: the latest person-sent, non-command turn per session, kept in memory.
// A stop happens while its run is live in this process, so memory is enough at stop time; the
// ticket then carries the snapshot across restarts.

const requesters = new Map<string, AbortContinueRequester>();
// The same snapshots per person, so a ticket can name who started the stopped run even when
// someone else wrote into it afterwards.
const starters = new Map<string, AbortContinueRequester>();

function remember(
  map: Map<string, AbortContinueRequester>,
  key: string,
  requester: AbortContinueRequester,
) {
  map.delete(key);
  map.set(key, requester);
  if (map.size > MAX_REQUESTERS) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) {
      map.delete(oldest);
    }
  }
}

function starterKey(sessionKey: string, principal: string): string {
  return `${sessionKey}\n${principal}`;
}

/**
 * Who the Continue button on this Stop belongs to. `startedBy` is the stopped run's own requester;
 * the latest writer stands in only when core could not name one for this channel (none bound, or
 * an operator profile, which no channel sender id can be matched to here).
 */
function requesterOfStoppedRun(sessionKey: string, provider: string, startedBy?: string) {
  return startedBy?.startsWith(`${JSON.stringify([provider]).slice(0, -1)},`)
    ? starters.get(starterKey(sessionKey, startedBy))
    : requesters.get(sessionKey);
}

function providerOf(ctx: MsgContext): string | undefined {
  return normalizeOptionalString(ctx.Provider ?? ctx.Surface ?? ctx.OriginatingChannel)?.toLowerCase();
}

function senderLabel(ctx: Pick<MsgContext, "SenderName" | "SenderUsername" | "SenderId">): string {
  const name = normalizeOptionalString(ctx.SenderName);
  const username = normalizeOptionalString(ctx.SenderUsername);
  const id = normalizeOptionalString(ctx.SenderId) ?? "unknown";
  if (name && username && name !== username) {
    return `${name} (@${username}, id ${id})`;
  }
  return `${name ?? (username ? `@${username}` : "someone")} (id ${id})`;
}

/** Called for every person-sent turn that reaches dispatch, after the fast control paths. */
export function rememberAbortContinueRequester(sessionKey: string | undefined, ctx: MsgContext) {
  const provider = providerOf(ctx);
  const senderId = normalizeOptionalString(ctx.SenderId);
  if (!sessionKey || !provider || !senderId || ctx.InternalTurnSource || ctx.SenderIsBot) {
    return;
  }
  // Commands do not start the run a Stop interrupts; they must not replace its requester.
  if ((ctx.commandText ?? "").trimStart().startsWith("/")) {
    return;
  }
  const key = normalizeStoreSessionKey(sessionKey);
  const requester: AbortContinueRequester = {
    provider,
    ...(normalizeOptionalString(ctx.AccountId) ? { accountId: ctx.AccountId } : {}),
    senderId,
    ...(ctx.SenderName ? { senderName: ctx.SenderName } : {}),
    ...(ctx.SenderUsername ? { senderUsername: ctx.SenderUsername } : {}),
    ...(ctx.SenderTag ? { senderTag: ctx.SenderTag } : {}),
    ...(ctx.SenderE164 ? { senderE164: ctx.SenderE164 } : {}),
    ...(ctx.MemberRoleIds?.length ? { memberRoleIds: [...ctx.MemberRoleIds] } : {}),
    commandAuthorized: ctx.CommandAuthorized === true,
    label: senderLabel(ctx),
    at: Date.now(),
  };
  remember(requesters, key, requester);
  const principal = resolveRequesterPrincipalKey({
    messageProvider: provider,
    accountId: ctx.AccountId,
    senderId,
  });
  if (principal) {
    remember(starters, starterKey(key, principal), requester);
  }
}

// ---------------------------------------------------------------------------------------------
// The button, made when a Stop really aborted a run.

/**
 * A Continue button for the reply to a Stop that aborted a run in `targetSessionKey`, or
 * undefined (channel without buttons, no known requester, storage failure). Never throws.
 */
export async function createAbortContinueReplyParts(params: {
  cfg: OpenClawConfig;
  ctx: MsgContext;
  targetSessionKey: string | undefined;
  /** The stopped run's own requester (requesterPrincipalKey), when the Stop knows it. */
  startedBy?: string;
}): Promise<
  | { presentation: MessagePresentation }
  | { channelData: { telegram: { buttons: Array<Array<{ text: string; callback_data: string }>> } } }
  | undefined
> {
  try {
    const provider = providerOf(params.ctx);
    if (!params.targetSessionKey || !provider || !BUTTON_PROVIDERS.has(provider)) {
      return undefined;
    }
    const sessionKey = normalizeStoreSessionKey(params.targetSessionKey);
    const requester = requesterOfStoppedRun(sessionKey, provider, params.startedBy);
    // The button only goes back to the channel the run came from.
    if (!requester || requester.provider !== provider) {
      return undefined;
    }
    const agentId = resolveSessionAgentId({
      sessionKey,
      config: params.cfg,
      fallbackAgentId: params.ctx.AgentId,
    });
    const storePath = resolveSessionStorePathCore(params.cfg.session?.store, { agentId });
    const ticketBase = { sessionKey, agentId, storePath } as AbortContinueTicket;
    const session = await readSession(ticketBase);
    if (!session?.sessionId) {
      return undefined;
    }
    const id = randomBytes(9).toString("base64url");
    const ticket: AbortContinueTicket = {
      v: 1,
      id,
      sessionKey,
      agentId,
      storePath,
      sessionId: session.sessionId,
      ...(typeof session.startedAt === "number" ? { runStartedAt: session.startedAt } : {}),
      requester,
      stoppedBy: {
        ...(normalizeOptionalString(params.ctx.SenderId)
          ? { senderId: params.ctx.SenderId }
          : {}),
        label: senderLabel(params.ctx),
      },
      createdAt: Date.now(),
    };
    await openStores().tickets.register(id, ticket, { ttlMs: TICKET_TTL_MS });
    logVerbose(`abort-continue: ticket ${id} for ${sessionKey} (requester ${requester.senderId})`);
    const value = stampAgentControlValue(`${ABORT_CONTINUE_VALUE_PREFIX}${id}`);
    if (provider === "telegram") {
      // A native Telegram button: a portable presentation on this command-reply path also
      // echoed its label into the message body ("[▶️ Continue]", seen live 2026-12-22).
      return { channelData: { telegram: { buttons: [[{ text: CONTINUE_LABEL, callback_data: value }]] } } };
    }
    return {
      presentation: {
        blocks: [
          {
            type: "buttons",
            buttons: [{ label: CONTINUE_LABEL, style: "primary", action: { type: "callback", value } }],
          },
        ],
      },
    };
  } catch (error) {
    logVerbose(`abort-continue: no button: ${String(error)}`);
    return undefined;
  }
}

async function readSession(ticket: Pick<AbortContinueTicket, "agentId" | "sessionKey" | "storePath">) {
  if (sessionReadOverride) {
    return await sessionReadOverride(ticket as AbortContinueTicket);
  }
  const target = await resolveSessionAbortTarget({
    agentId: ticket.agentId,
    sessionKey: ticket.sessionKey,
    storePath: ticket.storePath,
  });
  if (!target) {
    return null;
  }
  const entry = target.entry as { startedAt?: number; abortedLastRun?: boolean };
  return {
    sessionId: target.sessionId,
    startedAt: entry.startedAt,
    abortedLastRun: entry.abortedLastRun,
  };
}

// ---------------------------------------------------------------------------------------------
// The press.

const PRESS_PATTERN = new RegExp(
  `^\\s*(?:callback_data:\\s*)?(?:::)?${ABORT_CONTINUE_VALUE_PREFIX}([A-Za-z0-9_-]{6,40})\\s*$`,
);

/** The ticket id when this inbound text is a Continue press. */
export function matchAbortContinuePress(text: string | undefined): string | undefined {
  return text ? PRESS_PATTERN.exec(text)?.[1] : undefined;
}

/** The ticket id inside a raw button value (`::abortcont:<id>` or `abortcont:<id>`). */
export function parseAbortContinueValue(value: string | undefined): string | undefined {
  return matchAbortContinuePress(value);
}

const pressTimes = new Map<string, number[]>();
const PRESS_MIN_GAP_MS = 3_000;
const PRESS_WINDOW_MS = 10 * 60 * 1000;
const PRESS_WINDOW_MAX = 6;

function overPressLimit(key: string, now = Date.now()): boolean {
  const times = (pressTimes.get(key) ?? []).filter((t) => now - t < PRESS_WINDOW_MS);
  const limited =
    (times.length > 0 && now - times[times.length - 1]! < PRESS_MIN_GAP_MS) ||
    times.length >= PRESS_WINDOW_MAX;
  if (!limited) {
    times.push(now);
  }
  pressTimes.set(key, times);
  return limited;
}

export type AbortContinueCheck =
  | { allowed: true; ticket: AbortContinueTicket }
  | { allowed: false; reason: "unknown" | "refused" | "claimed"; message?: string };

/**
 * The pre-check channels run before consuming the button, so a refusal stays private and does
 * not use the button up. Core repeats the real check when the press arrives as a turn.
 */
export async function checkAbortContinuePress(params: {
  cfg: OpenClawConfig;
  value: string | undefined;
  provider: string;
  senderId: string;
}): Promise<AbortContinueCheck | undefined> {
  const id = parseAbortContinueValue(params.value);
  if (!id) {
    return undefined;
  }
  const { tickets, claims } = openStores();
  const ticket = await tickets.lookup(id);
  if (!ticket) {
    return { allowed: false, reason: "unknown", message: ABORT_CONTINUE_TEXT.expired };
  }
  const provider = params.provider.toLowerCase();
  const isRequester =
    ticket.requester.provider === provider && ticket.requester.senderId === params.senderId;
  if (!isRequester && !ownerListMatches(params.cfg, provider, params.senderId)) {
    return { allowed: false, reason: "refused", message: ABORT_CONTINUE_TEXT.refused };
  }
  if (await claims.lookup(id)) {
    return { allowed: false, reason: "claimed" };
  }
  return { allowed: true, ticket };
}

export type AbortContinueOutcome =
  | { kind: "silent"; reason: string }
  | { kind: "reply"; reason: string; text: string }
  | { kind: "continue"; ticket: AbortContinueTicket };

/**
 * Handles a Continue press that reached dispatch as the presser's turn. On "continue" the
 * context has been rewritten in place into the requester's resume turn and dispatch goes on.
 */
export async function handleAbortContinuePress(params: {
  cfg: OpenClawConfig;
  ctx: MsgContext;
  ticketId: string;
  sessionKey: string | undefined;
}): Promise<AbortContinueOutcome> {
  const { cfg, ctx, ticketId } = params;
  const provider = providerOf(ctx) ?? "";
  const presserId = normalizeOptionalString(ctx.SenderId) ?? "";
  if (overPressLimit(`${provider}:${presserId}`)) {
    logVerbose(`abort-continue: press rate-limited for ${provider}:${presserId}`);
    return { kind: "silent", reason: "rate-limited" };
  }
  const { tickets, claims } = openStores();
  const ticket = await tickets.lookup(ticketId);
  if (!ticket) {
    return { kind: "reply", reason: "expired", text: ABORT_CONTINUE_TEXT.expired };
  }
  const isRequester =
    ticket.requester.provider === provider && ticket.requester.senderId === presserId;
  if (!isRequester) {
    const auth = await resolveCommandAuthorizationAsync({
      ctx,
      cfg,
      commandAuthorized: ctx.CommandAuthorized === true,
    });
    if (!auth.senderIsOwner) {
      logVerbose(`abort-continue: refused ${provider}:${presserId} on ${ticketId}`);
      return { kind: "reply", reason: "refused", text: ABORT_CONTINUE_TEXT.refused };
    }
  }
  if (await claims.lookup(ticketId)) {
    return { kind: "silent", reason: "claimed" };
  }
  if (!params.sessionKey || normalizeStoreSessionKey(params.sessionKey) !== ticket.sessionKey) {
    return { kind: "reply", reason: "other-chat", text: ABORT_CONTINUE_TEXT.otherChat };
  }
  const session = await readSession(ticket);
  // A run that started after the Stop means the agent moved on. The stopped run's own start is no
  // identity: its end event rewrites the entry's startedAt (seen live 2026-12-22).
  if (
    !session ||
    session.sessionId !== ticket.sessionId ||
    (typeof session.startedAt === "number" && session.startedAt > ticket.createdAt) ||
    session.abortedLastRun !== true
  ) {
    return { kind: "reply", reason: "moved-on", text: ABORT_CONTINUE_TEXT.movedOn };
  }
  const claimed = await claims.registerIfAbsent(
    ticketId,
    { at: Date.now(), by: `${provider}:${presserId}` },
    { ttlMs: TICKET_TTL_MS },
  );
  if (!claimed) {
    return { kind: "silent", reason: "claimed" };
  }
  let messages: unknown[] = [];
  try {
    messages = await readTranscript(ticket);
  } catch (error) {
    logVerbose(`abort-continue: transcript read failed for ${ticket.sessionKey}: ${String(error)}`);
  }
  const prompt = buildAbortContinuePrompt({
    ticket,
    presserLabel: isRequester ? undefined : senderLabel(ctx),
    calls: collectStoppedRunToolCalls(messages, ticket.runStartedAt),
    transcriptRead: messages.length > 0,
  });
  rewriteContextAsRequester(ctx, ticket.requester, prompt);
  logVerbose(
    `abort-continue: resuming ${ticket.sessionKey} for ${ticket.requester.senderId} (pressed by ${presserId})`,
  );
  return { kind: "continue", ticket };
}

async function readTranscript(ticket: AbortContinueTicket): Promise<unknown[]> {
  if (transcriptReadOverride) {
    return await transcriptReadOverride(ticket);
  }
  const { readSessionMessagesAsync } = await import("../../gateway/session-transcript-readers.js");
  return await readSessionMessagesAsync(
    {
      agentId: ticket.agentId,
      sessionId: ticket.sessionId,
      sessionKey: ticket.sessionKey,
      storePath: ticket.storePath,
    },
    { mode: "recent", maxMessages: 400, maxBytes: 4_000_000 },
  );
}

/** The press becomes the requester's own "continue" turn: their identity, their access. */
function rewriteContextAsRequester(
  ctx: MsgContext,
  requester: AbortContinueRequester,
  prompt: string,
) {
  const writable = ctx as Record<string, unknown>;
  for (const key of [
    "SenderName",
    "SenderUsername",
    "SenderTag",
    "SenderE164",
    "MemberRoleIds",
  ] as const) {
    delete writable[key];
  }
  Object.assign(writable, {
    SenderId: requester.senderId,
    ...(requester.senderName ? { SenderName: requester.senderName } : {}),
    ...(requester.senderUsername ? { SenderUsername: requester.senderUsername } : {}),
    ...(requester.senderTag ? { SenderTag: requester.senderTag } : {}),
    ...(requester.senderE164 ? { SenderE164: requester.senderE164 } : {}),
    ...(requester.memberRoleIds ? { MemberRoleIds: [...requester.memberRoleIds] } : {}),
    SenderIsBot: false,
    // Never more than the requester had: the press does not carry the presser's command access.
    CommandAuthorized: requester.commandAuthorized,
    Body: prompt,
    BodyForAgent: prompt,
    RawBody: prompt,
    CommandBody: prompt,
    BodyForCommands: "[Continue after stop]",
    commandText: "[Continue after stop]",
    agentText: prompt,
    rawText: prompt,
  });
}

// ---------------------------------------------------------------------------------------------
// What the stopped run already did, from the transcript.

export type StoppedRunToolCall = {
  id?: string;
  name: string;
  args: string;
  status: "completed" | "error" | "unknown";
};

type Block = Record<string, unknown>;
function asRecord(value: unknown): Block | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Block) : undefined;
}

function summarizeArgs(value: unknown): string {
  let text: string;
  try {
    text = typeof value === "string" ? value : JSON.stringify(value ?? {});
  } catch {
    text = String(value);
  }
  text = text.replace(/\s+/g, " ").trim();
  return text.length > 240 ? `${text.slice(0, 240)}…` : text;
}

function resultText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((block) => {
        const record = asRecord(block);
        return typeof record?.text === "string" ? record.text : "";
      })
      .join(" ");
  }
  return "";
}

const UNKNOWN_RESULT = /\b(aborted|interrupted|cancell?ed|no result|unknown outcome)\b/i;

/**
 * Tool calls of the stopped run: messages since its start (or since the last person message when
 * the start or timestamps are missing), paired with their results.
 */
export function collectStoppedRunToolCalls(
  messages: readonly unknown[],
  runStartedAt?: number,
): StoppedRunToolCall[] {
  const records = messages.map(asRecord).filter((m): m is Block => Boolean(m));
  let start = 0;
  const stamped = typeof runStartedAt === "number" && records.some((m) => typeof m.timestamp === "number");
  if (stamped) {
    const index = records.findIndex(
      (m) => typeof m.timestamp === "number" && (m.timestamp as number) >= runStartedAt! - 2_000,
    );
    start = index === -1 ? records.length : index;
  } else {
    for (let i = records.length - 1; i >= 0; i -= 1) {
      if (records[i]!.role === "user" && !hasToolResultBlocks(records[i]!)) {
        start = i;
        break;
      }
    }
  }
  const calls: StoppedRunToolCall[] = [];
  const byId = new Map<string, StoppedRunToolCall>();
  for (const message of records.slice(start)) {
    const content = Array.isArray(message.content) ? message.content : [];
    if (message.role === "assistant") {
      for (const raw of content) {
        const block = asRecord(raw);
        const type = block?.type;
        if (type !== "toolCall" && type !== "tool_use" && type !== "toolUse") {
          continue;
        }
        const call: StoppedRunToolCall = {
          ...(typeof block!.id === "string" ? { id: block!.id } : {}),
          name: typeof block!.name === "string" ? block!.name : "tool",
          args: summarizeArgs(block!.arguments ?? block!.input),
          status: "unknown",
        };
        calls.push(call);
        if (call.id) {
          byId.set(call.id, call);
        }
      }
    } else if (message.role === "toolResult") {
      const id = typeof message.toolCallId === "string" ? message.toolCallId : undefined;
      const call = id ? byId.get(id) : undefined;
      if (call) {
        const text = resultText(message.content);
        call.status = message.isError === true
          ? UNKNOWN_RESULT.test(text)
            ? "unknown"
            : "error"
          : "completed";
      }
    } else if (message.role === "user") {
      for (const raw of content) {
        const block = asRecord(raw);
        if (block?.type !== "tool_result" || typeof block.tool_use_id !== "string") {
          continue;
        }
        const call = byId.get(block.tool_use_id);
        if (call) {
          const text = resultText(block.content);
          call.status = block.is_error === true
            ? UNKNOWN_RESULT.test(text)
              ? "unknown"
              : "error"
            : "completed";
        }
      }
    }
  }
  return calls;
}

function hasToolResultBlocks(message: Block): boolean {
  return (
    Array.isArray(message.content) &&
    message.content.some((block) => asRecord(block)?.type === "tool_result")
  );
}

const MAX_LISTED_CALLS = 60;

export function buildAbortContinuePrompt(params: {
  ticket: Pick<AbortContinueTicket, "requester" | "stoppedBy">;
  presserLabel?: string;
  calls: readonly StoppedRunToolCall[];
  transcriptRead: boolean;
}): string {
  const { ticket, calls } = params;
  const who = params.presserLabel
    ? `${params.presserLabel}, an owner, pressed Continue on it for ${ticket.requester.label}.`
    : `${ticket.requester.label}, who asked for it, pressed Continue.`;
  const lines = [
    "[Continue after stop]",
    `Your previous run in this conversation was stopped${ticket.stoppedBy?.label ? ` by ${ticket.stoppedBy.label}` : ""} before it finished. ${who}`,
    "Pick up the request you were working on, where you left off, using the conversation above. Do not start it over and do not repeat finished steps.",
  ];
  const listed = calls.slice(-MAX_LISTED_CALLS);
  const line = (call: StoppedRunToolCall) => `- ${call.name} ${call.args}`;
  const done = listed.filter((call) => call.status === "completed");
  const failed = listed.filter((call) => call.status === "error");
  const unknown = listed.filter((call) => call.status === "unknown");
  if (!params.transcriptRead) {
    lines.push(
      "",
      "The tool calls of the stopped run could not be read back. Treat every step you may have taken as possibly done: check the current state before anything with an outside effect.",
    );
  } else if (listed.length === 0) {
    // Not "made no tool calls": a Claude CLI session keeps its tool calls in its own session file,
    // not in OpenClaw's transcript (seen live 2026-12-22), and the resumed CLI session has them.
    lines.push(
      "",
      "OpenClaw's transcript shows no tool calls for the stopped run, but some runtimes keep them only in their own session. Use your own record of what you already did, and check the current state before anything with an outside effect.",
    );
  } else {
    if (calls.length > listed.length) {
      lines.push("", `(Only the last ${listed.length} of ${calls.length} tool calls are listed.)`);
    }
    if (done.length > 0) {
      lines.push(
        "",
        "Already done by the stopped run (these went through; do NOT run them again):",
        ...done.map(line),
      );
    }
    if (failed.length > 0) {
      lines.push("", "Returned an error in the stopped run:", ...failed.map(line));
    }
    if (unknown.length > 0) {
      lines.push(
        "",
        "Cut off by the stop with NO known result (the outcome is UNKNOWN; it may have gone through):",
        ...unknown.map(line),
      );
    }
  }
  lines.push(
    "",
    "Rules for resuming:",
    "- Nothing that already went through runs twice: no second message, payment, order, cron change, file push, post or any other outside action.",
    "- Before every step with an outside effect, check the current state first (the chat, the order, the cron list, the file, the account) to see whether it already happened.",
    "- For a call with an unknown outcome, verify whether it took effect before retrying it; if you cannot verify it, say so instead of retrying.",
    "- If the conversation shows the stop was deliberate (someone said to stop, or changed the request), do not resume: say in one line what was left undone and ask.",
  );
  return lines.join("\n");
}

// ---------------------------------------------------------------------------------------------
// For the Discord plugin fork, which builds against the stock SDK: a process-wide handle.

type AbortContinueGlobal = {
  version: 1;
  valuePrefix: string;
  parseValue: typeof parseAbortContinueValue;
  checkPress: typeof checkAbortContinuePress;
  /** The ⏹ Stop button's check for people without /stop access (stop-button-check.ts). */
  checkStop: typeof checkStopButtonPress;
};

export function installAbortContinueGlobal(): void {
  const key = Symbol.for("openclaw.abortContinue");
  const target = globalThis as Record<symbol, unknown>;
  if (target[key]) {
    return;
  }
  const api: AbortContinueGlobal = {
    version: 1,
    valuePrefix: ABORT_CONTINUE_VALUE_PREFIX,
    parseValue: parseAbortContinueValue,
    checkPress: checkAbortContinuePress,
    checkStop: checkStopButtonPress,
  };
  target[key] = api;
}

installAbortContinueGlobal();
