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

export interface UpdaterDriver {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowPrerelease: boolean;
  logger: unknown;
  setFeedURL(options: UpdaterFeedOptions): void;
  checkForUpdates(): Promise<unknown>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  on(event: string, listener: (...args: any[]) => void): unknown;
}

type UpdaterOptions = {
  currentVersion: string;
  isPackaged: boolean;
  onState: (state: AppUpdateState) => void;
  openExternal: (url: string) => Promise<void>;
  hasActiveWork: () => boolean;
  prepareQuitForInstall: () => void;
  logger?: Pick<AppLogger, "info" | "warn" | "error">;
  loadDriver?: () => Promise<UpdaterDriver>;
  startupDelayMs?: number;
  intervalMs?: number;
};

const DEFAULT_STARTUP_DELAY_MS = 10_000;
const DEFAULT_INTERVAL_MS = 4 * 60 * 60 * 1000;

export class AppUpdaterService {
  private state: AppUpdateState;
  private driver?: UpdaterDriver;
  private driverLoading?: Promise<UpdaterDriver>;
  private startupTimer?: ReturnType<typeof setTimeout>;
  private pollTimer?: ReturnType<typeof setInterval>;
  private silentCheck = false;
  private lastProgressPublish = 0;

  constructor(private readonly options: UpdaterOptions) {
    this.state = {
      currentVersion: options.currentVersion,
      supported: options.isPackaged,
      phase: options.isPackaged ? "idle" : "unsupported",
      autoCheck: true,
    };
  }

  status(): AppUpdateState {
    return structuredClone(this.state);
  }

  start() {
    if (!this.options.isPackaged) return;
    this.stop();
    const startupDelay = this.options.startupDelayMs ?? DEFAULT_STARTUP_DELAY_MS;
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
    if (action.type === "download") {
      await this.download();
      return this.status();
    }
    if (action.type === "install") {
      await this.install();
      return this.status();
    }
    return this.status();
  }

  async check(silent = false): Promise<void> {
    if (!this.options.isPackaged) return;
    if (
      this.state.phase === "checking" ||
      this.state.phase === "downloading" ||
      this.state.phase === "downloaded"
    ) {
      return;
    }
    this.silentCheck = silent;
    this.patch({
      phase: "checking",
      error: undefined,
      progress: undefined,
    });
    try {
      const driver = await this.ensureDriver();
      this.configureFeed(driver);
      await driver.checkForUpdates();
    } catch (error) {
      this.handleError(error, silent);
    } finally {
      this.silentCheck = false;
    }
  }

  async download(): Promise<void> {
    if (!this.options.isPackaged) {
      throw new Error("开发模式不支持应用内自动更新，请使用打包后的桌面端。");
    }
    if (this.state.phase === "downloading" || this.state.phase === "downloaded") {
      return;
    }
    if (this.state.phase !== "available") {
      throw new Error("当前没有可下载的新版本，请先检查更新。");
    }
    this.lastProgressPublish = 0;
    this.patch({
      phase: "downloading",
      error: undefined,
      progress: { percent: 0, transferred: 0, total: 0, bytesPerSecond: 0 },
    });
    try {
      const driver = await this.ensureDriver();
      this.configureFeed(driver);
      await driver.downloadUpdate();
    } catch (error) {
      this.handleError(error, false);
      throw new Error(this.state.error || "下载更新失败，请稍后重试。");
    }
  }

  async install(): Promise<void> {
    if (!this.options.isPackaged) {
      throw new Error("开发模式不支持应用内自动更新，请使用打包后的桌面端。");
    }
    if (this.state.phase !== "downloaded") {
      throw new Error("更新尚未下载完成，请先下载新版本。");
    }
    if (this.options.hasActiveWork()) {
      throw new Error("当前有邮件正在发送、客户导入或 AI 任务运行中，请等待完成后再安装更新。");
    }
    const driver = await this.ensureDriver();
    this.options.logger?.info("updater", `Quitting to install v${this.state.availableVersion ?? "unknown"}`);
    this.options.prepareQuitForInstall();
    driver.quitAndInstall(false, true);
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
      // Download updates as soon as a packaged app discovers them. Installation
      // remains explicit so the user can finish active work before restarting.
      driver.autoDownload = true;
      driver.autoInstallOnAppQuit = false;
      driver.allowPrerelease = false;
      driver.logger = {
        info: (msg: unknown) => this.options.logger?.info("electron-updater", String(msg)),
        warn: (msg: unknown) => this.options.logger?.warn("electron-updater", String(msg)),
        error: (msg: unknown) => this.options.logger?.error("electron-updater", String(msg)),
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
    driver.on("checking-for-update", () => {
      if (this.state.phase !== "checking") {
        this.patch({ phase: "checking", error: undefined });
      }
    });
    driver.on("update-available", (info: { version?: string; releaseDate?: string; releaseNotes?: unknown }) => {
      this.options.logger?.info("updater", `Update available: ${info?.version ?? "unknown"}`);
      this.patch({
        phase: "available",
        availableVersion: info?.version,
        releaseDate: info?.releaseDate,
        releaseNotes: normalizeReleaseNotes(info?.releaseNotes),
        checkedAt: new Date().toISOString(),
        error: undefined,
        progress: undefined,
      });
    });
    driver.on("update-not-available", () => {
      this.patch({
        phase: "not-available",
        availableVersion: undefined,
        releaseDate: undefined,
        releaseNotes: undefined,
        checkedAt: new Date().toISOString(),
        error: undefined,
        progress: undefined,
      });
    });
    driver.on("download-progress", (progress: { percent?: number; transferred?: number; total?: number; bytesPerSecond?: number }) => {
      const now = Date.now();
      const percent = Math.max(0, Math.min(100, Number(progress?.percent ?? 0)));
      if (percent < 100 && now - this.lastProgressPublish < 180) return;
      this.lastProgressPublish = now;
      this.patch({
        phase: "downloading",
        progress: {
          percent,
          transferred: Number(progress?.transferred ?? 0),
          total: Number(progress?.total ?? 0),
          bytesPerSecond: Number(progress?.bytesPerSecond ?? 0),
        },
      });
    });
    driver.on("update-downloaded", (info: { version?: string; releaseDate?: string; releaseNotes?: unknown }) => {
      this.options.logger?.info("updater", `Update downloaded: ${info?.version ?? this.state.availableVersion ?? "unknown"}`);
      this.patch({
        phase: "downloaded",
        availableVersion: info?.version ?? this.state.availableVersion,
        releaseDate: info?.releaseDate ?? this.state.releaseDate,
        releaseNotes: normalizeReleaseNotes(info?.releaseNotes) ?? this.state.releaseNotes,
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
      this.handleError(error, this.silentCheck);
    });
  }

  private handleError(error: unknown, silent: boolean) {
    const message = describeUpdateError(error);
    this.options.logger?.warn("updater", "Update check/download error", error);
    if (silent) {
      // Background checks fail quietly without alarming the user on startup.
      this.patch({
        phase: "idle",
        checkedAt: new Date().toISOString(),
        error: undefined,
        progress: undefined,
      });
      return;
    }
    this.patch({
      phase: "error",
      checkedAt: new Date().toISOString(),
      error: message,
      progress: undefined,
    });
  }

  private patch(update: Partial<AppUpdateState>) {
    this.state = { ...this.state, ...update };
    this.options.onState(this.status());
  }
}
