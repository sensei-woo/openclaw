// Button rows inside Telegram rich messages (Bot API 10.3 InputRichBlockButtons):
// the signed `<tg-button-row>` island format, and greying out a pressed row.
// Pure functions; config and press claims live in rich-buttons.ts.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { InputRichBlockButtons, RichMessageButton } from "grammy/types";
import type { TelegramInlineButtons } from "./button-types.js";
import { escapeTelegramHtml } from "./format-html.js";

export const TELEGRAM_BUTTON_ROW_TAG = "tg-button-row";
/** Bot API: InputRichBlockButtons takes 1-8 buttons. */
export const TELEGRAM_RICH_BUTTON_ROW_MAX = 8;

type InlineButton = TelegramInlineButtons[number][number];

/** What this module reads and writes of a RichMessageButton (plain-text labels only). */
export type TelegramRichMessageButton = {
  text: string;
  style?: "danger" | "success" | "primary" | "link";
  url?: string;
  callback_data?: string;
  web_app?: { url: string };
  disabled?: Record<string, never>;
};

// Per-process key: an island is rendered and parsed within one send. A row queued
// before a restart and replayed after it loses its signature and degrades to labels.
let rowKey: Uint8Array = randomBytes(32);

/** Test seam: a fixed key makes island text deterministic. */
export function setTelegramButtonRowKeyForTests(key?: Uint8Array): void {
  rowKey = key ?? randomBytes(32);
}

function signRow(payload: string): string {
  return createHmac("sha256", rowKey).update(payload).digest("hex").slice(0, 32);
}

function toRichMessageButton(button: InlineButton): TelegramRichMessageButton {
  return {
    text: button.text,
    ...(button.style ? { style: button.style } : {}),
    ...(button.url ? { url: button.url } : {}),
    ...(button.callback_data ? { callback_data: button.callback_data } : {}),
    ...(button.web_app ? { web_app: button.web_app } : {}),
    ...(button.disabled ? { disabled: {} } : {}),
  };
}

/**
 * Render keyboard rows as block-level islands, one per row. The open tag sits alone
 * on its line so CommonMark treats the island as an HTML block; the body is the
 * labels, which is what a plain-text fallback shows.
 */
export type TelegramButtonRowRenderState = {
  /** Callback data already used by an earlier row of the same message. */
  seen: Set<string>;
  rows: number;
};

export function createTelegramButtonRowRenderState(): TelegramButtonRowRenderState {
  return { seen: new Set(), rows: 0 };
}

export function renderTelegramButtonRowIslands(
  rows: TelegramInlineButtons,
  state: TelegramButtonRowRenderState = createTelegramButtonRowRenderState(),
): string {
  const islands: string[] = [];
  for (const row of rows) {
    for (let start = 0; start < row.length; start += TELEGRAM_RICH_BUTTON_ROW_MAX) {
      const rowIndex = state.rows++;
      const buttons = row
        .slice(start, start + TELEGRAM_RICH_BUTTON_ROW_MAX)
        .map(toRichMessageButton)
        .map((button) => {
          const data = button.callback_data;
          if (!data) {
            return button;
          }
          // A value an earlier row already uses gets this row's wrapper, so a press and its
          // claim belong to one row. A value too long to wrap keeps its data and shares its claim.
          const unique = state.seen.has(data) ? wrapTelegramRowCallbackData(data, rowIndex) : data;
          state.seen.add(unique ?? data);
          return unique && unique !== data ? { ...button, callback_data: unique } : button;
        });
      if (buttons.length === 0) {
        continue;
      }
      const payload = Buffer.from(JSON.stringify(buttons), "utf8").toString("hex");
      const labels = buttons.map((button) => `[${escapeTelegramHtml(button.text)}]`).join(" ");
      islands.push(
        `<${TELEGRAM_BUTTON_ROW_TAG} data-row="${payload}" data-sig="${signRow(payload)}">\n${labels}\n</${TELEGRAM_BUTTON_ROW_TAG}>`,
      );
    }
  }
  return islands.join("\n\n");
}

