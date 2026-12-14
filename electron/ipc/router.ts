import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { z } from "zod";

export type Register = (
  channel: string,
  fn: (data: unknown, event: IpcMainInvokeEvent) => unknown,
) => void;

import { IpcActivity } from "./activity.js";

export function createRouter(
  getWindow: () => BrowserWindow | null,
  trusted: (url: string) => boolean,
  isPreview: () => boolean,
) {
  const activity = new IpcActivity();
  const handle: Register = (channel, fn) => {
    ipcMain.handle(channel, async (event, data) => {
      const window = getWindow();
      if (
        !window ||
        event.sender !== window.webContents ||
        event.senderFrame !== window.webContents.mainFrame ||
        !trusted(event.senderFrame.url)
      )
        throw new Error("非法请求来源");
      try {
        return await activity.run(channel, data, isPreview(), () =>
          fn(data, event),
        );
      } catch (error) {
        if (error instanceof z.ZodError) {
          const first = error.issues[0]?.message ?? "";
          throw new Error(
            /[\u4e00-\u9fff]/.test(first)
              ? first
              : "请求参数无效，请检查后重试",
          );
        }
        throw error;
      }
    });
  };
  return { handle, activity };
}
