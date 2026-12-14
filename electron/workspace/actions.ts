import { dialog, type BrowserWindow } from "electron";
import { z } from "zod";
import { restoreValidated, type ValidBackup } from "../../shared/backup.js";
import type { WorkspaceResult } from "../../shared/workspace-api.js";
import type { Store } from "../store.js";
import type { Composer } from "../agent.js";
import type { CustomerImportWatcher } from "../customers/import.js";
import { readBackupFile, writeBackupFile } from "./backup-files.js";

export function workspaceActions(
  store: Store,
  composer: Composer,
  customerImport: CustomerImportWatcher,
  getWindow: () => BrowserWindow | null,
  isWorkspaceBusy: () => boolean,
) {
  let restorePreview: { token: string; value: ValidBackup } | undefined;
  return async (data: unknown): Promise<WorkspaceResult> => {
    const request = z
      .discriminatedUnion("type", [
        z.object({ type: z.literal("export") }),
        z.object({ type: z.literal("backup-preview") }),
        z.object({
          type: z.literal("backup-restore"),
          token: z.string().uuid(),
        }),
        z.object({ type: z.literal("import-status") }),
        z.object({
          type: z.literal("import-control"),
          action: z.enum(["retry", "pause", "resume", "remove"]),
        }),
        z.object({
          type: z.literal("generation-control"),
          action: z.enum(["stop-pending", "cancel"]),
          customerId: z.string().max(100).optional(),
        }),
      ])
      .parse(data);
    if (request.type === "generation-control") {
      composer.control(request.action, request.customerId);
      return {};
    }
    if (request.type === "import-status")
      return { importStatus: customerImport.status() };
    if (store.snapshot().demo)
      throw new Error("请先退出示例空间，再切换名单或管理业务备份");
    if (request.type === "import-control")
      return { importStatus: await customerImport.control(request.action) };
    const window = getWindow();
    if (!window) throw new Error("窗口尚未准备好");

    if (request.type === "export") {
      const chosen = await dialog.showSaveDialog(window, {
        defaultPath: `IntelMail-${new Date().toISOString().slice(0, 10)}.json`,
        filters: [{ name: "业务备份", extensions: ["json"] }],
      });
      if (chosen.canceled || !chosen.filePath) return { canceled: true };
      await writeBackupFile(chosen.filePath, store.businessSnapshot());
      return { path: chosen.filePath };
    }
    if (request.type === "backup-preview") {
      restorePreview = undefined;
      const chosen = await dialog.showOpenDialog(window, {
        properties: ["openFile"],
        filters: [{ name: "业务备份", extensions: ["json"] }],
      });
      if (chosen.canceled || !chosen.filePaths[0]) return { canceled: true };
      const value = await readBackupFile(chosen.filePaths[0]);
      const token = crypto.randomUUID();
      restorePreview = { token, value };
      return {
        preview: {
          token,
          customers: value.data.customers.length,
          messages: value.data.sendRecords?.length ?? 0,
          createdAt: value.createdAt,
        },
      };
    }
    if (isWorkspaceBusy()) throw new Error("请等待当前任务完成后再恢复");
    if (!restorePreview || request.token !== restorePreview.token)
      throw new Error("恢复预览已失效，请重新选择文件");
    store.backup();
    const next = restoreValidated(store.snapshot(), restorePreview.value);
    store.save(next);
    store.clearMailBodies();
    customerImport.restore(next.settings.customerImportPath);
    restorePreview = undefined;
    return {};
  };
}
