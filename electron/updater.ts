import type { AppLogger } from "./logger.js";
import {
  UPDATE_RELEASES_URL,
  UPDATE_REPO_NAME,
  UPDATE_REPO_OWNER,
  describeUpdateError,
  normalizeReleaseNotes,
  type AppUpdateAction,
  type AppUpdateState,
} from "../shared/app-update.js";

export interface UpdaterFeedOptions {
  provider: "github";
  owner: string;
  repo: string;
  private?: boolean;
  releaseType?: "release" | "prerelease" | "draft";
}

type UpdateInfo = {
  version?: string;
  releaseDate?: string;
  releaseNotes?: unknown;
  files?: Array<{ size?: number }>;
};
type DownloadProgress = {
  percent?: number;
  transferred?: number;
  total?: number;
  bytesPerSecond?: number;
};
type DriverEvents = {
  "checking-for-update": [];
  "update-available": [UpdateInfo];
  "update-not-available": [];
  "download-progress": [DownloadProgress];
  "update-downloaded": [UpdateInfo];
  error: [unknown];
};

export interface UpdaterDriver {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowPrerelease: boolean;
  logger: unknown;
  setFeedURL(options: UpdaterFeedOptions): void;
  checkForUpdates(): Promise<unknown>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  on<K extends keyof DriverEvents>(
    event: K,
    listener: (...args: DriverEvents[K]) => void,
  ): unknown;
}

type UpdaterOptions = {
  currentVersion: string;
  isPackaged: boolean;
  onState: (state: AppUpdateState) => void;
  openExternal: (url: string) => Promise<void>;
  hasActiveWork: () => boolean;
  prepareQuitForInstall: () => void | (() => void);
  logger?: Pick<AppLogger, "info" | "warn" | "error">;
  loadDriver?: () => Promise<UpdaterDriver>;
  startupDelayMs?: number;
  intervalMs?: number;
};

const nonnegative = (value?: number) =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

const DEFAULT_STARTUP_DELAY_MS = 10_000;
const DEFAULT_INTERVAL_MS = 4 * 60 * 60 * 1000;

export class AppUpdaterService {
  private state: AppUpdateState;
  private driver?: UpdaterDriver;
  private driverLoading?: Promise<UpdaterDriver>;
  private startupTimer?: ReturnType<typeof setTimeout>;
  private pollTimer?: ReturnType<typeof setInterval>;
  private checking?: { silent: boolean; previous: AppUpdateState };
  private downloadAttempt = 0;
  private lastProgressPublish = 0;
  private installing = false;
  private cancelQuit?: () => void;

  constructor(private readonly options: UpdaterOptions) {
    this.state = {
      currentVersion: options.currentVersion,
      supported: options.isPackaged,
      phase: options.isPackaged ? "idle" : "unsupported",
      autoCheck: options.isPackaged,
    };
  }

  status(): AppUpdateState {
    return structuredClone(this.state);
  }

  start() {
    if (!this.options.isPackaged) return;
    this.stop();
    const startupDelay =
      this.options.startupDelayMs ?? DEFAULT_STARTUP_DELAY_MS;
    const interval = this.options.intervalMs ?? DEFAULT_INTERVAL_MS;
    this.startupTimer = setTimeout(() => {
      this.startupTimer = undefined;
      void this.check(true);
    }, startupDelay);
    this.pollTimer = setInterval(() => {
      void this.check(true);
    }, interval);
  }

  stop() {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = undefined;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
  }

  async run(action: AppUpdateAction): Promise<AppUpdateState> {
    if (action.type === "open-releases") {
      await this.options.openExternal(UPDATE_RELEASES_URL);
      return this.status();
    }
    if (!this.options.isPackaged) {
      throw new Error("开发模式不支持应用内自动更新，请使用打包后的桌面端。");
    }
    if (action.type === "check") {
      await this.check(false);
      return this.status();
    }
    // Consent is for the exact version the user saw, even if a poll races the dialog.
    if (action.version !== this.state.availableVersion)
      throw new Error("更新版本已变化，请重新查看更新内容。");
    if (action.type === "download") {
      this.download();
      return this.status();
    }
    if (action.type === "install") {
      await this.install();
      return this.status();
    }
    return this.status();
  }

