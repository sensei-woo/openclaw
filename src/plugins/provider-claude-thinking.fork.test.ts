import { describe, expect, it } from "vitest";
import { resolveClaudeThinkingProfile } from "./provider-claude-thinking.js";

const levels = (id: string) => resolveClaudeThinkingProfile(id).levels.map((level) => level.id);

describe("Claude 5 minors newer than upstream's table (fork)", () => {
  it("take the newest known minor's thinking levels, not the 5.0 ones", () => {
    expect(levels("claude-opus-5-7")).toEqual(levels("claude-opus-5-6"));
    expect(levels("claude-sonnet-5-7")).toEqual(levels("claude-sonnet-5-6"));
    expect(levels("anthropic-sub3/claude-opus-5-12")).toEqual(levels("claude-opus-5-6"));
    expect(levels("claude-haiku-5-6")).toEqual(levels("claude-haiku-5-5"));
  });

  it("keep their levels when the catalog row has no reasoning flag", () => {
    for (const id of [
      "claude-opus-5-6",
      "claude-sonnet-5-6",
      "claude-sonnet-5-5",
      "claude-opus-5",
      "claude-haiku-5-5",
    ]) {
      expect(resolveClaudeThinkingProfile(id).preserveWhenCatalogReasoningFalse).toBe(true);
    }
  });

  it("leaves pre-5 models and the minors upstream lists alone", () => {
    expect(resolveClaudeThinkingProfile("claude-opus-4-8").preserveWhenCatalogReasoningFalse).not.toBe(true);
    expect(levels("claude-sonnet-5-5")).toContain("off");
    expect(levels("claude-sonnet-5-6")).not.toContain("off");
  });
});
