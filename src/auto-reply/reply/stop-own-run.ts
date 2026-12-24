// Fork (sensei-woo/openclaw): who may press the ⏹ Stop button on a live progress message, and
// what a press by someone without /stop access stops.
//
// - Anyone who may use /stop today keeps exactly that: their press is a normal /stop and never
//   comes through here.
// - Everyone else may stop only the run in progress, and only as its owner or its starter: an
//   owner (commands.ownerAllowFrom) on any run, or the person whose message started it. The same
//   rule the Continue button uses (abort-continue.ts).
// - Who started a run is the requester core already binds to the running operation
//   (requesterPrincipalKey). It does not change when someone else writes into the run, so a
//   shared room's other members, outsiders included, never become the starter.
// - The press stops that one run and the sub-agents it started. Other people's queued messages,
//   and sub-agents of earlier turns, are left alone (/stop would cancel both).
//
// The channel asks checkStopButtonPress first, so a refusal is private and the button stays; the
// press then arrives with StopRunOnly set, which only the button code sets, and everything is
// checked again here against the captured operation. Typed /stop never takes this path.
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { getActiveNativeAttempt } from "../../agents/embedded-agent-runner/run-state.js";
import { resolveRequesterPrincipalKey } from "../../agents/requester-origin.js";
import { abortControlledSubagents } from "../../agents/subagents/cancel-descendants.js";
import { resolveSessionStorePathCore } from "../../config/sessions.js";
import {
  markSessionAbortTarget,
  resolveSessionAbortTarget,
} from "../../config/sessions/session-accessor.js";
import { normalizeStoreSessionKey } from "../../config/sessions/store-entry.js";
import { logVerbose } from "../../globals.js";
import type { ReplyOperation } from "../../sessions/session-controller.contracts.js";
import {
  getAttachedBackend,
  getSessionControllerEntryForOperation,
} from "../../sessions/session-controller.state.js";
import {
  captureSessionControllerStop,
  stopSession,
} from "../../sessions/session-controller.stop.js";
import { notifySessionRunStopped } from "../../sessions/session-run-stopped.js";
import { resolveCommandAuthorizationAsync } from "../command-auth.js";
import { resolveAbortReplyOutcome, type PreparedFastAbortRequest } from "./abort.js";
import type { FastAbortRequestParams, FastAbortResult } from "./abort.types.js";
import { findActiveRunOperation } from "./stop-button-check.js";

/** Stops the run in progress for a StopRunOnly press; always ends the press here. */
export async function executeStopRunOnly(
  params: FastAbortRequestParams,
  request: PreparedFastAbortRequest,
): Promise<FastAbortResult> {
  const { ctx, cfg } = params;
  const { targetKey } = request;
  const nothing: FastAbortResult = { handled: true, aborted: false };
  if (!targetKey) {
    return nothing;
  }
  const agentId = request.resolveTargetAgentId();
  // Capture this exact run before anything below can yield: a run that starts while the press is
  // being checked is not the one the presser saw.
  const operation = findActiveRunOperation(targetKey);
  if (!operation) {
    return nothing;
  }
  const capture = captureSessionControllerStop({
    inputs: getSessionControllerEntryForOperation(operation).mailbox?.entries.filter(
      (input) => input.claim?.operation === operation,
    ),
    operations: [operation],
    ownInput: params.ownInput,
  });
  const starter = operation.requesterPrincipalKey;
  const turnRunId = resolveTurnRunId(operation);
  const presser = resolveRequesterPrincipalKey({
    messageProvider: ctx.Provider ?? ctx.Surface ?? ctx.OriginatingChannel,
    accountId: ctx.AccountId,
    senderId: ctx.SenderId,
  });
  if (!presser || presser !== starter) {
    const auth = await resolveCommandAuthorizationAsync({
      ctx,
      cfg,
      commandAuthorized: ctx.CommandAuthorized === true,
    });
    if (!auth.senderIsOwner) {
      logVerbose(`stop-button: refused ${ctx.SenderId ?? "unknown"} on ${targetKey}`);
      return nothing;
    }
  }
  const storePath = resolveSessionStorePathCore(cfg.session?.store, { agentId });
  const target = await resolveSessionAbortTarget({
    agentId,
    sessionKey: targetKey,
    storePath,
  }).catch((error: unknown) => {
    logVerbose(`stop-button: no abort metadata for ${targetKey}: ${String(error)}`);
    return null;
  });
  const outcome = await stopSession({
    source: "channel-user",
    capture,
    hookContext: {
      sessionKey: normalizeStoreSessionKey(targetKey),
      sessionEntry: target?.entry,
      sessionId: operation.sessionId,
      commandSource: ctx.Surface ?? ctx.Provider ?? ctx.OriginatingChannel,
      senderId: ctx.SenderId,
    },
    // No message cutoff: it would also drop what other people sent before this press.
    recordAbortTarget: async () => {
      const writerRunId = target?.entry.activeWriterRunId;
      if (
        !target ||
        target.sessionId !== operation.sessionId ||
        (writerRunId && writerRunId !== turnRunId)
      ) {
        return;
      }
      await markSessionAbortTarget({
        expectedTarget: target.entry,
        scope: { agentId, sessionKey: targetKey, storePath },
      }).catch((error: unknown) => {
        logVerbose(`stop-button: abort metadata not saved for ${targetKey}: ${String(error)}`);
      });
    },
    afterQueued: () => {
      // Only this run: naming the session would announce a session-wide stop.
      if (turnRunId) {
        notifySessionRunStopped({ source: "channel-user", sessions: [], runIds: [turnRunId] });
      }
    },
    stopChildren: async (applyParentStop) => {
      if (!turnRunId) {
        await applyParentStop();
        return { stopped: 0, failed: 0 };
      }
      const descendants = await abortControlledSubagents({
        cfg,
        sessionKey: normalizeStoreSessionKey(targetKey),
        agentId: operation.agentId ?? agentId,
        requesterTurnRunId: turnRunId,
        beforeKill: applyParentStop,
        stopSource: "channel-user",
      });
      return {
        stopped: descendants?.killed ?? 0,
        failed: descendants?.status === "error" ? descendants.failed : 0,
        ...(descendants?.execAborted ? { execAborted: true } : {}),
      };
    },
  }).completed;
  return {
    handled: true,
    ...resolveAbortReplyOutcome(outcome),
    ...(starter ? { startedBy: starter } : {}),
  };
}

function resolveTurnRunId(operation: ReplyOperation): string | undefined {
  return normalizeOptionalString(
    getAttachedBackend(operation)?.runId ?? getActiveNativeAttempt(operation.sessionId)?.runId,
  );
}
