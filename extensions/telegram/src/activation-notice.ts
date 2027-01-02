// Fork: a public notice when a Telegram group's activation changes, with an offer to answer what
// was skipped while it needed a tag (owner 2026-12-22: "the same type of stuff on Telegram" as the
// Discord fork's activation notice, sensei-woo/openclaw-discord#16).
//
// - `/activation always|mention` that changes whether the group needs a tag posts a notice in the
//   group, so everyone knows, not only the switcher.
// - A switch to always also offers, when there are any, to answer the untagged messages since the
//   bot's last message (at most `maxMessages`, none older than `maxAgeHours`). Telegram bots
//   cannot read chat history, so the backlog is the chat window OpenClaw itself kept for this
//   group (the command turn's InboundHistory), snapshotted when the notice is posted and kept in
//   memory: an offer from before a gateway restart answers "expired".
// - Only owners (commands.ownerAllowFrom) can answer the offer; other taps do nothing. Yes runs ONE
//   turn in the group's own session, as the owner who pressed, over that backlog.
//
// Off unless `channels.telegram.activationNotice.enabled` is true. Before a rollback to stock or an
// older fork build, unset the key: their schema rejects it. Delete when upstream announces
// activation changes itself.
import type { Api } from "grammy";
import type { OpenClawConfig } from "openclaw/plugin-sdk/config-contracts";
import { logVerbose } from "openclaw/plugin-sdk/runtime-env";
import { getSessionEntryAsync, resolveStorePath } from "openclaw/plugin-sdk/session-store-runtime";

export const TELEGRAM_ACTIVATION_CATCHUP_PREFIX = "actcatchup:";
const DEFAULT_MAX_MESSAGES = 50;
const DEFAULT_MAX_AGE_HOURS = 24;
const MAX_LINE_CHARS = 1_500;
const MAX_BODY_CHARS = 24_000;
const MAX_OFFERS = 200;

type NoticeConfig = { enabled?: boolean; maxMessages?: number; maxAgeHours?: number };

export function resolveTelegramActivationNoticeConfig(cfg: OpenClawConfig, accountId?: string) {
  const telegram = cfg.channels?.telegram as
    | ({ activationNotice?: NoticeConfig; accounts?: Record<string, { activationNotice?: NoticeConfig }> })
    | undefined;
  // Same precedence as the other account keys: the account's block replaces the channel-wide one.
  const raw =
    (accountId ? telegram?.accounts?.[accountId]?.activationNotice : undefined) ??
    telegram?.activationNotice ??
    {};
  return {
    enabled: raw.enabled === true,
    maxMessages: Math.min(Math.max(raw.maxMessages ?? DEFAULT_MAX_MESSAGES, 1), 100),
    maxAgeMs: Math.min(Math.max(raw.maxAgeHours ?? DEFAULT_MAX_AGE_HOURS, 1), 168) * 3_600_000,
  };
}

type HistoryLike = { sender?: string; body?: string; timestamp?: number; messageId?: string };

export type TelegramCatchupOffer = {
  chatId: number | string;
  messageThreadId?: number;
  createdAt: number;
  backlog: Array<{ sender: string; body: string; timestamp?: number; messageId?: string }>;
};

const offers = new Map<string, TelegramCatchupOffer>();

/** Test seam. */
export function resetTelegramActivationOffersForTests() {
  offers.clear();
}

/** The untagged messages worth offering, oldest first: no commands, nothing too old. */
export function selectTelegramActivationBacklog(
  history: readonly HistoryLike[] | undefined,
  settings: { maxMessages: number; maxAgeMs: number },
  now = Date.now(),
): TelegramCatchupOffer["backlog"] {
  const rows = (history ?? []).filter((entry) => {
    const body = entry.body?.trim() ?? "";
    if (!body || body.startsWith("/")) {
      return false;
    }
    return typeof entry.timestamp !== "number" || now - entry.timestamp <= settings.maxAgeMs;
  });
  return rows.slice(-settings.maxMessages).map((entry) => ({
    sender: entry.sender?.trim() || "someone",
    body: entry.body!.trim(),
    ...(typeof entry.timestamp === "number" ? { timestamp: entry.timestamp } : {}),
    ...(entry.messageId ? { messageId: entry.messageId } : {}),
  }));
}

