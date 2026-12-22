// Fork: the Stop button on Telegram's live progress message (owner 2026-12-22, matching the
// Discord fork's Stop button, sensei-woo/openclaw-discord feat/stop-button). A tap is the
// native /stop through the callback router's native-command path, so its permission checks and
// target are exactly /stop's. The press is not claimed and the keyboard is not cleared: a
// refused tap must not take the button from someone who may use it, and the progress message
// is deleted with its button when the reply arrives. Delete when upstream ships its own.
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
