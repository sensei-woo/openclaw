import {
  CLAUDE_FABLE_5_THINKING_PROFILE,
  CLAUDE_HAIKU_55_THINKING_PROFILE,
  CLAUDE_OPUS_5_THINKING_PROFILE,
  CLAUDE_SONNET_5_THINKING_PROFILE,
  resolveClaudeMessagesThinkingProfile,
  resolveClaudeMythos5ModelIdentity,
  resolveClaudeOpus5ModelIdentity,
  resolveClaudeSonnet5ModelIdentity,
  requiresClaudeMandatoryAdaptiveThinking,
  supportsClaudeAdaptiveThinking,
  supportsClaudeNativeXhighEffort,
} from "@openclaw/llm-core/model-contracts/anthropic";
import type { ProviderThinkingProfile } from "./provider-thinking.types.js";

const BASE_CLAUDE_THINKING_LEVELS = [
  { id: "off" },
  { id: "minimal" },
  { id: "low" },
  { id: "medium" },
  { id: "high" },
] as const satisfies ProviderThinkingProfile["levels"];

/** @deprecated Anthropic provider-owned model helper; do not use from third-party plugins. */
export function isClaudeAdaptiveThinkingDefaultModelId(modelId: string): boolean {
  const ref = { id: modelId };
  return supportsClaudeAdaptiveThinking(ref) && !supportsClaudeNativeXhighEffort(ref);
}

/** @deprecated Anthropic provider-owned model helper; do not use from third-party plugins. */
export function resolveClaudeThinkingProfile(
  modelId: string,
  params?: Record<string, unknown>,
  options?: { includeNativeMax?: boolean },
): ProviderThinkingProfile {
  const ref = { id: modelId, params };
  // Fork: every Claude 5 model reasons, so its levels survive a catalog row without a reasoning
  // flag. Upstream sets this for Opus, Fable and the 5.6 models only.
  const profile = resolveClaudeThinkingProfileBase(ref, options);
  return isClaude5Family(modelId) ? { ...profile, preserveWhenCatalogReasoningFalse: true } : profile;
}

// Fork: an Opus or Sonnet 5 minor newer than upstream's table (5.6) takes 5.6's contract, not the
// original 5.0 one: a new minor keeps its predecessor's thinking rules far more often than it
// reverts to the first release's. Haiku stops at 5.5 there.
const LATER_CLAUDE_5_MINOR =
  /(?:^|[^a-z0-9])claude-(?:(opus|sonnet)-5-(?:[7-9]|[1-9]\d)|haiku-5-(?:[6-9]|[1-9]\d))(?=$|[^0-9])/;

function isClaude5Family(modelId: string): boolean {
  return /(?:^|[^a-z0-9])claude-(?:opus|sonnet|haiku|fable|mythos)-5(?=$|[^0-9])/.test(
    modelId.toLowerCase(),
  );
}

function resolveClaudeThinkingProfileBase(
  ref: { id: string; params?: Record<string, unknown> },
  options?: { includeNativeMax?: boolean },
): ProviderThinkingProfile {
  const later = LATER_CLAUDE_5_MINOR.exec(ref.id.toLowerCase());
  if (later) {
    return later[1] ? CLAUDE_FABLE_5_THINKING_PROFILE : CLAUDE_HAIKU_55_THINKING_PROFILE;
  }
  const messages = resolveClaudeMessagesThinkingProfile(ref);
  if (messages) {
    return messages;
  }
  if (resolveClaudeMythos5ModelIdentity(ref)) {
    return { ...CLAUDE_FABLE_5_THINKING_PROFILE, defaultLevel: "high" };
  }
  if (resolveClaudeOpus5ModelIdentity(ref)) {
    return CLAUDE_OPUS_5_THINKING_PROFILE;
  }
  if (resolveClaudeSonnet5ModelIdentity(ref)) {
    return CLAUDE_SONNET_5_THINKING_PROFILE;
  }
  if (requiresClaudeMandatoryAdaptiveThinking(ref)) {
    return {
      levels: [...BASE_CLAUDE_THINKING_LEVELS.slice(1), { id: "adaptive" }],
      defaultLevel: "adaptive",
      preserveWhenCatalogReasoningFalse: true,
    };
  }
  if (supportsClaudeNativeXhighEffort(ref)) {
    return {
      levels: [...BASE_CLAUDE_THINKING_LEVELS, { id: "xhigh" }, { id: "adaptive" }, { id: "max" }],
      defaultLevel: "off",
    };
  }
  if (supportsClaudeAdaptiveThinking(ref)) {
    return {
      levels: [
        ...BASE_CLAUDE_THINKING_LEVELS,
        { id: "adaptive" },
        ...(options?.includeNativeMax ? [{ id: "max" as const }] : []),
      ],
      defaultLevel: "adaptive",
    };
  }
  return { levels: BASE_CLAUDE_THINKING_LEVELS };
}