function noticeText(params: {
  mode: "always" | "mention";
  switcher: string;
  backlog: number;
}): string {
  if (params.mode === "mention") {
    return `🔕 I now answer here only when tagged. Tag me to get an answer. (switched by ${params.switcher})`;
  }
  const lines = [`🔔 I now answer every message here, no tag needed. (switched by ${params.switcher})`];
  if (params.backlog > 0) {
    const n = params.backlog;
    // No clock time: Telegram has no per-reader time format, and a UTC time reads wrong to most
    // members (owner: never UTC). Discord's <t:…> renders in each reader's zone.
    lines.push(
      `Answer the ${n} message${n === 1 ? "" : "s"} I skipped because I wasn't tagged?`,
    );
  }
  return lines.join("\n");
}

type ActivationMode = "always" | "mention";

/**
 * Remembers whether the group needed a tag before an `/activation` command ran. `finish` posts
 * the notice when the command changed it. Never throws.
 */
export async function beginTelegramActivationWatch(params: {
  cfg: OpenClawConfig;
  accountId?: string;
  isGroup: boolean;
  commandBody: string | undefined;
  agentId: string;
  sessionKey: string;
  /** The tag rule the turn was admitted under (ctxPayload.GroupRequireMention). */
  requireMentionBefore: boolean | undefined;
}): Promise<{ finish: (post: (text: string, offer: boolean) => Promise<string | undefined>, history: readonly HistoryLike[] | undefined, switcher: string, chat: { chatId: number | string; messageThreadId?: number }) => Promise<void> } | null> {
  if (
    !params.isGroup ||
    !/^\/activation(?:@\w+)?\s+(?:always|mention)\b/i.test(params.commandBody?.trim() ?? "") ||
    !resolveTelegramActivationNoticeConfig(params.cfg, params.accountId).enabled
  ) {
    return null;
  }
  const before: ActivationMode = params.requireMentionBefore === false ? "always" : "mention";
  const storePath = resolveStorePath(params.cfg.session?.store, { agentId: params.agentId });
  return {
    finish: async (post, history, switcher, chat) => {
      try {
        const entry = await getSessionEntryAsync({
          storePath,
          sessionKey: params.sessionKey,
          readConsistency: "latest",
        } as never);
        const saved = (entry as { groupActivation?: string } | undefined)?.groupActivation;
        const after: ActivationMode | undefined =
          saved === "always" ? "always" : saved === "mention" ? "mention" : undefined;
        if (!after || after === before) {
          return;
        }
        const settings = resolveTelegramActivationNoticeConfig(params.cfg, params.accountId);
        const backlog =
          after === "always" ? selectTelegramActivationBacklog(history, settings) : [];
        const messageId = await post(
          noticeText({ mode: after, switcher, backlog: backlog.length }),
          backlog.length > 0,
        );
        if (messageId && backlog.length > 0) {
          offers.set(`${chat.chatId}:${messageId}`, {
            ...chat,
            createdAt: Date.now(),
            backlog,
          });
          while (offers.size > MAX_OFFERS) {
            offers.delete(offers.keys().next().value!);
          }
        }
        logVerbose(
          `telegram activation notice posted chat=${chat.chatId} mode=${after} backlog=${backlog.length}`,
        );
      } catch (error) {
        logVerbose(`telegram activation notice failed: ${String(error)}`);
      }
    },
  };
}

export function buildTelegramCatchupKeyboard() {
  return {
    inline_keyboard: [
      [
        // "::" marks agent-owned controls, which pass the inline-button scope gate like Continue.
        { text: "Yes, answer them", callback_data: `::${TELEGRAM_ACTIVATION_CATCHUP_PREFIX}go=1` },
        { text: "No", callback_data: `::${TELEGRAM_ACTIVATION_CATCHUP_PREFIX}go=0` },
      ],
    ],
  };
}