function isRichMessageButton(value: unknown): value is TelegramRichMessageButton {
  if (!value || typeof value !== "object") {
    return false;
  }
  const button = value as Record<string, unknown>;
  return typeof button.text === "string" && button.text.length > 0;
}

/** Verify and decode an island's attributes; undefined when unsigned or malformed. */
export function parseTelegramButtonRowIsland(
  attrs: ReadonlyMap<string, string>,
): InputRichBlockButtons | undefined {
  const payload = attrs.get("data-row") ?? "";
  const sig = attrs.get("data-sig") ?? "";
  if (!/^[0-9a-f]+$/u.test(payload) || !/^[0-9a-f]{32}$/u.test(sig)) {
    return undefined;
  }
  const expected = Buffer.from(signRow(payload), "utf8");
  if (!timingSafeEqual(expected, Buffer.from(sig, "utf8"))) {
    return undefined;
  }
  let buttons: unknown;
  try {
    buttons = JSON.parse(Buffer.from(payload, "hex").toString("utf8"));
  } catch {
    return undefined;
  }
  if (
    !Array.isArray(buttons) ||
    buttons.length === 0 ||
    buttons.length > TELEGRAM_RICH_BUTTON_ROW_MAX ||
    !buttons.every(isRichMessageButton)
  ) {
    return undefined;
  }
  // SAFETY: rows decode only from islands this process signed, built from
  // button-types.ts output, so each entry is one valid RichMessageButton variant.
  return { type: "buttons", buttons: buttons as RichMessageButton[] };
}

// ---------------------------------------------------------------------------
// Presses

type RichBlockLike = { type?: unknown; buttons?: unknown; blocks?: unknown; items?: unknown };

type PressedRow = {
  /** Path of block indexes from the message root to the buttons block. */
  path: number[];
  buttons: TelegramRichMessageButton[];
};

/** Every button row of a rich message, anywhere in its block tree, in reading order. */
export function listTelegramRichButtonRows(blocks: readonly unknown[] | undefined): PressedRow[] {
  const rows: PressedRow[] = [];
  const visit = (list: readonly unknown[], prefix: number[]) => {
    for (const [index, raw] of list.entries()) {
      const block = raw as RichBlockLike | null;
      if (!block || typeof block !== "object") {
        continue;
      }
      if (block.type === "buttons" && Array.isArray(block.buttons)) {
        rows.push({ path: [...prefix, index], buttons: block.buttons.filter(isRichMessageButton) });
      }
      if (Array.isArray(block.blocks)) {
        visit(block.blocks, [...prefix, index]);
      }
    }
  };
  if (blocks) {
    visit(blocks, []);
  }
  return rows;
}

/** The rich-message button row holding this callback data. */
export function findTelegramRichButtonRow(
  blocks: readonly unknown[] | undefined,
  callbackData: string,
): PressedRow | undefined {
  return listTelegramRichButtonRows(blocks).find((row) =>
    row.buttons.some((button) => button.callback_data === callbackData),
  );
}

/** Callback data of a row's buttons: the row's identity for single-use claims. */
export function telegramRichButtonRowCallbackData(row: PressedRow): string[] {
  return row.buttons
    .map((button) => button.callback_data)
    .filter((data): data is string => typeof data === "string");
}

// Two rows of one message may carry the same agent value ("Skip" under every item). Telegram
// reports only the pressed button's data, so a repeat in a later row gets this wrapper to keep
// each row's identity; the router strips it before anything else reads the data.
const TELEGRAM_ROW_CALLBACK_PREFIX = "tgr1:";
const TELEGRAM_CALLBACK_DATA_LIMIT = 64;

export function wrapTelegramRowCallbackData(data: string, row: number): string | undefined {
  const wrapped = `${TELEGRAM_ROW_CALLBACK_PREFIX}${row}:${data}`;
  return Buffer.byteLength(wrapped, "utf8") <= TELEGRAM_CALLBACK_DATA_LIMIT ? wrapped : undefined;
}

export function unwrapTelegramRowCallbackData(data: string): string {
  if (!data.startsWith(TELEGRAM_ROW_CALLBACK_PREFIX)) {
    return data;
  }
  const rest = data.slice(TELEGRAM_ROW_CALLBACK_PREFIX.length);
  const separator = rest.indexOf(":");
  return separator > 0 && /^\d+$/u.test(rest.slice(0, separator))
    ? rest.slice(separator + 1)
    : data;
}

