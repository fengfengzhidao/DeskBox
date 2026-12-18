import { invoke } from "@tauri-apps/api/core";
import { message } from "@tauri-apps/plugin-dialog";
import type { AppConfig } from "../types";

// Web Locks serialize operations in the overlay and settings WebViews. The
// promise held by the lock is resolved only after pending config writes finish.
let tail = Promise.resolve();
export function acquireFileLock(): Promise<() => void> {
  return new Promise((resolve, reject) => {
    const enter = () => new Promise<void>(release => resolve(release));
    if (navigator.locks) {
      navigator.locks.request("deskbox-files", enter).catch(reject);
    } else {
      tail = tail.then(enter);
    }
  });
}

export async function restoreGroup(
  saving: {current: Promise<boolean> | null},
  accept: (cfg: AppConfig) => void,
  fenceId?: string, tabId?: string
) {
  const release = await acquireFileLock();
  try {
    if (saving.current && !(await saving.current)) return;
    const report = await invoke<{restored: string[], failures: string[]}>(
      "restore_group", { fenceId: fenceId ?? null, tabId: tabId ?? null, clearAll: fenceId === undefined });
    accept(await invoke<AppConfig>("load_app_config"));
    if (report.failures.length) {
      void message(`已处理 ${report.restored.length} 项，${report.failures.length} 项未能还原。失败项已保留，请检查后重试。\n` +
        report.failures.slice(0, 5).join("\n"), { title: "DeskBox", kind: "warning" });
    }
  } catch (err) {
    void message("还原失败，请检查收纳仓和桌面。\n" + String(err), { title: "DeskBox", kind: "error" });
  } finally {
    release();
  }
}
