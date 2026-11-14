import { log, type AppState } from "../shared/domain.js";

export const retiredGoogleSecrets = [
  "gmail:client",
  "gmail:tokens",
  "gmail:account",
] as const;

export function retireGoogleApi(state: AppState) {
  // Read legacy persisted values without accepting them in new settings/IPC.
  if ((state.settings.mailTransport as string | undefined) === "gmail") {
    state.settings.mailTransport = "codex-gmail";
    state.queuePaused = true;
    log(
      state,
      "旧 Google API 连接已移除",
      "请连接 Codex Gmail；发送队列保持暂停",
    );
  }
}
