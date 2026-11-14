import { app } from "electron";
import updater from "electron-updater";
import type { UpdateInfo } from "../shared/domain.js";
const { autoUpdater } = updater;
export function setupUpdater(
  notify: (info: UpdateInfo) => void,
  beforeInstall: () => void,
) {
  let ready = false;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowPrerelease = false;
  autoUpdater.on("checking-for-update", () => notify({ status: "checking" }));
  autoUpdater.on("update-not-available", () => notify({ status: "idle" }));
  autoUpdater.on("download-progress", (p) =>
    notify({ status: "downloading", progress: p.percent }),
  );
  autoUpdater.on("update-downloaded", (info) => {
    ready = true;
    notify({ status: "ready", version: info.version });
  });
  autoUpdater.on("error", () =>
    notify({ status: "error", error: "更新检查失败，请稍后再试" }),
  );
  async function check() {
    if (!app.isPackaged) throw new Error("开发模式不检查更新，请使用安装版");
    await autoUpdater.checkForUpdates();
  }
  if (app.isPackaged) {
    setTimeout(() => {
      void check().catch(() => {});
    }, 15000).unref();
    setInterval(
      () => {
        void check().catch(() => {});
      },
      4 * 60 * 60 * 1000,
    ).unref();
  }
  return {
    check,
    install() {
      if (!ready) throw new Error("尚无已下载的更新");
      beforeInstall();
      autoUpdater.quitAndInstall(false, true);
    },
  };
}
