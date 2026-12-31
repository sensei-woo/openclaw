// Buttons inside Telegram rich messages (Bot API 10.3 RichBlockButtons) and
// single-use presses.
//
// With `channels.telegram.richButtons` (on top of `richMessages`), each portable
// presentation `buttons`/`select` block renders as a button row at its own place
// in the message, under the text it belongs to, instead of joining the keyboard
// below the message. A report can then carry one row per line.
//
// The row travels through the markdown -> rich-block pipeline as a
// `<tg-button-row>` HTML island. Its buttons (already built and sanitized by
// button-types.ts) ride in a signed attribute, so text an agent authors cannot
// mint a button row with arbitrary callback data: an island whose signature does
// not verify renders as its labels only.
//
// Presses: an agent callback from a rich row greys out that row only; one from a
// keyboard greys out the whole keyboard (stock removes it). Either way the press
// is claimed first in persistent plugin state, so a second tap, a fast double tap
// or a tap after a gateway restart never starts a second turn.
import { createHash } from "node:crypto";
import type { OpenClawConfig, TelegramAccountConfig } from "openclaw/plugin-sdk/config-contracts";
import { normalizeAccountId } from "openclaw/plugin-sdk/routing";
import { mergeTelegramAccountConfig } from "./account-config.js";
import { resolveDefaultTelegramAccountId } from "./accounts.js";
import { resolveTelegramRichMessages } from "./rich-messages-config.js";
import { getTelegramRuntime } from "./runtime.js";

/** Whether this account renders presentation buttons inside rich messages. */
export function resolveTelegramRichButtons(params: {
  cfg: OpenClawConfig;
  accountId?: string | null;
  accountConfig?: Pick<TelegramAccountConfig, "richMessages" | "richButtons">;
  htmlTextMode?: boolean;
}): boolean {
  if (params.htmlTextMode) {
    return false;
  }
  const accountConfig =
    params.accountConfig ??
    mergeTelegramAccountConfig(
      params.cfg,
      params.accountId ?? resolveDefaultTelegramAccountId(params.cfg),
    );
  return (
    accountConfig.richButtons === true &&
    resolveTelegramRichMessages({ cfg: params.cfg, accountConfig })
  );
}

// Claims: one per pressed row (rich) or message (keyboard), kept 30 days. The namespace options
// must stay as the running plugin opened them: a hot reload reopens the namespace in the same
// process, and different options are refused there.
const TELEGRAM_BUTTON_PRESS_NAMESPACE = "telegram.button-presses";
const TELEGRAM_BUTTON_PRESS_MAX_ENTRIES = 20_000;
const TELEGRAM_BUTTON_PRESS_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export type TelegramButtonPressRecord = {
  pressedAt: number;
  senderId: string;
  callbackData: string;
  /** The callback query that owns the press: its own retry or replay may run again. */
  callbackQueryId?: string;
};

type PressStore = {
  registerIfAbsent(
    key: string,
    value: TelegramButtonPressRecord,
    opts?: { ttlMs?: number },
  ): Promise<boolean>;
  lookup(key: string): Promise<TelegramButtonPressRecord | undefined>;
};

let pressStoreOverride: PressStore | undefined;

/** Test seam: replace the persistent press store. */
export function setTelegramButtonPressStoreForTests(store?: PressStore): void {
  pressStoreOverride = store;
}

function openPressStore(): PressStore {
  return (
    pressStoreOverride ??
    getTelegramRuntime().state.openKeyedStoreV2<TelegramButtonPressRecord>({
      namespace: TELEGRAM_BUTTON_PRESS_NAMESPACE,
      maxEntries: TELEGRAM_BUTTON_PRESS_MAX_ENTRIES,
      overflowPolicy: "evict-oldest",
    })
  );
}

/** Stable key for what one press consumes: a rich row, or the whole keyboard. */
export function telegramButtonPressKey(params: {
  accountId?: string | null;
  chatId: number | string;
  messageKey: string;
  rowCallbackData?: readonly string[];
}): string {
  const scope = params.rowCallbackData
    ? `row:${createHash("sha256")
        .update([...params.rowCallbackData].sort().join("\u0000"))
        .digest("hex")
        .slice(0, 24)}`
    : "keyboard";
  return `${normalizeAccountId(params.accountId ?? undefined)}:${params.chatId}:${params.messageKey}:${scope}`;
}

export type TelegramButtonPressClaim =
  | { outcome: "claimed" }
  /** The same callback query again (a retry after a failure, or a replay after a restart). */
  | { outcome: "owner-retry" }
  | { outcome: "repeat"; record?: TelegramButtonPressRecord };

/** Claim a press. Only the first callback query for a row or keyboard owns it. */
export async function claimTelegramButtonPress(
  key: string,
  record: TelegramButtonPressRecord,
): Promise<TelegramButtonPressClaim> {
  const store = openPressStore();
  if (await store.registerIfAbsent(key, record, { ttlMs: TELEGRAM_BUTTON_PRESS_TTL_MS })) {
    return { outcome: "claimed" };
  }
  const existing = await store.lookup(key);
  if (
    existing?.callbackQueryId !== undefined &&
    existing.callbackQueryId === record.callbackQueryId
  ) {
    return { outcome: "owner-retry" };
  }
  return { outcome: "repeat", ...(existing ? { record: existing } : {}) };
}

/** Which of these claim keys are taken. */
export async function lookupTelegramButtonPressClaims(keys: readonly string[]): Promise<boolean[]> {
  const store = openPressStore();
  return await Promise.all(keys.map(async (key) => (await store.lookup(key)) !== undefined));
}
