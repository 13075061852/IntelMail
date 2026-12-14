import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  AppUpdaterService,
  type UpdaterDriver,
  type UpdaterFeedOptions,
} from "../electron/updater.js";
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
  assert.equal(mock.driver.autoInstallOnAppQuit, false);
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
  const downloaded = await service.run({ type: "download", version: "0.1.16" });
  assert.equal(downloaded.phase, "downloaded");
  assert.equal(downloaded.progress?.percent, 100);

  // Install is blocked while mail sending or AI work is active.
  await assert.rejects(
    () => service.run({ type: "install", version: "0.1.16" }),
    /邮件正在发送|AI 任务/,
  );
  assert.equal(mock.quitAndInstallCalls, 0);
  assert.equal(preparedQuit, false);

  // Once idle, install clears close guard and triggers quitAndInstall.
  activeWork = false;
  await service.run({ type: "install", version: "0.1.16" });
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

  assert.throws(() =>
    appUpdateActionSchema.parse({ type: "set-token", token: "ghp_1234567890" }),
  );
  assert.equal(
    normalizeReleaseNotes([{ version: "0.1.16", note: "修复问题" }]),
    "v0.1.16：修复问题",
  );
  assert.match(
    describeUpdateError(
      new Error("Cannot find latest.yml in the latest release artifacts: 404"),
    ),
    /缺少 latest\.yml/,
  );
});

test("installer rechecks in-flight work, rejects parallel installs and restores the form guard on failure", async () => {
  const mock = createMockDriver();
  let probes = 0,
    block = true,
    guard = true;
  const service = new AppUpdaterService({
    currentVersion: "0.1.24",
    isPackaged: true,
    onState: () => {},
    openExternal: async () => {},
    loadDriver: async () => mock.driver,
    hasActiveWork: () => ++probes === 2 && block,
    prepareQuitForInstall: () => {
      guard = false;
      return () => {
        guard = true;
      };
    },
  });
  mock.setCheck(async () => {
    mock.emitter.emit("update-available", { version: "0.1.25" });
  });
  await service.check(false);
  await service.run({ type: "download", version: "0.1.25" });
  mock.emitter.emit("update-downloaded", { version: "0.1.25" });
  await assert.rejects(service.install(), /等待完成/);
  assert.equal(mock.quitAndInstallCalls, 0);
  assert.equal(guard, true);
  block = false;
  mock.driver.quitAndInstall = () => {
    throw new Error("installer failed");
  };
  await assert.rejects(service.install(), /installer failed/);
  assert.equal(guard, true);
  mock.driver.quitAndInstall = () => {};
  const action = service.install();
  await assert.rejects(service.install(), /正在准备/);
  await action;
  assert.equal(guard, false);
  mock.emitter.emit("error", new Error("asynchronous installer error"));
  assert.equal(guard, true);
  assert.equal(service.status().phase, "error");
});

