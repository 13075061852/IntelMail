import {
  _electron as electron,
  type ElectronApplication,
  type Page,
  expect,
} from "@playwright/test";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { Store } from "../../electron/store.ts";
import { releaseDirectory } from "../../scripts/release/artifacts.mts";
import type { AppState, Command } from "../../shared/domain.ts";

const testBinary = process.env.INTELMAIL_TEST_EXECUTABLE;
export const executablePath = testBinary
  ? resolve(testBinary)
  : process.argv.includes("--packaged")
    ? resolve(
        releaseDirectory(process.env.RELEASE_DIR),
        "win-unpacked",
        "IntelMail.exe",
      )
    : undefined;
const norm = (path: string) => resolve(path).toLowerCase();
const directoryPrefix = "intelmail-smoke-";
const reports = process.env.INTELMAIL_SCREENSHOTS;
export const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true }).first();
export const state = (page: Page) =>
  page.evaluate(() => window.intelmail!.getState());
export const command = (page: Page, input: Command) =>
  page.evaluate((c) => window.intelmail!.command(c), input);
export async function capture(page: Page, label: string) {
  if (!reports) return;
  await mkdir(reports, { recursive: true });
  await page.screenshot({
    path: join(reports, label + ".png"),
    animations: "disabled",
    timeout: 7000,
  });
}

export class Desktop {
  private instance?: ElectronApplication;
  private errors: string[] = [];
  constructor(
    readonly directory: string,
    readonly name: string,
  ) {}
  seed(value: AppState) {
    assert.ok(!this.instance);
    const store = new Store(this.directory, () => {});
    try {
      store.save(value);
    } finally {
      store.close();
    }
  }
  async open(
    offline?: "generation" | "mailbox" | "website" | "lead" | "updates",
  ) {
    assert.ok(!this.instance && !(offline && executablePath));
    const args = executablePath
      ? []
      : [offline ? join(import.meta.dirname, "offline.mjs") : "."];
    args.push(
      "--user-data-dir=" + this.directory,
      "--host-resolver-rules=MAP * ~NOTFOUND",
      "--disable-background-networking",
    );
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (
        value !== undefined &&
        !/ELECTRON_RUN_AS_NODE|TOKEN|SECRET|PASSWORD|API_KEY|GOOGLE_|CSC_|VITE_|^GH_/i.test(
          key,
        )
      )
        env[key] = value;
    }
    if (offline) {
      env.INTELMAIL_TEST_PROFILE = this.directory;
      env.INTELMAIL_TEST_SCENARIO = offline;
    }
    const app = (this.instance = await electron.launch({
      args,
      env,
      executablePath,
      timeout: 45000,
    }));
    app.process().stderr?.on("data", (data) => {
      const line = String(data);
      if (
        /Startup failed|Uncaught exception|Unhandled rejection|Queue persistence error|Error loading preload|Unable to load preload/.test(
          line,
        )
      )
        this.errors.push(line.slice(0, 1500));
    });
    const actual = await app.evaluate(async ({ app, session }) => {
      await app.whenReady();
      session.defaultSession.webRequest.onBeforeRequest(
        { urls: ["https://*/*", "http://*/*"] },
        (_req, done) => done({ cancel: true }),
      );
      return { path: app.getPath("userData"), packaged: app.isPackaged };
    });
    assert.equal(
      norm(actual.path),
      norm(this.directory),
      "A disposable profile is required",
    );
    assert.equal(actual.packaged, !!executablePath);
    const page = await app.firstWindow({ timeout: 30000 });
    page.setDefaultTimeout(10000);
    page.on("pageerror", (error) =>
      this.errors.push(error.stack ?? error.message),
    );
    page.on("crash", () => this.errors.push("Renderer crashed"));
    await expect(page.locator(".page-heading h1")).toContainText("客户", {
      timeout: 25000,
    });
    // Windows runners can cap the native window below the split-pane breakpoint.
    // Use the intended desktop viewport until a scenario explicitly resizes it.
    await page.setViewportSize({ width: 1440, height: 930 });
    assert.ok(
      await page.evaluate(() => !!window.intelmail?.getStateDelta),
      "Missing real preload bridge",
    );
    return { app, page };
  }
  async close() {
    const app = this.instance;
    if (!app) return;
    const page = app.windows().at(0);
    if (page && !page.isClosed())
      await page
        .evaluate(() => window.intelmail?.setWindowCloseGuard?.(false))
        .catch(() => {});
    await app.close();
    this.instance = undefined;
    assert.deepEqual(this.errors, []);
  }
  async reportFailure() {
    const page = this.instance?.windows().at(0);
    if (!page || page.isClosed()) return;
    await capture(page, this.name + "-failure").catch(() => {});
    console.error(
      await page
        .locator("body")
        .innerText({ timeout: 2000 })
        .then((value) => value.slice(-1250))
        .catch(() => ""),
      ...this.errors,
    );
  }
}

export type Scenario = (desktop: Desktop) => Promise<void>;
export async function runCase(name: string, work: Scenario) {
  const directory = await mkdtemp(join(tmpdir(), directoryPrefix));
  const desktop = new Desktop(directory, name);
  const start = performance.now();
  console.log("Testing", name);
  try {
    await work(desktop);
    await desktop.close();
    console.log("PASS", name, Math.round(performance.now() - start) + "ms");
  } catch (e) {
    await desktop.reportFailure();
    throw e;
  } finally {
    await desktop.close();
    assert.equal(norm(dirname(directory)), norm(tmpdir()));
    assert.ok(basename(directory).startsWith(directoryPrefix));
    await rm(directory, {
      recursive: true,
      force: true,
      maxRetries: 6,
      retryDelay: 250,
    });
  }
}
