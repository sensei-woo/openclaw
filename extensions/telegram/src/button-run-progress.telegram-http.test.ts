// Fork: the run after a Stop shows the progress message with Stop too, whether Continue, another
// button or a message started it. From the update to the Bot API call only the model is stubbed.
import path from "node:path";
import { buildChannelInboundEventContext } from "openclaw/plugin-sdk/channel-inbound";
import type { OpenClawConfig } from "openclaw/plugin-sdk/config-contracts";
import { resetPluginStateStoreForTests } from "openclaw/plugin-sdk/plugin-state-test-runtime";
import {
  clearRuntimeConfigSnapshot,
  setRuntimeConfigSnapshot,
} from "openclaw/plugin-sdk/runtime-config-snapshot";
import { useSessionStoreTempDirs } from "openclaw/plugin-sdk/sqlite-runtime-testing";
import { captureEnv } from "openclaw/plugin-sdk/test-env";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { telegramBotInfoForTest } from "./bot.create-telegram-bot.test-support.js";
import { createTelegramBot } from "./bot.js";
import { setTelegramPluginStateRuntimeForTests } from "./runtime-state.test-support.js";
import {
  clearTelegramRuntimeForTest,
  resetTelegramAccountThrottlersForTest,
} from "./runtime.test-support.js";
import { useTelegramHttpFixture } from "./send.telegram-http.test-support.js";
import { buildTelegramStopButtonMarkup } from "./stop-button.js";

type Run = (params: { abortSignal?: AbortSignal }) => Promise<unknown>;
const model = vi.hoisted(() => ({ run: undefined as unknown }));

vi.mock("../../../src/agents/cli-runner.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/agents/cli-runner.js")>()),
  runCliAgent: (params: { abortSignal?: AbortSignal }) => (model.run as Run)(params),
}));

const http = useTelegramHttpFixture();
const dirs = useSessionStoreTempDirs(afterAll, "telegram-button-run-");
const chat = { id: -100777, type: "supergroup", title: "Ops" } as const;
const ada = { id: 111, is_bot: false, first_name: "Ada" };
const errors: unknown[] = [];
let env: ReturnType<typeof captureEnv>;
let bot: Awaited<ReturnType<typeof createTelegramBot>>;
let updateId = 0;
let sentId = 0;
const sent = new Map<number, Record<string, unknown>>();

beforeEach(async () => {
  const stateDir = dirs.make();
  env = captureEnv(["OPENCLAW_STATE_DIR"]);
  process.env.OPENCLAW_STATE_DIR = stateDir;
  resetPluginStateStoreForTests({ closeDatabase: false });
  resetTelegramAccountThrottlersForTest();
  setTelegramPluginStateRuntimeForTests();
  http.requests.length = 0;
  errors.length = 0;
  sent.clear();
  http.responseFor = (method, fields) => {
    if (method !== "sendMessage" && method !== "sendRichMessage") {
      return undefined;
    }
    sent.set(++sentId, fields);
    return { message_id: sentId, date: now(), chat, from: telegramBotInfoForTest, text: "sent" };
  };
  const cfg: OpenClawConfig = {
    commands: { native: true, nativeSkills: false, ownerAllowFrom: ["telegram:111"] },
    messages: { statusReactions: { enabled: true }, ackReactionScope: "all" },
    channels: {
      telegram: {
        apiRoot: http.cfg.channels.telegram.apiRoot,
        allowFrom: ["*"],
        groupPolicy: "open",
        groups: { "*": { requireMention: false } },
        streaming: { mode: "progress" },
        richButtons: true,
      } as never,
    },
    agents: {
      defaults: {
        model: { primary: "claude-cli/claude-opus-5-6" },
        cliBackends: { "claude-cli": { command: "claude" } },
        workspace: path.join(stateDir, "workspace"),
        skipBootstrap: true,
      },
    } as never,
    session: { store: path.join(stateDir, "sessions.json") },
  };
  setRuntimeConfigSnapshot(cfg);
  bot = await createTelegramBot({
    buildContext: buildChannelInboundEventContext,
    token: "123456:loopback-token",
    botInfo: telegramBotInfoForTest,
    config: cfg,
    telegramTransport: { fetch, sourceFetch: fetch, close: async () => {} },
    runtime: { ...http.runtime, error: (error) => errors.push(error) },
  });
});

afterEach(() => {
  http.responseFor = undefined;
  clearRuntimeConfigSnapshot();
  clearTelegramRuntimeForTest();
  resetTelegramAccountThrottlersForTest();
  resetPluginStateStoreForTests({ closeDatabase: false });
  env.restore();
});

const now = () => Math.floor(Date.now() / 1000);
const say = (text: string) => {
  const id = ++updateId;
  return bot.handleUpdate({
    update_id: id,
    message: { message_id: 1_000 + id, date: now(), chat, from: ada, text },
  } as never);
};
const press = (messageId: number, data: string) =>
  bot.handleUpdate({
    update_id: ++updateId,
    callback_query: {
      id: `press-${updateId}`,
      chat_instance: "ops",
      from: ada,
      data,
      message: {
        message_id: messageId,
        date: now(),
        chat,
        from: telegramBotInfoForTest,
        text: "sent",
        reply_markup: { inline_keyboard: [[{ text: "Press", callback_data: data }]] },
      },
    },
  } as never);

const stopMarkup = JSON.stringify(buildTelegramStopButtonMarkup());
const find = (matches: (fields: Record<string, unknown>) => boolean) =>
  [...sent].filter(([, fields]) => matches(fields)).map(([id]) => id);
const progressMessages = () => find((fields) => JSON.stringify(fields.reply_markup) === stopMarkup);
const containing = (text: string) => find((fields) => JSON.stringify(fields).includes(text));
const calls = (method: string) => http.requests.filter((request) => request.method === method);
const until = (assertion: () => void) => vi.waitFor(assertion, { timeout: 40_000, interval: 50 });

const answerAfter =
  (ms: number, text: string): Run =>
  async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, ms);
    });
    return { payloads: [{ text }], meta: {} };
  };
const untilStopped: Run = ({ abortSignal }) =>
  new Promise((_resolve, reject) => {
    abortSignal?.addEventListener("abort", () => reject(abortSignal.reason as Error));
  });

it.each(["Continue", "an agent button", "a message"])(
  "shows Stop on the run that %s starts after a Stop in a busy minute",
  async (starter) => {
    // An earlier turn has used most of the group's share of status emojis.
    model.run = answerAfter(0, "First answer.");
    await say("@openclaw_bot hello");
    await until(() => expect(containing("First answer.")).toHaveLength(1));

    model.run = untilStopped;
    await say("@openclaw_bot write a story");
    await until(() => expect(progressMessages()).toHaveLength(1));
    const [stopped] = progressMessages();
    await press(stopped!, "tgcmd:/stop");
    await until(() => expect(containing("abortcont:")).toHaveLength(1));
    const [notice] = containing("abortcont:");

    model.run = answerAfter(8_000, "Second answer.");
    if (starter === "Continue") {
      await press(notice!, /::abortcont:[\w-]+/.exec(JSON.stringify(sent.get(notice!)))![0]);
    } else if (starter === "an agent button") {
      await press(900, "::pick a");
    } else {
      await say("@openclaw_bot write another");
    }
    await until(() => expect(containing("Second answer.")).toHaveLength(1));

    expect(calls("setMessageReaction").length).toBeGreaterThanOrEqual(6);
    expect(progressMessages()).toHaveLength(2);
    expect(calls("deleteMessage").map(({ fields }) => fields.message_id)).toContain(stopped);
    expect(errors).toEqual([]);
  },
  120_000,
);
