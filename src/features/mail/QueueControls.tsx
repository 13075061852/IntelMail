import { useEffect, useState } from "react";
import { Pause, Play } from "lucide-react";
import type { AppState, Command } from "../../../shared/domain";
import { isOutreachPaused } from "../../../shared/mail/queue";
import type { SubscriptionThanksStatus } from "../../../shared/website/subscription-thanks";
import { api } from "../../bridge";
import { Dialog } from "../../components/Dialog";
import "./queue-controls.css";

type Props = {
  state: AppState;
  command: (command: Command, message?: string) => Promise<boolean>;
};
export function QueueControls({ state, command }: Props) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const paused = isOutreachPaused(state);
  const global = !!state.automaticMailPaused;
  async function toggle(all: boolean) {
    setBusy(true);
    try {
      const ok = await command(
        all
          ? { type: "pause-automatic", paused: !global }
          : { type: "pause", paused: !paused },
      );
      if (ok) setConfirm(false);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        className="button"
        type="button"
        disabled={state.demo || busy || global}
        title="只控制开发信，包含定时队列和自动重试"
        onClick={() => void toggle(false)}
      >
        {paused || global ? <Play size={15} /> : <Pause size={15} />}
        {paused || global ? "恢复开发信" : "暂停开发信"}
      </button>
      <button
        className="button"
        type="button"
        disabled={state.demo || busy}
        title="同时控制开发信和订阅感谢信，手动单封发送仍需单独确认"
        onClick={() => (global ? setConfirm(true) : void toggle(true))}
      >
        {global ? "恢复自动发送" : "暂停全部自动发送"}
      </button>
      {confirm && global && (
        <Dialog title="恢复自动发送" close={() => !busy && setConfirm(false)}>
          <p className="confirm-copy">
            {paused
              ? "开发信仍会保持暂停。"
              : "已到时间的开发信和重试邮件可能立即提交。"}
            若已开启订阅感谢信，待处理的感谢信也会继续发送。
          </p>
          <div className="dialog-footer">
            <button
              className="button"
              disabled={busy}
              onClick={() => setConfirm(false)}
            >
              取消
            </button>
            <button
              className="button primary"
              disabled={busy}
              onClick={() => void toggle(true)}
            >
              确认恢复
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}

export function QueuePolicy({ state }: { state: AppState }) {
  const [thanks, setThanks] = useState<SubscriptionThanksStatus>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true,
      received = false;
    const off = api.onSubscriptionThanks((value) => {
      received = true;
      setThanks(value);
      setFailed(false);
    });
    void api
      .getSubscriptionThanks()
      .then((value) => {
        if (live && !received) setThanks(value);
      })
      .catch(() => {
        if (live && !received) setFailed(true);
      });
    return () => {
      live = false;
      off();
    };
  }, []);
  const stopped = state.automaticMailPaused || state.demo;
  const pending = Object.values(thanks?.outcomes ?? {}).filter(
    (value) => value === "pending",
  ).length;
  const thanksStatus = failed
    ? "读取失败"
    : !thanks
      ? "正在读取"
      : !thanks.config.enabled
        ? "未启用"
        : stopped
          ? "已暂停"
          : !thanks.connected
            ? "等待网站登录"
            : thanks.error
              ? "同步异常"
              : "已开启";
  return (
    <div className="queue-policy" role="status">
      <strong>
        {stopped
          ? "自动发送已暂停"
          : isOutreachPaused(state)
            ? "开发信已暂停"
            : "开发信队列运行中"}
      </strong>
      <span>
        {state.settings.sendScheduleEnabled
          ? "每日 " +
            (state.settings.sendScheduleTime || "20:00") +
            " 起按计划发送，重启后仍有效"
          : "未启用定时，重启后开发信暂停"}
      </span>
      <span>
        订阅感谢信 · {thanksStatus}
        {pending > 0 ? " · 待处理 " + pending + " 封" : ""}
      </span>
      {stopped && <span>暂停不撤回已提交的邮件，手动发信需另行确认。</span>}
    </div>
  );
}
