import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { AppUpdaterService, type UpdaterDriver, type UpdaterFeedOptions } from "../electron/updater.js";
import {
  UPDATE_RELEASES_URL,
  appUpdateActionSchema,
  describeUpdateError,
  normalizeReleaseNotes,
  type AppUpdateState,
} from "../shared/app-update.js";

function createMockDriver() {
  const emitter = new EventEmitter();
  let lastFeed: UpdaterFeedOptions | undefined;
  let quitAndInstallCalls = 0;
  let nextCheck: () => Promise<void> = async () => {};
  let nextDownload: () => Promise<void> = async () => {};

  const driver: UpdaterDriver = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    allowPrerelease: true,
    logger: null,
    setFeedURL(options) {
      lastFeed = options;
    },
    checkForUpdates: async () => nextCheck(),
    downloadUpdate: async () => nextDownload(),
    quitAndInstall: () => {
      quitAndInstallCalls++;
    },
    on(event, listener) {
      emitter.on(event, listener);
      return driver;
    },
  };

  return {
    driver,
    emitter,
    get lastFeed() {
      return lastFeed;
    },
    get quitAndInstallCalls() {
      return quitAndInstallCalls;
    },
    setCheck(fn: () => Promise<void>) {
      nextCheck = fn;
    },
    setDownload(fn: () => Promise<void>) {
      nextDownload = fn;
    },
  };
}

test("updater configures public GitHub feed, tracks progress, and enforces busy guard before install", async () => {
  const mock = createMockDriver();
  const states: AppUpdateState[] = [];
  let activeWork = true;
  let preparedQuit = false;
  const opened: string[] = [];

  const service = new AppUpdaterService({
    currentVersion: "0.1.15",
    isPackaged: true,
    onState: (s) => states.push(s),
    openExternal: async (url) => {
      opened.push(url);
    },
    hasActiveWork: () => activeWork,
    prepareQuitForInstall: () => {
      preparedQuit = true;
    },
    loadDriver: async () => mock.driver,
  });

  assert.equal(service.status().phase, "idle");

  // Check for updates -> update-available
  mock.setCheck(async () => {
    mock.emitter.emit("checking-for-update");
    mock.emitter.emit("update-available", {
      version: "0.1.16",
      releaseDate: "2026-12-01T00:00:00Z",
      releaseNotes: "<p>新增应用内自动更新</p>",
    });
  });
  const checked = await service.run({ type: "check" });
  assert.equal(mock.driver.autoDownload, false);
  assert.equal(mock.lastFeed?.private, false);
  assert.equal(checked.phase, "available");
  assert.equal(checked.availableVersion, "0.1.16");
  assert.equal(checked.releaseNotes, "新增应用内自动更新");

  // Download update -> progress + downloaded
  mock.setDownload(async () => {
    mock.emitter.emit("download-progress", {
      percent: 45,
      transferred: 4_500_000,
      total: 10_000_000,
      bytesPerSecond: 1_000_000,
    });
    mock.emitter.emit("update-downloaded", { version: "0.1.16" });
  });
  const downloaded = await service.run({ type: "download" });
  assert.equal(downloaded.phase, "downloaded");
  assert.equal(downloaded.progress?.percent, 100);

  // Install is blocked while mail sending or AI work is active.
  await assert.rejects(() => service.run({ type: "install" }), /邮件正在发送|AI 任务/);
  assert.equal(mock.quitAndInstallCalls, 0);
  assert.equal(preparedQuit, false);

  // Once idle, install clears close guard and triggers quitAndInstall.
  activeWork = false;
  await service.run({ type: "install" });
  assert.equal(preparedQuit, true);
  assert.equal(mock.quitAndInstallCalls, 1);

  await service.run({ type: "open-releases" });
  assert.deepEqual(opened, [UPDATE_RELEASES_URL]);
});

test("background silent checks fail quietly while manual checks surface release error", async () => {
  const mock = createMockDriver();
  mock.setCheck(async () => {
    throw new Error("HttpError: 404 Not Found");
  });

  const service = new AppUpdaterService({
    currentVersion: "0.1.15",
    isPackaged: true,
    onState: () => {},
    openExternal: async () => {},
    hasActiveWork: () => false,
    prepareQuitForInstall: () => {},
    loadDriver: async () => mock.driver,
  });

  await service.check(true);
  assert.equal(service.status().phase, "idle");
  assert.equal(service.status().error, undefined);

  await service.run({ type: "check" });
  assert.equal(service.status().phase, "error");
  assert.match(service.status().error ?? "", /未找到可用的发布版本/);
});

test("dev mode rejects update actions cleanly and validates schemas/helpers", async () => {
  const service = new AppUpdaterService({
    currentVersion: "0.1.15",
    isPackaged: false,
    onState: () => {},
    openExternal: async () => {},
    hasActiveWork: () => false,
    prepareQuitForInstall: () => {},
  });

  assert.equal(service.status().supported, false);
  assert.equal(service.status().phase, "unsupported");
  await assert.rejects(() => service.run({ type: "check" }), /开发模式/);

  assert.throws(() => appUpdateActionSchema.parse({ type: "set-token", token: "ghp_1234567890" }));
  assert.equal(
    normalizeReleaseNotes([{ version: "0.1.16", note: "修复问题" }]),
    "v0.1.16：修复问题",
  );
  assert.match(
    describeUpdateError(new Error("Cannot find latest.yml in the latest release artifacts: 404")),
    /缺少 latest\.yml/,
  );
});
