// Fork: the check a channel makes when its Stop button is pressed by someone who may not use
// /stop, before the press becomes a turn. The rule and its reasons are in stop-own-run.ts; this
// half stays free of the cancellation machinery because it loads with every channel.
import { resolveRequesterPrincipalKey } from "../../agents/requester-origin.js";
import { normalizeStoreSessionKey } from "../../config/sessions/store-entry.js";
import type { OpenClawConfig } from "../../config/types.openclaw.js";
import type { ReplyOperation } from "../../sessions/session-controller.contracts.js";
import { findSessionControllerEntries } from "../../sessions/session-controller.state.js";

export const STOP_BUTTON_TEXT = {
  refused: "Only the person who asked, or the owner, can stop this.",
  idle: "Nothing is running anymore.",
} as const;

export type StopButtonCheck =
  | { allowed: true }
  | { allowed: false; reason: "refused" | "idle"; message: string };

/** Whether `commands.ownerAllowFrom` names this person; the Continue button asks the same. */
export function ownerListMatches(cfg: OpenClawConfig, provider: string, senderId: string): boolean {
  const list = (cfg.commands as { ownerAllowFrom?: Array<string | number> } | undefined)
    ?.ownerAllowFrom;
  if (!Array.isArray(list)) {
    return false;
  }
  return list.some((raw) => {
    const entry = String(raw).trim();
    const colon = entry.indexOf(":");
    if (colon <= 0) {
      return entry === senderId;
    }
    return entry.slice(0, colon).toLowerCase() === provider && entry.slice(colon + 1) === senderId;
  });
}

/** The one run in progress for a session; undefined when idle or when agents share the key. */
export function findActiveRunOperation(sessionKey: string): ReplyOperation | undefined {
  const active = findSessionControllerEntries(normalizeStoreSessionKey(sessionKey)).flatMap(
    (entry) => (entry.active && !entry.active.result ? [entry.active] : []),
  );
  return active.length === 1 ? active[0] : undefined;
}

export function checkStopButtonPress(params: {
  cfg: OpenClawConfig;
  provider: string;
  accountId?: string;
  senderId: string;
  sessionKey: string;
}): StopButtonCheck {
  const operation = findActiveRunOperation(params.sessionKey);
  if (!operation) {
    return { allowed: false, reason: "idle", message: STOP_BUTTON_TEXT.idle };
  }
  const presser = resolveRequesterPrincipalKey({
    messageProvider: params.provider,
    accountId: params.accountId,
    senderId: params.senderId,
  });
  return (presser && presser === operation.requesterPrincipalKey) ||
    ownerListMatches(params.cfg, params.provider.toLowerCase(), params.senderId)
    ? { allowed: true }
    : { allowed: false, reason: "refused", message: STOP_BUTTON_TEXT.refused };
}