/**
 * The callback value a press carries: a row marker is read only off a row of the pressed rich
 * message, so a keyboard button, or any other message, keeps its value exactly as sent.
 */
export function resolveTelegramPressedCallbackData(
  callback: { data?: string; message?: { rich_message?: { blocks?: unknown[] } } },
  value: string,
): string {
  return callback.data !== undefined &&
    findTelegramRichButtonRow(callback.message?.rich_message?.blocks, callback.data)
    ? unwrapTelegramRowCallbackData(value)
    : value;
}

const PRESSED_MARK = "✓ ";

function greyButton(button: TelegramRichMessageButton, pressed: boolean) {
  const text =
    pressed && !button.text.startsWith(PRESSED_MARK)
      ? `${PRESSED_MARK}${button.text}`
      : button.text;
  return {
    text,
    ...(button.style && button.style !== "link" ? { style: button.style } : {}),
    disabled: {},
  };
}

/** Grey out every button of a keyboard, marking the pressed one. */
export function greyOutTelegramKeyboard(
  keyboard: ReadonlyArray<ReadonlyArray<Record<string, unknown>>>,
  callbackData: string,
): Array<Array<Record<string, unknown>>> {
  return keyboard.map((row) =>
    row.map((button) => {
      const text = typeof button.text === "string" ? button.text : "";
      // URL and copy buttons keep working; only actions that report back are consumed.
      if (!("callback_data" in button) || !text) {
        return { ...button };
      }
      return greyButton(
        { text, style: button.style as TelegramRichMessageButton["style"] },
        button.callback_data === callbackData,
      );
    }),
  );
}

// Received rich blocks match their Input* counterparts for these types; a message
// holding anything else (media carry file ids, not inputs) keeps its buttons and
// relies on the press claim alone.
const REUSABLE_BLOCK_TYPES = new Set([
  "paragraph",
  "heading",
  "pre",
  "footer",
  "divider",
  "anchor",
  "list",
  "blockquote",
  "expandable_blockquote",
  "pullquote",
  "table",
  "details",
  "mathematical_expression",
  "buttons",
]);

function canReuseBlocks(blocks: readonly unknown[]): boolean {
  return blocks.every((raw) => {
    const block = raw as RichBlockLike | null;
    if (!block || typeof block !== "object" || !REUSABLE_BLOCK_TYPES.has(String(block.type))) {
      return false;
    }
    if (Array.isArray(block.blocks) && !canReuseBlocks(block.blocks)) {
      return false;
    }
    if (Array.isArray(block.items)) {
      return block.items.every((item) => {
        const blocksOfItem = (item as { blocks?: unknown })?.blocks;
        return !Array.isArray(blocksOfItem) || canReuseBlocks(blocksOfItem);
      });
    }
    return true;
  });
}

/**
 * The message's blocks with every consumed row greyed out (the pressed one marked), ready for
 * editMessageText/editEphemeralMessageText `rich_message.blocks`. Drawn from the consumed rows,
 * not only the tapped one: a second tap's snapshot may predate the first edit. Undefined when
 * the message cannot be re-sent as input blocks.
 */
export function greyOutTelegramRichButtonRows(
  blocks: readonly unknown[],
  rows: readonly PressedRow[],
  callbackData: string,
): unknown[] | undefined {
  if (!canReuseBlocks(blocks)) {
    return undefined;
  }
  const copy = structuredClone(blocks) as RichBlockLike[];
  for (const row of rows) {
    let list: RichBlockLike[] = copy;
    for (const [depth, index] of row.path.entries()) {
      const block = list[index];
      if (!block) {
        return undefined;
      }
      if (depth === row.path.length - 1) {
        block.buttons = row.buttons.map((button) =>
          button.callback_data ? greyButton(button, button.callback_data === callbackData) : button,
        );
      } else {
        list = (block.blocks as RichBlockLike[]) ?? [];
      }
    }
  }
  return copy;
}
