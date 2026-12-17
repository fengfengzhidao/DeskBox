import React, { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { QuickLookItemRef, QuickLookModal } from "./components/QuickLookModal";
import { AppConfig, ThemeMode } from "./types";
import { useResolvedTheme } from "./utils/systemTheme";

interface QuickLookOpenPayload {
  items: QuickLookItemRef[];
  index: number;
  theme?: "dark" | "light";
}

export const QuickLookApp: React.FC = () => {
  const [state, setState] = useState<{
    items: QuickLookItemRef[];
    index: number;
  } | null>(null);
  const [themeMode, setThemeMode] = useState<ThemeMode | undefined>(undefined);
  const resolvedTheme = useResolvedTheme(themeMode);

  const handleClose = useCallback(() => {
    setState(null);
    invoke("close_quicklook_window").catch(console.error);
  }, []);

  useEffect(() => {
    invoke<AppConfig>("load_app_config")
      .then((cfg) => setThemeMode(cfg.theme_mode))
      .catch(console.error);

    // Fetch any pending payload in case the window mounted after the event was emitted
    invoke<QuickLookOpenPayload | null>("get_quicklook_payload")
      .then((payload) => {
        if (payload && payload.items && payload.items.length > 0) {
          setState({
            items: payload.items,
            index: Math.max(0, Math.min(payload.index, payload.items.length - 1)),
          });
        }
      })
      .catch(console.error);

    const unlistenCfg = listen<AppConfig>("config-updated", (e) => {
      setThemeMode(e.payload.theme_mode);
    });

    const unlistenOpen = listen<QuickLookOpenPayload>("quicklook-open", (e) => {
      const { items, index } = e.payload;
      if (items && items.length > 0) {
        setState({
          items,
          index: Math.max(0, Math.min(index, items.length - 1)),
        });
      }
    });

    return () => {
      unlistenCfg.then((fn) => fn());
      unlistenOpen.then((fn) => fn());
    };
  }, []);

  // Fallback Esc/Space handler even when state is empty so the window can never get stuck
  useEffect(() => {
    if (state && state.items.length > 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.code === "Space") {
        e.preventDefault();
        handleClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [state, handleClose]);

  if (!state || state.items.length === 0) {
    return (
      <div
        className={`quicklook-standalone-shell ${
          resolvedTheme === "light" ? "quicklook-light" : ""
        }`}
      >
        <div className="quicklook-dialog quicklook-dialog-standalone">
          <div className="quicklook-header" data-tauri-drag-region>
            <div className="quicklook-title-wrap" data-tauri-drag-region>
              <div className="quicklook-title">快速预览</div>
            </div>
            <div className="quicklook-actions">
              <button
                className="quicklook-btn close"
                title="关闭 (Space / Esc)"
                onClick={handleClose}
              >
                ×
              </button>
            </div>
          </div>
          <div className="quicklook-body">
            <div className="quicklook-state">正在加载预览...</div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <QuickLookModal
      items={state.items}
      currentIndex={state.index}
      onChangeIndex={(nextIdx) =>
        setState((prev) => (prev ? { ...prev, index: nextIdx } : prev))
      }
      onClose={handleClose}
      systemTheme={resolvedTheme}
      standaloneWindow
    />
  );
};