export function isTelegramCatchupData(data: string | undefined): boolean {
  return (data?.trim().replace(/^::/, "") ?? "").startsWith(TELEGRAM_ACTIVATION_CATCHUP_PREFIX);
}

function ownerMatches(cfg: OpenClawConfig, senderId: string): boolean {
  const list = (cfg.commands as { ownerAllowFrom?: Array<string | number> } | undefined)
    ?.ownerAllowFrom;
  return (list ?? []).some((raw) => {
    const entry = String(raw).trim();
    return entry === senderId || entry.toLowerCase() === `telegram:${senderId}`;
  });
}

export function buildTelegramCatchupPrompt(params: {
  switcher: string;
  backlog: TelegramCatchupOffer["backlog"];
}): string {
  const n = params.backlog.length;
  const lines = params.backlog.map((entry) => {
    const when = entry.timestamp ? `[${new Date(entry.timestamp).toISOString()}] ` : "";
    const body =
      entry.body.length > MAX_LINE_CHARS ? `${entry.body.slice(0, MAX_LINE_CHARS)}… [truncated]` : entry.body;
    return `${when}${entry.sender}${entry.messageId ? ` (message ${entry.messageId})` : ""}:\n${body}`;
  });
  let text = lines.join("\n\n");
  if (text.length > MAX_BODY_CHARS) {
    text = `[older messages left out]\n…${text.slice(-MAX_BODY_CHARS)}`;
  }
  return [
    `[Activation catch-up] ${params.switcher} switched this group so you answer every message without a tag, and asked you to catch up on the ${n} message${n === 1 ? "" : "s"} people sent while you only answered when tagged. You skipped them then.`,
    "Answer them in ONE message: only what still needs an answer from you (questions, requests, things addressed to you). Say who or which message each part answers. Skip greetings, chatter, and anything someone already answered. Do not answer each message separately. If nothing needs an answer, reply exactly NO_REPLY.",
    "",
    "Messages, oldest first:",
    text,
  ].join("\n");
}

/**
 * A tap on the offer. "ignored": not an owner, or not ours; "done": handled here; otherwise the
 * catch-up prompt the caller dispatches as the presser's turn in the group.
 */
export async function handleTelegramCatchupPress(params: {
  api: Pick<Api, "editMessageText">;
  cfg: OpenClawConfig;
  accountId?: string;
  data: string;
  senderId: string;
  senderLabel: string;
  chatId: number | string;
  messageId: number;
  messageText: string | undefined;
}): Promise<"ignored" | "done" | { prompt: string }> {
  if (!isTelegramCatchupData(params.data)) {
    return "ignored";
  }
  if (!ownerMatches(params.cfg, params.senderId)) {
    logVerbose(`telegram activation catch-up tap ignored from ${params.senderId}`);
    return "done";
  }
  const first = (params.messageText ?? "").split("\n")[0] ?? "";
  const close = async (suffix?: string) => {
    await params.api
      .editMessageText(params.chatId, params.messageId, suffix ? `${first}\n${suffix}` : first, {
        reply_markup: { inline_keyboard: [] },
      })
      .catch((error: unknown) => logVerbose(`telegram catch-up edit failed: ${String(error)}`));
  };
  const key = `${params.chatId}:${params.messageId}`;
  const offer = offers.get(key);
  if (params.data.endsWith("go=0")) {
    offers.delete(key);
    await close();
    return "done";
  }
  const settings = resolveTelegramActivationNoticeConfig(params.cfg, params.accountId);
  if (!offer || !settings.enabled || Date.now() - offer.createdAt > settings.maxAgeMs) {
    offers.delete(key);
    await close("(This catch-up offer has expired.)");
    return "done";
  }
  // One answer per offer: the first owner tap takes it.
  offers.delete(key);
  const n = offer.backlog.length;
  await close(`⏳ Catching up on ${n} message${n === 1 ? "" : "s"} (${params.senderLabel}).`);
  return { prompt: buildTelegramCatchupPrompt({ switcher: params.senderLabel, backlog: offer.backlog }) };
}
