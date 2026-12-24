// Fork: the Stop button on Telegram's live progress message (owner 2026-12-22, matching the
// Discord fork's Stop button, sensei-woo/openclaw-discord feat/stop-button). A tap by anyone who
// may use /stop is the native /stop through the callback router's native-command path, so its
// target and effect are exactly /stop's. Anyone else is asked about here first: the owner or
// whoever started the run in progress may stop that run and nothing more (core
// src/auto-reply/reply/stop-own-run.ts); everybody else gets an answer only they see. The press
// is not claimed and the keyboard is not cleared: a refused tap must not take the button from
// someone who may use it, and the progress message is deleted with its button when the reply
// arrives. Delete when upstream ships its own.
import type { Api } from "grammy";
import type { OpenClawConfig } from "openclaw/plugin-sdk/config-contracts";
import { logVerbose } from "openclaw/plugin-sdk/runtime-env";
import { sendTelegramPressRefusal } from "./abort-continue-press.js";
import { normalizeAllowFrom, type NormalizedAllowFrom } from "./bot-access.js";
import type { TelegramThreadSpec } from "./bot/helpers.js";
import { resolveTelegramCommandIngressAuthorization } from "./ingress.js";
import { buildTelegramNativeCommandCallbackData } from "./native-command-callback-data.js";

export const TELEGRAM_STOP_BUTTON_DATA = buildTelegramNativeCommandCallbackData("/stop");

export function buildTelegramStopButtonMarkup() {
  return {
    inline_keyboard: [[{ text: "⏹ Stop", callback_data: TELEGRAM_STOP_BUTTON_DATA, style: "danger" }]],
  };
}

export function isTelegramStopButtonData(data: string | undefined): boolean {
  return data?.trim() === TELEGRAM_STOP_BUTTON_DATA;
}

type StopCheck = { allowed: true } | { allowed: false; reason: string; message: string };

type CheckStop = (params: {
  cfg: OpenClawConfig;
  provider: string;
  accountId?: string;
  senderId: string;
  sessionKey: string;
}) => StopCheck;

// Published beside the Continue button's check (abort-continue-press.ts); a stock core has neither.
function coreCheckStop(): CheckStop | undefined {
  const api = (globalThis as Record<symbol, unknown>)[Symbol.for("openclaw.abortContinue")] as
    | { checkStop?: CheckStop }
    | undefined;
  return typeof api?.checkStop === "function" ? api.checkStop : undefined;
}

/**
 * "command": run /stop as today; "run-only": stop just the run in progress; "stop": refused, and
 * already answered.
 */
export async function precheckTelegramStopPress(params: {
  api: Pick<Api, "raw">;
  cfg: OpenClawConfig;
  accountId: string;
  senderId: string;
  chatId: number;
  isGroup: boolean;
  isForum: boolean;
  threadSpec: TelegramThreadSpec;
  effectiveGroupAllow: NormalizedAllowFrom;
  resolveSessionKey: () => Promise<string>;
  callbackQueryId: string;
}): Promise<"command" | "run-only" | "stop"> {
  const checkStop = coreCheckStop();
  if (!checkStop || !params.senderId) {
    return "command";
  }
  // The same question a typed /stop is asked in bot-message-context.body.ts.
  const { authorized } = await resolveTelegramCommandIngressAuthorization({
    accountId: params.accountId,
    cfg: params.cfg,
    dmPolicy: "pairing",
    isGroup: params.isGroup,
    chatId: params.chatId,
    resolvedThreadId: params.threadSpec.scope === "forum" ? params.threadSpec.id : undefined,
    senderId: params.senderId,
    // A press in a private chat has already passed that chat's own allowlist.
    effectiveDmAllow: normalizeAllowFrom(params.isGroup ? [] : [params.senderId]),
    effectiveGroupAllow: params.effectiveGroupAllow,
    eventKind: "message",
    allowTextCommands: true,
    hasControlCommand: true,
    modeWhenAccessGroupsOff: "allow",
    includeDmAllowForGroupCommands: false,
  });
  if (authorized) {
    return "command";
  }
  const check = checkStop({
    cfg: params.cfg,
    provider: "telegram",
    accountId: params.accountId,
    senderId: params.senderId,
    sessionKey: await params.resolveSessionKey(),
  });
  if (check.allowed) {
    return "run-only";
  }
  logVerbose(`telegram: stop button refused for ${params.senderId}: ${check.reason}`);
  await sendTelegramPressRefusal({
    api: params.api,
    text: check.message,
    senderId: params.senderId,
    chatId: params.chatId,
    isGroup: params.isGroup,
    messageThreadId: params.isForum ? params.threadSpec.id : undefined,
    callbackQueryId: params.callbackQueryId,
  });
  return "stop";
}