  async check(silent = false): Promise<void> {
    if (
      !this.options.isPackaged ||
      this.checking ||
      this.state.phase === "downloading" ||
      this.state.phase === "downloaded" ||
      this.installing
    )
      return;
    this.checking = { silent, previous: this.state };
    this.patch({
      phase: "checking",
      error: undefined,
      failedAction: undefined,
      progress: undefined,
    });
    try {
      const driver = await this.ensureDriver();
      this.configureFeed(driver);
      await driver.checkForUpdates();
      if (this.state.phase === "checking")
        this.handleError(new Error("未收到更新信息，请稍后重试。"));
    } catch (error) {
      if (this.state.phase === "checking") this.handleError(error);
    } finally {
      this.checking = undefined;
    }
  }

  private download() {
    if (this.state.phase === "downloading" || this.state.phase === "downloaded")
      return;
    const retry =
      this.state.phase === "error" && this.state.failedAction === "download";
    if ((this.state.phase !== "available" && !retry) || !this.driver)
      throw new Error("当前没有可下载的新版本，请先检查更新。");

    this.lastProgressPublish = 0;
    const attempt = ++this.downloadAttempt;
    this.patch({
      phase: "downloading",
      error: undefined,
      failedAction: undefined,
      progress: {
        percent: 0,
        transferred: 0,
        total: this.state.downloadSize ?? 0,
        bytesPerSecond: 0,
      },
    });
    // Acknowledge immediately. The main process owns the transfer across page
    // changes, and only the driver's verified completion event enables installation.
    void this.transfer(this.driver, attempt);
  }

  private async transfer(driver: UpdaterDriver, attempt: number) {
    try {
      await driver.downloadUpdate();
    } catch (error) {
      // electron-updater may report the same failure by event and rejection.
      if (
        this.downloadAttempt === attempt &&
        this.state.phase === "downloading"
      )
        this.handleError(error);
    }
  }

  async install(): Promise<void> {
    if (!this.options.isPackaged) {
      throw new Error("开发模式不支持应用内自动更新，请使用打包后的桌面端。");
    }
    if (this.installing) throw new Error("正在准备安装更新");
    if (this.state.phase !== "downloaded") {
      throw new Error("更新尚未下载完成，请先下载新版本。");
    }
    this.installing = true;
    try {
      const checkIdle = () => {
        if (this.options.hasActiveWork())
          throw new Error(
            "当前有邮件正在发送、客户导入、网站操作或 AI 任务运行中，请等待完成后再安装更新。",
          );
      };
      checkIdle();
      const driver = await this.ensureDriver();
      checkIdle();
      if (this.state.phase !== "downloaded")
        throw new Error("更新状态已变化，请重新检查");
      this.options.logger?.info(
        "updater",
        `Quitting to install v${this.state.availableVersion ?? "unknown"}`,
      );
      this.cancelQuit = this.options.prepareQuitForInstall() || undefined;
      this.patch({ phase: "installing" });
      driver.quitAndInstall(false, true);
    } catch (error) {
      this.cancelInstall();
      if (this.status().phase === "installing")
        this.patch({ phase: "downloaded" });
      throw error;
    }
  }

  private cancelInstall() {
    this.installing = false;
    this.cancelQuit?.();
    this.cancelQuit = undefined;
  }

  private configureFeed(driver: UpdaterDriver) {
    driver.setFeedURL({
      provider: "github",
      owner: UPDATE_REPO_OWNER,
      repo: UPDATE_REPO_NAME,
      private: false,
      releaseType: "release",
    });
  }

  private async ensureDriver(): Promise<UpdaterDriver> {
    if (this.driver) return this.driver;
    this.driverLoading ??= (async () => {
      const driver = this.options.loadDriver
        ? await this.options.loadDriver()
        : await this.loadElectronUpdater();
      // Checking is automatic. Downloading and installing require separate consent.
      driver.autoDownload = false;
      driver.autoInstallOnAppQuit = false;
      driver.allowPrerelease = false;
      driver.logger = {
        info: (msg: unknown) =>
          this.options.logger?.info("electron-updater", String(msg)),
        warn: (msg: unknown) =>
          this.options.logger?.warn("electron-updater", String(msg)),
        error: (msg: unknown) =>
          this.options.logger?.error("electron-updater", String(msg)),
        debug: () => {},
      };
      this.bindEvents(driver);
      this.driver = driver;
      return driver;
    })().catch((error) => {
      this.driverLoading = undefined;
      throw error;
    });
    return this.driverLoading;
  }

