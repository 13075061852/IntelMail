// Only imported by the isolated, unpackaged test entry. Run the actual GitHub
// provider and NSIS updater with local transport and a non-executable payload.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { createHash } from "node:crypto";
import { app } from "electron";
import updater from "electron-updater";
import { stringify } from "yaml";
import { AppUpdaterService } from "../../dist-electron/electron/updater.js";

const profile = app.getPath("userData");
assert.ok(!app.isPackaged && profile === process.env.INTELMAIL_TEST_PROFILE);
const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const releaseNotes = readFileSync("build/release-notes.md", "utf8");
const currentVersion = "0.1.24";
const payload = Buffer.from("Offline update fixture. This is plain text.");
const sha512 = createHash("sha512").update(payload).digest("base64");
const total = 144 * 1024 * 1024;
const metadata = stringify({
  version,
  releaseNotes,
  releaseDate: "2026-12-14T00:00:00Z",
  files: [
    { url: "IntelMail-Setup-" + version + "-x64.exe", sha512, size: total },
  ],
});
const config = join(profile, "test-updater.yml");
writeFileSync(config, "updaterCacheDirName: test-updater\n");
const stats = { downloads: 0, installs: 0, checks: 0, busy: false, links: 0 };
const release = Promise.withResolvers();
let transfer;
const driver = new updater.NsisUpdater(null, {
  version: currentVersion,
  name: "IntelMail",
  isPackaged: true,
  userDataPath: profile,
  baseCachePath: profile,
  appUpdateConfigPath: config,
  whenReady: () => app.whenReady(),
  onQuit() {
    throw new Error("The test must never register automatic installation");
  },
  quit() {
    throw new Error("The test must never quit through the installer");
  },
});
driver.disableDifferentialDownload = true;
driver.httpExecutor = {
  async request({ hostname, path }) {
    assert.equal(hostname, "github.com");
    if (path.endsWith("/releases.atom")) {
      stats.checks++;
      await release.promise;
      return (
        '<feed><entry><link href="https://github.com/example/offline/releases/tag/v' +
        version +
        '"/><title>IntelMail</title><content>No content.</content></entry></feed>'
      );
    }
    if (path.endsWith("/releases/latest"))
      return JSON.stringify({ tag_name: "v" + version });
    if (path.endsWith("/download/v" + version + "/latest.yml")) return metadata;
    throw new Error("Unexpected offline metadata route " + path);
  },
  async download(url, destination, options) {
    assert.ok(resolve(destination).startsWith(profile + sep));
    assert.ok(url.pathname.endsWith("-x64.exe"));
    assert.equal(options.sha512, sha512);
    stats.downloads++;
    transfer = Promise.withResolvers();
    options.onProgress({
      percent: 42,
      transferred: total * 0.42,
      total,
      bytesPerSecond: 4 * 1024 * 1024,
    });
    await transfer.promise;
    options.onProgress({
      percent: 100,
      transferred: total,
      total,
      bytesPerSecond: 0,
    });
    writeFileSync(destination, payload);
    return destination;
  },
};
// The only boundary replaced after download is launching the installer.
driver.quitAndInstall = () => {
  stats.installs++;
};
driver.doInstall = () => {
  throw new Error("Unexpected installer launch");
};
const start = AppUpdaterService.prototype.start;
AppUpdaterService.prototype.start = function () {
  const isBusy = this.options.hasActiveWork;
  Object.assign(this.options, {
    isPackaged: true,
    currentVersion,
    startupDelayMs: 1,
    loadDriver: async () => driver,
    openExternal: async () => {
      stats.links++;
    },
    hasActiveWork: () => stats.busy || isBusy(),
  });
  Object.assign(this.state, {
    currentVersion,
    supported: true,
    phase: "idle",
    autoCheck: true,
  });
  this.options.onState(this.status());
  globalThis.imUpdates = async (action) => {
    if (action === "offer") release.resolve();
    else if (action === "poll") await this.check(true);
    else if (action === "fail")
      transfer.reject(new Error("net::ERR_INTERNET_DISCONNECTED"));
    else if (action === "done") transfer.resolve();
    else if (action === "busy" || action === "idle")
      stats.busy = action === "busy";
    return {
      ...stats,
      autoDownload: driver.autoDownload,
      autoInstall: driver.autoInstallOnAppQuit,
    };
  };
  start.call(this);
};
