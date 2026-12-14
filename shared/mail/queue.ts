import type { AppState } from "../domain.js";

/** Live queue numbers shown in 发送中心. */
export type MailQueueStatus = {
  /** Epoch ms when the next send is allowed; 0 when nothing is scheduled. */
  nextAt: number;
  intervalSeconds: number;
  dailySent: number;
  dailyLimit: number;
  queued: number;
  readyQueued?: number;
  retryQueued?: number;
  paused: boolean;
  sending: boolean;
};

type QueuePolicy = Pick<
  AppState,
  "settings" | "queuePaused" | "manualQueuePaused" | "automaticMailPaused"
>;
export function isMailQueuePaused(state: QueuePolicy) {
  return !!state.automaticMailPaused || isOutreachPaused(state);
}
export function isOutreachPaused(state: QueuePolicy) {
  if (state.manualQueuePaused) return true;
  return !state.settings.sendScheduleEnabled && state.queuePaused;
}

export function dayStart(now = new Date()) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  return start;
}

/** Daily quota counts submitted mails, the same rule the sender enforces. */
export function submittedToday(state: AppState, now = new Date()) {
  const start = dayStart(now).getTime();
  return state.audit.filter(
    (entry) =>
      entry.action === "提交发送" && new Date(entry.at).getTime() >= start,
  ).length;
}

export function remainingSeconds(status: MailQueueStatus, now = Date.now()) {
  if (!status.nextAt) return 0;
  return Math.max(0, Math.ceil((status.nextAt - now) / 1000));
}

export function countdownText(seconds: number) {
  const safe = Math.max(0, Math.round(seconds));
  return `${String(Math.floor(safe / 60)).padStart(2, "0")}:${String(safe % 60).padStart(2, "0")}`;
}

export function dailyProgress(status: MailQueueStatus) {
  if (status.dailyLimit <= 0) return 0;
  return Math.min(1, Math.max(0, status.dailySent / status.dailyLimit));
}

/** Countdown fill for the interval ring/bar, 1 = just waited, 0 = sending now. */
export function intervalProgress(status: MailQueueStatus, now = Date.now()) {
  if (!status.nextAt || status.intervalSeconds <= 0) return 0;
  const left =
    Math.max(0, status.nextAt - now) / (status.intervalSeconds * 1000);
  return Math.min(1, left);
}
