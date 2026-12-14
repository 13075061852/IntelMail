import { log, type AppState } from "../../shared/domain.js";

export const retiredGoogleSecrets = [
  "gmail:client",
  "gmail:tokens",
  "gmail:account",
  "codex-gmail:account",
] as const;

export function retireGoogleApi(state: AppState) {
  // Migrate legacy retired mail transports without breaking saved databases or backups.
  const transport = state.settings.mailTransport as string | undefined;
  const inbox = state.settings.inboxProvider as string | undefined;
  let migrated = false;
  if (transport === "gmail" || transport === "codex-gmail") {
    state.settings.mailTransport = "google-api";
    migrated = true;
  }
  if (inbox === "codex-gmail") {
    state.settings.inboxProvider = "google-api";
    migrated = true;
  }
  if (migrated) {
    state.queuePaused = true;
    log(
      state,
      "旧邮箱通道配置已迁移",
      "已切换为 Google Gmail API；发送队列保持暂停",
    );
  }
}
