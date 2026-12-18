import { useCallback, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { message } from "@tauri-apps/plugin-dialog";
import type { AppConfig } from "../types";
import { mergeConfig } from "./configMerge";

export function useConfig() {
  const [config, render] = useState<AppConfig | null>(null);
  const configRef = useRef<AppConfig | null>(null);
  const committed = useRef<AppConfig | null>(null);
  const saving = useRef<Promise<boolean> | null>(null);
  const history = useRef(new Map<number, AppConfig>());

  const acceptConfig = useCallback((next: AppConfig) => {
    const old = committed.current;
    if (old && (next.revision ?? 0) <= (old.revision ?? 0)) return;
    committed.current = next;
    const snapshots = history.current;
    snapshots.set(next.revision ?? 0, next);
    if (snapshots.size > 16) snapshots.delete(snapshots.keys().next().value!);
    if (!saving.current) {
      configRef.current = next;
      render(next);
    }
  }, []);

  const persistConfig = useCallback((next: AppConfig): Promise<boolean> => {
    const previous = configRef.current;
    if (!previous) return Promise.resolve(false);
    const base = history.current.get(next.revision ?? 0);
    if (!base && previous.revision !== next.revision) {
      void message("配置已经更新，请重新操作，以免覆盖其他窗口的更改。");
      return Promise.resolve(false);
    }
    const desired = !base || previous.revision === next.revision ? next : mergeConfig(base, next, previous);
    configRef.current = desired;
    render(desired);
    if (saving.current) return saving.current;
    const flush = async () => {
      let origin = previous;
      try {
        // Coalesce pointer and slider changes while the preceding write is pending.
        for (;;) {
          const snapshot = configRef.current!;
          const latest = committed.current!;
          const candidate = mergeConfig(origin, snapshot, latest);
          let saved: AppConfig;
          try {
            saved = await invoke<AppConfig>("save_app_config", { config: candidate });
          } catch (error) {
            if (String(error) !== "STALE_CONFIG") throw error;
            acceptConfig(await invoke<AppConfig>("load_app_config"));
            continue;
          }
          acceptConfig(saved);
          if (snapshot === configRef.current) break;
          origin = snapshot;
        }
        return true;
      } catch (error) {
        void message("保存失败，已恢复到上次保存的状态。请检查收纳仓中的文件。\n" + String(error),
          { title: "DeskBox", kind: "error" });
        return false;
      } finally {
        saving.current = null;
        configRef.current = committed.current;
        render(committed.current);
      }
    };
    saving.current = Promise.resolve().then(flush);
    return saving.current;
  }, [acceptConfig]);

  return { config, configRef, acceptConfig, persistConfig, saving };
}