function deferred() {
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function newUpdater(
  mock: ReturnType<typeof createMockDriver>,
  startupDelayMs = 10_000,
) {
  const states: AppUpdateState[] = [];
  const service = new AppUpdaterService({
    currentVersion: "1.2.2",
    isPackaged: true,
    onState(state) {
      states.push(state);
    },
    openExternal: async () => {},
    hasActiveWork: () => false,
    prepareQuitForInstall: () => {},
    loadDriver: async () => mock.driver,
    startupDelayMs,
  });
  return { service, states };
}

test("startup only offers an update, IPC returns while a single background transfer runs, and completion never installs", async (t) => {
  const mock = createMockDriver();
  const { service, states } = newUpdater(mock, 1);
  const checked = deferred();
  const transfer = deferred();
  let downloads = 0;
  let checks = 0;
  const version = "1.2.3";
  mock.setCheck(async () => {
    checks++;
    assert.equal(mock.driver.autoDownload, false);
    assert.equal(mock.driver.autoInstallOnAppQuit, false);
    mock.emitter.emit("update-available", {
      version,
      files: [{ size: 150_000_000 }],
      releaseNotes: "- 后台下载\n- 支持稍后安装",
    });
    checked.resolve();
  });
  mock.setDownload(async () => {
    downloads++;
    await transfer.promise;
    mock.emitter.emit("update-downloaded", { version });
  });
  t.after(() => service.stop());
  service.start();
  await checked.promise;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(downloads, 0);
  assert.equal(service.status().phase, "available");
  assert.equal(service.status().downloadSize, 150_000_000);
  mock.emitter.emit("download-progress", { percent: 42 });
  mock.emitter.emit("update-downloaded", { version });
  assert.equal(service.status().phase, "available");
  await assert.rejects(service.run({ type: "install", version }), /未下载完成/);
  await assert.rejects(
    service.run({ type: "download", version: "1.2.4" }),
    /版本已变化/,
  );
  const accepted = await service.run({ type: "download", version });
  assert.equal(accepted.phase, "downloading");
  assert.equal(accepted.progress?.total, 150_000_000);
  await service.run({ type: "download", version });
  await service.check(true);
  assert.equal(checks, 1);
  assert.equal(downloads, 1);
  mock.emitter.emit("download-progress", {
    percent: Infinity,
    transferred: NaN,
    bytesPerSecond: -2,
  });
  assert.deepEqual(service.status().progress, {
    percent: 0,
    transferred: 0,
    total: 150_000_000,
    bytesPerSecond: 0,
  });
  mock.emitter.emit("download-progress", {
    percent: 100,
    transferred: 150_000_000,
  });
  await assert.rejects(service.run({ type: "install", version }), /未下载完成/);
  transfer.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  mock.emitter.emit("download-progress", { percent: 33 });
  mock.emitter.emit("update-not-available");
  await service.check(true);
  assert.equal(checks, 1);
  assert.equal(service.status().phase, "downloaded");
  assert.equal(service.status().releaseNotes, "• 后台下载\n• 支持稍后安装");
  assert.equal(states.filter((s) => s.phase === "downloaded").length, 1);
  await assert.rejects(
    service.run({ type: "install", version: "1.2.4" }),
    /版本已变化/,
  );
  assert.equal(mock.quitAndInstallCalls, 0);
  assert.equal(mock.driver.autoInstallOnAppQuit, false);
  await service.run({ type: "install", version });
  assert.equal(mock.quitAndInstallCalls, 1);
  assert.equal(service.status().phase, "installing");
});

test("download failures remain actionable and stale rejections cannot replace a retried result", async () => {
  const mock = createMockDriver();
  const { service, states } = newUpdater(mock);
  const version = "1.2.3";
  mock.setCheck(async () => {
    mock.emitter.emit("update-available", {
      version,
      releaseNotes: "更新内容",
    });
  });
  const delayed = deferred();
  mock.setDownload(() => delayed.promise);
  await service.check(true);
  await service.run({ type: "download", version });
  mock.emitter.emit("error", new Error("ETIMEDOUT"));
  assert.equal(service.status().failedAction, "download");
  assert.match(service.status().error ?? "", /网络/);
  assert.equal(service.status().releaseNotes, "更新内容");
  const second = deferred();
  mock.setDownload(() => second.promise);
  await service.run({ type: "download", version });
  delayed.reject(new Error("first attempt"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(service.status().phase, "downloading");
  second.reject(new Error("checksum mismatch"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(service.status().phase, "error");
  assert.match(service.status().error ?? "", /完整性/);
  assert.equal(states.filter((state) => state.phase === "error").length, 2);
  mock.setDownload(async () => {
    mock.emitter.emit("update-downloaded", { version: "1.2.5" });
  });
  await service.run({ type: "download", version });
  assert.match(service.status().error ?? "", /版本.*不一致/);
  await assert.rejects(service.run({ type: "install", version }), /未下载完成/);
  assert.equal(mock.quitAndInstallCalls, 0);
});

test("a failed periodic check keeps a deferred offer and a newer offer invalidates old consent", async () => {
  const mock = createMockDriver();
  const { service } = newUpdater(mock);
  mock.setCheck(async () => {
    mock.emitter.emit("update-available", {
      version: "1.2.3",
      releaseNotes: "第一版",
    });
  });
  await service.check(true);
  const offer = service.status();
  mock.setCheck(async () => {
    const error = new Error("ENOTFOUND");
    mock.emitter.emit("error", error);
    throw error;
  });
  await service.check(true);
  assert.deepEqual(service.status(), offer);
  mock.setCheck(async () => {
    mock.emitter.emit("update-available", { version: "1.2.4" });
  });
  await service.check(true);
  assert.equal(service.status().releaseNotes, undefined);
  await assert.rejects(
    service.run({ type: "download", version: "1.2.3" }),
    /版本已变化/,
  );
  mock.setCheck(async () => {
    mock.emitter.emit("update-not-available");
  });
  await service.check(false);
  assert.equal(service.status().phase, "not-available");
  assert.equal(service.status().availableVersion, undefined);
});

test("release notes preserve list breaks, decode GitHub markup, and never embed remote media", () => {
  assert.equal(
    normalizeReleaseNotes(
      "<h2>改进</h2><ul><li>搜索 &amp; 导入</li><li>支持 <b>稍后安装</b></li></ul><img src='https://example.invalid/x'><script>bad()</script>",
    ),
    "改进\n• 搜索 & 导入\n• 支持 稍后安装",
  );
  assert.equal(
    normalizeReleaseNotes(
      "## 邮件\r\n- **加速**同步\n* [使用方法](https://example.invalid)",
    ),
    "邮件\n• 加速同步\n• 使用方法",
  );
  assert.equal(
    normalizeReleaseNotes([
      { version: "v1.2.3", note: "调整布局" },
      { version: "1.2.2", note: "<p>优化导入</p>" },
    ]),
    "v1.2.3：调整布局\nv1.2.2：优化导入",
  );
  assert.equal(normalizeReleaseNotes("No content."), undefined);
  assert.equal(
    normalizeReleaseNotes("<p>可通过软件更新或下载 Windows 安装包升级。</p>"),
    undefined,
  );
  assert.equal(
    normalizeReleaseNotes([null, {}, { note: "<img src='x'/>" }]),
    undefined,
  );
  assert.equal(normalizeReleaseNotes("a".repeat(6000))?.length, 5000);
  for (const type of ["download", "install"]) {
    assert.throws(() => appUpdateActionSchema.parse({ type }));
    assert.throws(() =>
      appUpdateActionSchema.parse({ type, version: "1.2.3", url: "external" }),
    );
  }
});
