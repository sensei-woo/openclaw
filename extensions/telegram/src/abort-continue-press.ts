// Fork: the Continue button on "⚙️ Agent was aborted." (core src/auto-reply/reply/abort-continue.ts).
// Core decides everything when the press arrives as a turn; this only checks who pressed BEFORE
// the press is claimed and the row greyed out, so a stranger's tap is refused privately and leaves
// the button live for the requester or the owner. Core publishes the check on a process-wide
// symbol, so a stock core without the feature makes this a no-op.
import type { Api } from "grammy";
import type { OpenClawConfig } from "openclaw/plugin-sdk/config-contracts";
import { logVerbose } from "openclaw/plugin-sdk/runtime-env";

type AbortContinueCheck =
  | { allowed: true }
  | { allowed: false; reason: "unknown" | "refused" | "claimed"; message?: string };

type AbortContinueGlobal = {
  version: number;
  parseValue: (value: string | undefined) => string | undefined;
  checkPress: (params: {
    cfg: OpenClawConfig;
    value: string | undefined;
    provider: string;
    senderId: string;
  }) => Promise<AbortContinueCheck | undefined>;
};

function abortContinueApi(): AbortContinueGlobal | undefined {
  const api = (globalThis as Record<symbol, unknown>)[Symbol.for("openclaw.abortContinue")];
  return api && typeof (api as AbortContinueGlobal).checkPress === "function"
    ? (api as AbortContinueGlobal)
    : undefined;
}

/** "pass": not a Continue press, or an allowed one; "stop": refused or used up, already handled. */
export async function precheckTelegramAbortContinuePress(params: {
  api: Pick<Api, "raw">;
  cfg: OpenClawConfig;
  data: string;
  senderId: string;
  chatId: number;
  isGroup: boolean;
  messageThreadId?: number;
  callbackQueryId: string;
}): Promise<"pass" | "stop"> {
  const core = abortContinueApi();
  if (!core?.parseValue(params.data) || !params.senderId) {
    return "pass";
  }
  const check = await core
    .checkPress({ cfg: params.cfg, value: params.data, provider: "telegram", senderId: params.senderId })
    .catch((error: unknown) => {
      logVerbose(`telegram: continue pre-check failed: ${String(error)}`);
      return undefined;
    });
  if (!check || check.allowed) {
    return "pass";
  }
  if (check.reason === "claimed" || !check.message) {
    return "stop";
  }
  await sendTelegramPressRefusal({ ...params, text: check.message });
  return "stop";
}

/**
 * Answers a refused press so that only the presser sees it: an ephemeral message in a group
 * (allowed right after a callback even when the bot is not an admin), a plain reply in a private
 * chat. The Stop button's refusal uses it too.
 */
export async function sendTelegramPressRefusal(params: {
  api: Pick<Api, "raw">;
  text: string;
  senderId: string;
  chatId: number;
  isGroup: boolean;
  messageThreadId?: number;
  callbackQueryId: string;
}): Promise<void> {
  const base = {
    chat_id: params.chatId,
    text: params.text,
    ...(params.messageThreadId !== undefined ? { message_thread_id: params.messageThreadId } : {}),
  };
  const receiver = Number(params.senderId);
  const attempts = params.isGroup
    ? [
        {
          ...base,
          ephemeral_message_parameters: {
            receiver_user_id: receiver,
            callback_query_id: params.callbackQueryId,
          },
        },
        { ...base, ephemeral_message_parameters: { receiver_user_id: receiver } },
      ]
    : [base];
  for (const request of attempts) {
    try {
      // SAFETY: Bot API 10.3 fields (ephemeral_message_parameters) are newer than grammY's types.
      await params.api.raw.sendMessage(request as never);
      return;
    } catch (error) {
      logVerbose(`telegram: press refusal not delivered: ${String(error)}`);
    }
  }
}
