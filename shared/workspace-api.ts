import type { BackupPreview } from "./backup.js";
export type ImportStatus = {
  path: string;
  running: boolean;
  paused: boolean;
  lastAt?: string;
  added?: number;
  error?: string;
};
export type WorkspaceRequest =
  | { type: "export" }
  | { type: "backup-preview" }
  | { type: "backup-restore"; token: string }
  | { type: "import-status" }
  | { type: "import-control"; action: "retry" | "pause" | "resume" | "remove" }
  | {
      type: "generation-control";
      action: "stop-pending" | "cancel";
      customerId?: string;
    };
export type WorkspaceResult = {
  canceled?: boolean;
  path?: string;
  preview?: BackupPreview;
  importStatus?: ImportStatus;
};