  private async loadElectronUpdater(): Promise<UpdaterDriver> {
    const mod = (await import("electron-updater")) as unknown as {
      autoUpdater?: UpdaterDriver;
      default?: { autoUpdater?: UpdaterDriver };
    };
    const updater = mod.autoUpdater ?? mod.default?.autoUpdater;
    if (!updater) throw new Error("无法加载自动更新组件");
    return updater;
  }

  private bindEvents(driver: UpdaterDriver) {
    driver.on("update-available", (info) => {
      if (this.state.phase !== "checking") return;
      if (
        typeof info?.version !== "string" ||
        !info.version.trim() ||
        info.version.length > 128
      ) {
        this.handleError(new Error("更新信息缺少有效的版本号。"));
        return;
      }
      this.options.logger?.info(
        "updater",
        `Update available: ${info?.version ?? "unknown"}`,
      );
      this.patch({
        phase: "available",
        availableVersion: info?.version,
        releaseDate: info?.releaseDate,
        releaseNotes: normalizeReleaseNotes(info.releaseNotes),
        downloadSize: nonnegative(info.files?.[0]?.size) || undefined,
        checkedAt: new Date().toISOString(),
        error: undefined,
        progress: undefined,
      });
    });
    driver.on("update-not-available", () => {
      if (this.state.phase !== "checking") return;
      this.patch({
        downloadSize: undefined,
        phase: "not-available",
        availableVersion: undefined,
        releaseDate: undefined,
        releaseNotes: undefined,
        checkedAt: new Date().toISOString(),
        error: undefined,
        progress: undefined,
      });
    });
    driver.on("download-progress", (progress) => {
      if (this.state.phase !== "downloading") return;
      const now = Date.now();
      const percent = Math.min(100, nonnegative(progress?.percent));
      if (percent < 100 && now - this.lastProgressPublish < 180) return;
      this.lastProgressPublish = now;
      this.patch({
        phase: "downloading",
        progress: {
          percent,
          transferred: nonnegative(progress?.transferred),
          total: nonnegative(progress?.total) || this.state.downloadSize || 0,
          bytesPerSecond: nonnegative(progress?.bytesPerSecond),
        },
      });
    });
    driver.on("update-downloaded", (info) => {
      if (this.state.phase !== "downloading") return;
      if (info?.version && info.version !== this.state.availableVersion) {
        this.handleError(
          new Error("下载的版本与所选版本不一致，请重新检查更新。"),
        );
        return;
      }
      this.options.logger?.info(
        "updater",
        `Update downloaded: ${info?.version ?? this.state.availableVersion ?? "unknown"}`,
      );
      this.patch({
        phase: "downloaded",
        releaseDate: info?.releaseDate ?? this.state.releaseDate,
        releaseNotes:
          normalizeReleaseNotes(info?.releaseNotes) ?? this.state.releaseNotes,
        progress: {
          percent: 100,
          transferred: this.state.progress?.total ?? 0,
          total: this.state.progress?.total ?? 0,
          bytesPerSecond: 0,
        },
        error: undefined,
      });
    });
    driver.on("error", (error: unknown) => {
      if (
        this.installing ||
        this.state.phase === "checking" ||
        this.state.phase === "downloading"
      )
        this.handleError(error);
    });
  }

  private handleError(error: unknown) {
    const failedAction = this.installing
      ? "install"
      : this.state.phase === "downloading"
        ? "download"
        : "check";
    this.options.logger?.warn(
      "updater",
      "Update " + failedAction + " failed",
      error,
    );
    if (failedAction === "install") this.cancelInstall();
    if (failedAction === "check" && this.checking?.silent) {
      // Do not discard a deferred offer if a subsequent poll cannot connect.
      this.state = this.checking.previous;
      this.options.onState(this.status());
      return;
    }
    this.patch({
      phase: "error",
      failedAction,
      ...(failedAction === "check" && {
        checkedAt: new Date().toISOString(),
        availableVersion: undefined,
        releaseDate: undefined,
        releaseNotes: undefined,
        downloadSize: undefined,
      }),
      error: describeUpdateError(error),
      progress: undefined,
    });
  }

  private patch(update: Partial<AppUpdateState>) {
    this.state = { ...this.state, ...update };
    this.options.onState(this.status());
  }
}
