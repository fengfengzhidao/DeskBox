import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  ClipboardPaste,
  ExternalLink,
  File as FileIcon,
  FilePlus,
  Folder as FolderIcon,
  FolderOpen,
  FolderPlus,
  LogOut,
  Plus,
  RefreshCw,
  Settings,
  Trash2,
} from "lucide-react";
import { FenceCard } from "./components/FenceCard";
import { FenceModal } from "./components/FenceModal";
import { QuickLookItemRef, QuickLookModal } from "./components/QuickLookModal";
import {
  AppConfig,
  DesktopItem,
  Fence,
  FenceTab,
  FileMoveProgress,
  HitRect,
  OverlayBounds,
} from "./types";
import {
  applyDisplayLayoutProfile,
  computeDisplayTopology,
  upsertDisplayLayoutProfile,
} from "./utils/layout";
import { buildTabLookup, findMatchingRule } from "./utils/organize";
import {
  clampFenceToViewport,
  computeNewFencePosition,
  getFenceRenderScale,
  getMonitorScaleAtPoint,
} from "./utils/snap";
import { useResolvedTheme } from "./utils/systemTheme";

interface ContextMenuState {
  x: number;
  y: number;
  item: DesktopItem;
  fenceId: string;
  tab: FenceTab;
}

interface FenceMenuState {
  x: number;
  y: number;
  fenceId: string;
}

interface TabMenuState {
  x: number;
  y: number;
  fenceId: string;
  tab: FenceTab;
}

interface BodyMenuState {
  x: number;
  y: number;
  fenceId: string;
  tab: FenceTab;
  folderPath: string | null;
}

interface PointerDragState {
  item: DesktopItem;
  items: DesktopItem[];
  sourceFenceId: string;
  sourceTabId: string;
  x: number;
  y: number;
  hoverItemPath: string | null;
  hoverTabId: string | null;
  hoverFenceId: string | null;
  hoverFolderPath: string | null;
  hoverDirName: string | null;
  isOutsideAllFences: boolean;
}

export const App: React.FC = () => {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [desktopItems, setDesktopItems] = useState<DesktopItem[]>([]);
  const [extraItems, setExtraItems] = useState<Record<string, DesktopItem>>({});
  const [mappedItems, setMappedItems] = useState<Record<string, DesktopItem[]>>(
    {}
  );
  const [externalHover, setExternalHover] = useState<{
    fenceId: string;
    dirPath: string | null;
    dirName: string | null;
  } | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [fenceMenu, setFenceMenu] = useState<FenceMenuState | null>(null);
  const [tabMenu, setTabMenu] = useState<TabMenuState | null>(null);
  const [bodyMenu, setBodyMenu] = useState<BodyMenuState | null>(null);
  const [pointerDrag, setPointerDrag] = useState<PointerDragState | null>(null);
  const [tabDrag, setTabDrag] = useState<{
    sourceFenceId: string;
    tab: FenceTab;
    x: number;
    y: number;
    hoverFenceId: string | null;
    hoverTabId: string | null;
    insertAfter: boolean;
    isDetaching: boolean;
  } | null>(null);
  const [selection, setSelection] = useState<{
    fenceId: string;
    paths: string[];
    anchorPath: string | null;
  } | null>(null);
  const [pendingRenamePath, setPendingRenamePath] = useState<string | null>(null);
  const [activeFenceId, setActiveFenceId] = useState<string | null>(null);
  const [openPopoverFenceId, setOpenPopoverFenceId] = useState<string | null>(
    null
  );
  const [modalFenceId, setModalFenceId] = useState<string | null>(null);
  const [quickLook, setQuickLook] = useState<{
    items: QuickLookItemRef[];
    index: number;
  } | null>(null);
  const [highlightedFenceId, setHighlightedFenceId] = useState<string | null>(
    null
  );
  const highlightTimerRef = useRef<number | null>(null);
  const [layoutToast, setLayoutToast] = useState<string | null>(null);
  const layoutToastTimerRef = useRef<number | null>(null);
  const lastTopologyRef = useRef<{ fingerprint: string; label: string } | null>(
    null
  );
  const [moveProgress, setMoveProgress] = useState<FileMoveProgress | null>(null);
  const moveProgressTimerRef = useRef<number | null>(null);
  const [overlayBounds, setOverlayBounds] = useState<OverlayBounds>(() => ({
    origin_x: 0,
    origin_y: 0,
    width: window.innerWidth,
    height: window.innerHeight,
    window_scale: window.devicePixelRatio || 1,
    monitors: [],
  }));
  const overlayBoundsRef = useRef<OverlayBounds>(overlayBounds);
  overlayBoundsRef.current = overlayBounds;

  const configRef = useRef<AppConfig | null>(null);
  configRef.current = config;
  const resolvedTheme = useResolvedTheme(config?.theme_mode);

  // Keep track of paths explicitly restored to Desktop so auto-organize won't immediately pull them back
  const restoredIgnoreSet = useRef<Set<string>>(new Set());
  // Prevent fs-watcher refresh from racing with an active drop/stash operation
  const isDroppingRef = useRef<boolean>(false);
  const isNativeMenuOpenRef = useRef<boolean>(false);
  const autoOrganizeTimerRef = useRef<number | null>(null);

  const persistConfig = useCallback((next: AppConfig) => {
    setConfig(next);
    configRef.current = next;
    invoke("save_app_config", { config: next }).catch(console.error);
  }, []);

  const iconSizeSaveTimer = useRef<number | null>(null);
  const handleChangeFenceIconSize = useCallback(
    (fenceId: string, size: number) => {
      const latest = configRef.current;
      if (!latest) return;
      const clamped = Math.max(20, Math.min(64, Math.round(size)));
      const next: AppConfig = {
        ...latest,
        fences: latest.fences.map((f) =>
          f.id === fenceId ? { ...f, icon_size: clamped } : f
        ),
      };
      setConfig(next);
      configRef.current = next;
      if (iconSizeSaveTimer.current !== null) {
        window.clearTimeout(iconSizeSaveTimer.current);
      }
      iconSizeSaveTimer.current = window.setTimeout(() => {
        if (configRef.current) {
          invoke("save_app_config", { config: configRef.current }).catch(
            console.error
          );
        }
      }, 180);
    },
    []
  );

  const handleSelectItems = useCallback(
    (fenceId: string, paths: string[], anchorPath?: string | null) => {
      setActiveFenceId(fenceId);
      if (paths.length === 0) {
        setSelection(null);
      } else {
        setSelection({
          fenceId,
          paths,
          anchorPath: anchorPath ?? paths[0] ?? null,
        });
      }
    },
    []
  );

  const hydrateExternalItems = useCallback(
    async (cfg: AppConfig, currentDesktopItems: DesktopItem[]) => {
      const desktopPathSet = new Set(
        currentDesktopItems.map((i) => i.path.toLowerCase())
      );
      const missingPaths: string[] = [];
      for (const f of cfg.fences) {
        for (const t of f.tabs) {
          if (t.mapped_path) continue;
          for (const p of t.item_paths) {
            if (!desktopPathSet.has(p.toLowerCase())) {
              missingPaths.push(p);
            }
          }
        }
      }
      if (missingPaths.length === 0) return;

      try {
        const loaded = await invoke<DesktopItem[]>("get_items_by_paths", {
          paths: Array.from(new Set(missingPaths)),
        });
        setExtraItems((prev) => {
          const next = { ...prev };
          for (const item of loaded) {
            next[item.path] = item;
          }
          return next;
        });
      } catch (err) {
        console.error("Failed to load external items:", err);
      }
    },
    []
  );

  const refreshAllFiles = useCallback(
    async (currentConfig: AppConfig) => {
      try {
        const items = await invoke<DesktopItem[]>("get_desktop_items");
        setDesktopItems(items);
        await hydrateExternalItems(currentConfig, items);

        const mappedEntries: Record<string, DesktopItem[]> = {};
        for (const fence of currentConfig.fences) {
          for (const tab of fence.tabs) {
            if (tab.mapped_path) {
              const folderItems = await invoke<DesktopItem[]>(
                "get_mapped_folder_items",
                { folderPath: tab.mapped_path }
              );
              mappedEntries[tab.id] = folderItems;
            }
          }
        }
        setMappedItems(mappedEntries);
      } catch (err) {
        console.error("Failed to refresh desktop items:", err);
      }
    },
    [hydrateExternalItems]
  );

  const runAutoOrganize = useCallback(
    async (isManual: boolean) => {
      const latestCfg = configRef.current;
      if (!latestCfg) return;
      if (isDroppingRef.current) {
        if (isManual) {
          invoke("notify_organize_result", { count: 0 }).catch(console.error);
        }
        return;
      }

      const tabLookup = buildTabLookup(latestCfg.fences);
      const validTabIds = new Set(tabLookup.keys());
      const hasActiveRule = latestCfg.rules.some(
        (r) => r.enabled && validTabIds.has(r.target_tab_id)
      );
      if (!hasActiveRule) {
        if (isManual) {
          invoke("notify_organize_result", { count: 0 }).catch(console.error);
        }
        return;
      }

      isDroppingRef.current = true;
      let organizedCount = 0;
      try {
        const currentDesktop = await invoke<DesktopItem[]>("get_desktop_items");
        const trackedLower = new Set<string>();
        for (const f of latestCfg.fences) {
          for (const t of f.tabs) {
            if (t.mapped_path) continue;
            for (const p of t.item_paths) {
              trackedLower.add(p.toLowerCase());
            }
          }
        }

        const tempExts = new Set(["crdownload", "part", "tmp", "download"]);
        const stashedByTab = new Map<string, string[]>();
        const allStashedPaths: string[] = [];

        for (const item of currentDesktop) {
          const pathLower = item.path.toLowerCase();
          if (trackedLower.has(pathLower)) continue;
          if (!isManual && restoredIgnoreSet.current.has(pathLower)) continue;
          if (!item.is_dir && tempExts.has(item.ext.toLowerCase())) continue;

          const matchedRule = findMatchingRule(item, latestCfg.rules, validTabIds);
          if (!matchedRule) continue;

          const target = tabLookup.get(matchedRule.target_tab_id);
          if (!target) continue;

          restoredIgnoreSet.current.delete(pathLower);

          try {
            if (target.mappedPath) {
              await invoke<string>("move_item_to_folder", {
                path: item.path,
                targetDir: target.mappedPath,
              });
              organizedCount += 1;
            } else {
              const targetFence = latestCfg.fences.find(
                (f) => f.id === target.fenceId
              );
              const targetTabObj = targetFence?.tabs.find(
                (t) => t.id === target.tabId
              );
              const stashedPath = await invoke<string>("stash_desktop_file", {
                path: item.path,
                fenceFolder:
                  targetTabObj?.vault_folder ??
                  targetFence?.vault_folder ??
                  null,
              });
              const list = stashedByTab.get(target.tabId) ?? [];
              list.push(stashedPath);
              stashedByTab.set(target.tabId, list);
              allStashedPaths.push(stashedPath);
              organizedCount += 1;
            }
          } catch (err) {
            console.error("Auto-organize failed for item:", item.path, err);
          }
        }

        if (allStashedPaths.length > 0) {
          try {
            const loaded = await invoke<DesktopItem[]>("get_items_by_paths", {
              paths: allStashedPaths,
            });
            if (loaded.length > 0) {
              setExtraItems((prev) => {
                const next = { ...prev };
                for (const it of loaded) {
                  next[it.path] = it;
                }
                return next;
              });
            }
          } catch (err) {
            console.error("Failed to hydrate auto-organized items:", err);
          }

          const cfgNow = configRef.current ?? latestCfg;
          const stashedLower = new Set(
            allStashedPaths.map((p) => p.toLowerCase())
          );
          const nextFences = cfgNow.fences.map((f) => ({
            ...f,
            tabs: f.tabs.map((t) => {
              if (t.mapped_path) return t;
              const added = stashedByTab.get(t.id);
              const filtered = t.item_paths.filter(
                (p) => !stashedLower.has(p.toLowerCase())
              );
              if (added && added.length > 0) {
                return { ...t, item_paths: [...filtered, ...added] };
              }
              return { ...t, item_paths: filtered };
            }),
          }));
          const updatedCfg = { ...cfgNow, fences: nextFences };
          persistConfig(updatedCfg);
          await refreshAllFiles(updatedCfg);
        } else if (organizedCount > 0 && configRef.current) {
          await refreshAllFiles(configRef.current);
        }

        if (organizedCount > 0) {
          window.dispatchEvent(new Event("deskbox-refresh-browse"));
        }
      } finally {
        if (isManual) {
          invoke("notify_organize_result", { count: organizedCount }).catch(
            console.error
          );
        }
        setTimeout(() => {
          isDroppingRef.current = false;
        }, 600);
      }
    },
    [persistConfig, refreshAllFiles]
  );

  // Global keyboard shortcuts: Escape to clear selection, Ctrl+C/X/V for file clipboard
  useEffect(() => {
    const onKeyDown = async (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || target?.isContentEditable) {
        return;
      }

      if (e.key === "Escape") {
        if (selection) setSelection(null);
        return;
      }

      if (
        e.code === "Space" &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !quickLook &&
        !modalFenceId &&
        selection &&
        selection.paths.length > 0
      ) {
        e.preventDefault();
        const latestCfg = configRef.current;
        const targetPath = selection.paths[0];
        if (!latestCfg || !targetPath) return;
        const fence = latestCfg.fences.find((f) => f.id === selection.fenceId);
        const tab =
          fence?.tabs.find((t) => t.id === fence.active_tab_id) ??
          fence?.tabs[0];
        let refList: QuickLookItemRef[] = [];
        if (tab) {
          if (tab.mapped_path) {
            const list = mappedItems[tab.id] ?? [];
            refList = list.map((it) => ({ name: it.name, path: it.path }));
          } else {
            refList = tab.item_paths.map((p) => {
              const found =
                desktopItems.find((d) => d.path === p) ?? extraItems[p];
              const fallbackName = p.split(/[\\/]/).pop() || p;
              return { name: found?.name ?? fallbackName, path: p };
            });
          }
        }
        let idx = refList.findIndex(
          (r) => r.path.toLowerCase() === targetPath.toLowerCase()
        );
        if (idx < 0) {
          const fallbackName = targetPath.split(/[\\/]/).pop() || targetPath;
          refList = [{ name: fallbackName, path: targetPath }];
          idx = 0;
        }
        invoke("open_quicklook_window", {
          items: refList,
          index: idx,
          theme: resolvedTheme,
        }).catch(() => setQuickLook({ items: refList, index: idx }));
        return;
      }

      if (e.key === "Delete" && selection && selection.paths.length > 0) {
        e.preventDefault();
        const delPaths = [...selection.paths];
        isDroppingRef.current = true;
        try {
          const deletedSet = new Set<string>();
          for (const delPath of delPaths) {
            try {
              await invoke("delete_file_to_recycle_bin", { path: delPath });
              deletedSet.add(delPath.toLowerCase());
            } catch (err) {
              console.error("Failed to delete item:", delPath, err);
            }
          }
          setSelection(null);
          const currentCfg = configRef.current;
          if (currentCfg && deletedSet.size > 0) {
            let removedFromTab = false;
            const nextFences = currentCfg.fences.map((f) => ({
              ...f,
              tabs: f.tabs.map((t) => {
                if (t.mapped_path) return t;
                const filtered = t.item_paths.filter(
                  (p) => !deletedSet.has(p.toLowerCase())
                );
                if (filtered.length !== t.item_paths.length) {
                  removedFromTab = true;
                }
                return { ...t, item_paths: filtered };
              }),
            }));
            if (removedFromTab) {
              const updatedCfg = { ...currentCfg, fences: nextFences };
              persistConfig(updatedCfg);
              await refreshAllFiles(updatedCfg);
            } else {
              await refreshAllFiles(currentCfg);
            }
          }
          window.dispatchEvent(new Event("deskbox-refresh-browse"));
        } catch (err) {
          console.error("Failed to delete selected items:", err);
        } finally {
          setTimeout(() => {
            isDroppingRef.current = false;
          }, 500);
        }
        return;
      }

      const isMod = e.ctrlKey || e.metaKey;
      if (!isMod) return;
      const key = e.key.toLowerCase();

      if ((key === "c" || key === "x") && selection && selection.paths.length > 0) {
        e.preventDefault();
        invoke("copy_paths_to_clipboard", {
          paths: selection.paths,
          cut: key === "x",
        }).catch(console.error);
        return;
      }

      if (key === "v") {
        const latestCfg = configRef.current;
        if (!latestCfg || latestCfg.fences_hidden) return;
        const targetFenceId = selection?.fenceId ?? activeFenceId;
        if (!targetFenceId) return;
        const targetFence = latestCfg.fences.find((f) => f.id === targetFenceId);
        if (!targetFence) return;
        const activeTab =
          targetFence.tabs.find((t) => t.id === targetFence.active_tab_id) ??
          targetFence.tabs[0];
        if (!activeTab) return;

        e.preventDefault();
        const cardEl = document.querySelector<HTMLElement>(
          `[data-fence-id="${targetFence.id}"]`
        );
        const targetFolderPath =
          cardEl?.dataset.dropFolderPath || activeTab.mapped_path || null;

        isDroppingRef.current = true;
        try {
          const [pastedPaths, isCut, movedSources] = await invoke<
            [string[], boolean, string[]]
          >("paste_files_from_clipboard", {
            targetDir: targetFolderPath,
            fenceFolder: targetFolderPath
              ? null
              : activeTab.vault_folder ?? targetFence.vault_folder ?? null,
          });
          if (pastedPaths.length === 0) return;

          const movedLower = new Set(movedSources.map((p) => p.toLowerCase()));
          const pastedLower = new Set(pastedPaths.map((p) => p.toLowerCase()));

          if (!targetFolderPath) {
            try {
              const loaded = await invoke<DesktopItem[]>("get_items_by_paths", {
                paths: pastedPaths,
              });
              if (loaded.length > 0) {
                setExtraItems((prev) => {
                  const next = { ...prev };
                  for (const it of loaded) {
                    next[it.path] = it;
                  }
                  return next;
                });
              }
            } catch (err) {
              console.error("Failed to load pasted item metadata:", err);
            }
          }

          const currentCfg = configRef.current ?? latestCfg;
          const needsConfigUpdate =
            !targetFolderPath || (isCut && movedLower.size > 0);
          if (needsConfigUpdate) {
            const nextFences = currentCfg.fences.map((f) => ({
              ...f,
              tabs: f.tabs.map((t) => {
                if (t.mapped_path) return t;
                const filtered = t.item_paths.filter((p) => {
                  const low = p.toLowerCase();
                  if (isCut && movedLower.has(low)) return false;
                  if (!targetFolderPath && pastedLower.has(low)) return false;
                  return true;
                });
                if (
                  !targetFolderPath &&
                  f.id === targetFence.id &&
                  t.id === activeTab.id
                ) {
                  return {
                    ...t,
                    item_paths: [...filtered, ...pastedPaths],
                  };
                }
                return { ...t, item_paths: filtered };
              }),
            }));
            const updatedCfg = { ...currentCfg, fences: nextFences };
            persistConfig(updatedCfg);
            await refreshAllFiles(updatedCfg);
          } else {
            await refreshAllFiles(currentCfg);
          }
          if (pastedPaths.length > 0) {
            setSelection({
              fenceId: targetFence.id,
              paths: pastedPaths,
              anchorPath: pastedPaths[0],
            });
          }
          window.dispatchEvent(new Event("deskbox-refresh-browse"));
        } catch (err) {
          console.error("Failed to paste files from clipboard:", err);
        } finally {
          setTimeout(() => {
            isDroppingRef.current = false;
          }, 600);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selection, activeFenceId, persistConfig, refreshAllFiles]);

  // Initial load: ensure each fence has its dedicated vault folder and migrate legacy flat items
  useEffect(() => {
    invoke<AppConfig>("sync_fence_vault_dirs")
      .catch(() => invoke<AppConfig>("load_app_config"))
      .then((cfg) => {
        setConfig(cfg);
        configRef.current = cfg;
        refreshAllFiles(cfg);
      });
  }, [refreshAllFiles]);

  const handlePopoverOpenChange = useCallback(
    (fenceId: string, open: boolean) => {
      setOpenPopoverFenceId((prev) => {
        if (open) return fenceId;
        return prev === fenceId ? null : prev;
      });
    },
    []
  );

  // Close context menus on global click / escape & keep mouse events active while dragging or menu open
  useEffect(() => {
    invoke("set_modal_open", {
      open: Boolean(
        contextMenu ||
          fenceMenu ||
          tabMenu ||
          bodyMenu ||
          pointerDrag ||
          tabDrag ||
          openPopoverFenceId ||
          modalFenceId ||
          quickLook
      ),
      elevate: false,
    }).catch(console.error);
    if (!contextMenu && !fenceMenu && !tabMenu && !bodyMenu) return;

    const close = () => {
      setContextMenu(null);
      setFenceMenu(null);
      setTabMenu(null);
      setBodyMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [
    contextMenu,
    fenceMenu,
    tabMenu,
    bodyMenu,
    pointerDrag,
    tabDrag,
    openPopoverFenceId,
    modalFenceId,
    quickLook,
  ]);

  // Listen to native OS file drag-and-drop onto desktop fences
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;

    const findFenceAtPoint = (physX: number, physY: number): Fence | null => {
      const cfg = configRef.current;
      if (!cfg || cfg.fences_hidden) return null;
      const dpr = window.devicePixelRatio || 1;
      const bounds = overlayBoundsRef.current;
      const lx = physX / dpr + bounds.origin_x;
      const ly = physY / dpr + bounds.origin_y;
      for (let i = cfg.fences.length - 1; i >= 0; i--) {
        const f = cfg.fences[i];
        const scale = getFenceRenderScale(
          f,
          bounds.monitors,
          bounds.window_scale
        );
        const w = f.width * scale;
        const h = (f.collapsed ? 40 : f.height) * scale;
        if (lx >= f.x && lx <= f.x + w && ly >= f.y && ly <= f.y + h) {
          return f;
        }
      }
      return null;
    };

    getCurrentWebview()
      .onDragDropEvent(async (event) => {
        if (cancelled) return;
        const payload = event.payload;
        if (payload.type === "over" || payload.type === "enter") {
          const target = findFenceAtPoint(payload.position.x, payload.position.y);
          if (!target) {
            setExternalHover((prev) => (prev === null ? prev : null));
          } else {
            const dpr = window.devicePixelRatio || 1;
            const hoverEls = document.elementsFromPoint(
              payload.position.x / dpr,
              payload.position.y / dpr
            );
            let dirPath: string | null = null;
            let dirName: string | null = null;
            for (const el of hoverEls) {
              if (el instanceof HTMLElement && el.dataset.dropItemDirPath) {
                dirPath = el.dataset.dropItemDirPath;
                dirName = el.dataset.dropItemDirName ?? null;
                break;
              }
            }
            setExternalHover((prev) =>
              prev &&
              prev.fenceId === target.id &&
              prev.dirPath === dirPath &&
              prev.dirName === dirName
                ? prev
                : { fenceId: target.id, dirPath, dirName }
            );
          }
        } else if (payload.type === "leave") {
          setExternalHover(null);
        } else if (payload.type === "drop") {
          setExternalHover(null);
          if (isDroppingRef.current) return;

          const target = findFenceAtPoint(payload.position.x, payload.position.y);
          const cfg = configRef.current;
          if (!target || !cfg || payload.paths.length === 0) return;

          const activeTab =
            target.tabs.find((t) => t.id === target.active_tab_id) ??
            target.tabs[0];
          if (!activeTab) return;

          const dpr = window.devicePixelRatio || 1;
          const dropEls = document.elementsFromPoint(
            payload.position.x / dpr,
            payload.position.y / dpr
          );
          let hoveredItemDirPath: string | null = null;
          for (const el of dropEls) {
            if (el instanceof HTMLElement && el.dataset.dropItemDirPath) {
              hoveredItemDirPath = el.dataset.dropItemDirPath;
              break;
            }
          }

          const cardEl = document.querySelector<HTMLElement>(
            `[data-fence-id="${target.id}"]`
          );
          const targetFolderPath =
            hoveredItemDirPath ||
            cardEl?.dataset.dropFolderPath ||
            activeTab.mapped_path ||
            null;

          isDroppingRef.current = true;
          try {
            // Deduplicate incoming paths case-insensitively
            const uniqueRawPaths: string[] = [];
            const seenRaw = new Set<string>();
            for (const p of payload.paths) {
              const key = p.toLowerCase();
              if (!seenRaw.has(key)) {
                seenRaw.add(key);
                uniqueRawPaths.push(p);
              }
            }

            // If dropping onto a mapped folder or drilled-down subfolder, move files directly into that directory
            if (targetFolderPath) {
              for (const rawPath of uniqueRawPaths) {
                try {
                  await invoke<string>("move_item_to_folder", {
                    path: rawPath,
                    targetDir: targetFolderPath,
                  });
                } catch (err) {
                  console.error("Failed to move dropped item into folder:", err);
                }
              }
              if (configRef.current) {
                await refreshAllFiles(configRef.current);
              }
              window.dispatchEvent(new Event("deskbox-refresh-browse"));
              return;
            }

            // Ensure target tab has a dedicated vault folder
            let targetVaultFolder = activeTab.vault_folder ?? null;
            if (!targetVaultFolder) {
              try {
                targetVaultFolder = await invoke<string>(
                  "ensure_fence_vault_dir",
                  {
                    fenceId: activeTab.id,
                    fenceTitle: activeTab.title || target.id,
                    existingFolder: null,
                  }
                );
              } catch (err) {
                console.error("Failed to ensure tab vault dir:", err);
              }
            }

            // Stash user Desktop files into vault in parallel; skip any path that fails (e.g. already moved)
            const stashResults = await Promise.all(
              uniqueRawPaths.map(async (rawPath) => {
                restoredIgnoreSet.current.delete(rawPath.toLowerCase());
                try {
                  return await invoke<string>("stash_desktop_file", {
                    path: rawPath,
                    fenceFolder: targetVaultFolder,
                  });
                } catch {
                  return null;
                }
              })
            );

            const stashedPaths = stashResults.filter((p): p is string => Boolean(p));
            if (stashedPaths.length === 0) return;

            const stashedLower = new Set(stashedPaths.map((p) => p.toLowerCase()));

            // Load icons/metadata for dropped/stashed files immediately
            try {
              const loaded = await invoke<DesktopItem[]>("get_items_by_paths", {
                paths: stashedPaths,
              });
              setExtraItems((prev) => {
                const next = { ...prev };
                for (const item of loaded) {
                  next[item.path] = item;
                }
                return next;
              });
            } catch (err) {
              console.error("Failed to load dropped items:", err);
            }

            const latestCfg = configRef.current ?? cfg;
            const nextFences = latestCfg.fences.map((f) => ({
              ...f,
              tabs: f.tabs.map((t) => {
                if (t.mapped_path) return t;
                const filtered = t.item_paths.filter(
                  (p) => !stashedLower.has(p.toLowerCase()) && !seenRaw.has(p.toLowerCase())
                );
                if (f.id === target.id && t.id === activeTab.id) {
                  return {
                    ...t,
                    vault_folder: targetVaultFolder ?? t.vault_folder,
                    item_paths: [...filtered, ...stashedPaths],
                  };
                }
                return { ...t, item_paths: filtered };
              }),
            }));

            persistConfig({ ...latestCfg, fences: nextFences });
          } finally {
            setTimeout(() => {
              isDroppingRef.current = false;
            }, 600);
          }
        }
      })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlisten = fn;
        }
      });

    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, [persistConfig]);

  // Listen to config updates from Settings window, FS changes, and double-click desktop toggle
  useEffect(() => {
    const unlistenCfg = listen<AppConfig>("config-updated", (event) => {
      const prevArrow = configRef.current?.show_shortcut_arrow ?? true;
      const prevThumb = configRef.current?.show_media_thumbnails ?? true;
      const nextCfg = event.payload;
      const nextArrow = nextCfg.show_shortcut_arrow ?? true;
      const nextThumb = nextCfg.show_media_thumbnails ?? true;
      setConfig(nextCfg);
      configRef.current = nextCfg;

      if (prevArrow !== nextArrow || prevThumb !== nextThumb) {
        refreshAllFiles(nextCfg);
        return;
      }

      (async () => {
        const mappedEntries: Record<string, DesktopItem[]> = {};
        for (const fence of nextCfg.fences) {
          for (const tab of fence.tabs) {
            if (tab.mapped_path) {
              try {
                mappedEntries[tab.id] = await invoke<DesktopItem[]>(
                  "get_mapped_folder_items",
                  { folderPath: tab.mapped_path }
                );
              } catch {
                mappedEntries[tab.id] = [];
              }
            }
          }
        }
        setMappedItems(mappedEntries);
      })();
    });

    const unlistenFs = listen("desktop-fs-changed", () => {
      const latest = configRef.current;
      if (latest && !isDroppingRef.current) {
        refreshAllFiles(latest);
        if (latest.auto_organize && latest.rules.some((r) => r.enabled)) {
          if (autoOrganizeTimerRef.current !== null) {
            window.clearTimeout(autoOrganizeTimerRef.current);
          }
          autoOrganizeTimerRef.current = window.setTimeout(() => {
            autoOrganizeTimerRef.current = null;
            runAutoOrganize(false);
          }, 500);
        }
      }
    });

    const unlistenOrganize = listen("trigger-organize", () => {
      runAutoOrganize(true);
    });

    const unlistenDesktopClick = listen("desktop-clicked", () => {
      setSelection(null);
    });

    const onWindowBlur = () => {
      if (!isNativeMenuOpenRef.current) {
        setSelection(null);
      }
    };
    window.addEventListener("blur", onWindowBlur);

    const unlistenDblClick = listen("double-click-desktop-toggle", () => {
      const latest = configRef.current;
      if (!latest || !(latest.double_click_hide_desktop ?? true)) return;
      const nextHidden = !latest.fences_hidden;
      invoke("toggle_native_icons", { visible: !nextHidden }).catch(console.error);
      persistConfig({
        ...latest,
        fences_hidden: nextHidden,
        hide_native_icons: nextHidden,
      });
    });

    const unlistenMoveProgress = listen<FileMoveProgress>(
      "file-move-progress",
      (event) => {
        const p = event.payload;
        if (moveProgressTimerRef.current !== null) {
          window.clearTimeout(moveProgressTimerRef.current);
          moveProgressTimerRef.current = null;
        }
        setMoveProgress(p);
        if (p.done) {
          moveProgressTimerRef.current = window.setTimeout(() => {
            setMoveProgress(null);
            moveProgressTimerRef.current = null;
          }, 700);
        }
      }
    );

    const unlistenFocusFence = listen<{
      fence_id: string;
      tab_id?: string | null;
    }>("focus-fence", (event) => {
      const { fence_id, tab_id } = event.payload;
      const latest = configRef.current;
      if (!latest) return;
      const target = latest.fences.find((f) => f.id === fence_id);
      if (!target) return;

      const needsUpdate =
        latest.fences_hidden ||
        target.hidden ||
        target.collapsed ||
        (tab_id && target.active_tab_id !== tab_id);

      if (needsUpdate) {
        const nextFences = latest.fences.map((f) =>
          f.id === fence_id
            ? {
                ...f,
                hidden: false,
                collapsed: false,
                active_tab_id: tab_id || f.active_tab_id,
              }
            : f
        );
        persistConfig({
          ...latest,
          fences_hidden: false,
          fences: nextFences,
        });
      }

      setActiveFenceId(fence_id);
      setHighlightedFenceId(fence_id);
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
      highlightTimerRef.current = window.setTimeout(() => {
        setHighlightedFenceId(null);
        highlightTimerRef.current = null;
      }, 2200);
    });

    return () => {
      unlistenCfg.then((u) => u());
      unlistenFs.then((u) => u());
      unlistenOrganize.then((u) => u());
      unlistenDesktopClick.then((u) => u());
      unlistenDblClick.then((u) => u());
      unlistenMoveProgress.then((u) => u());
      unlistenFocusFence.then((u) => u());
      window.removeEventListener("blur", onWindowBlur);
      if (moveProgressTimerRef.current !== null) {
        window.clearTimeout(moveProgressTimerRef.current);
      }
      if (autoOrganizeTimerRef.current !== null) {
        window.clearTimeout(autoOrganizeTimerRef.current);
      }
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
      if (layoutToastTimerRef.current !== null) {
        window.clearTimeout(layoutToastTimerRef.current);
      }
    };
  }, [persistConfig, refreshAllFiles, runAutoOrganize]);

  // Track overlay viewport & multi-monitor layout changes (e.g. DPI, resolution, monitor plug/unplug)
  useEffect(() => {
    let cancelled = false;

    const handleBoundsUpdate = (bounds: OverlayBounds) => {
      if (cancelled || bounds.width <= 0 || bounds.height <= 0) return;
      setOverlayBounds(bounds);

      const nextTopo = computeDisplayTopology(bounds);
      const prevTopo = lastTopologyRef.current;
      lastTopologyRef.current = nextTopo;

      const latest = configRef.current;
      if (!latest || latest.fences.length === 0) return;

      if (!prevTopo) {
        // First valid bounds after startup: ensure current topology is recorded if missing
        const exists = (latest.display_layouts ?? []).some(
          (p) => p.fingerprint === nextTopo.fingerprint
        );
        if (!exists && (latest.auto_switch_display_layout ?? true)) {
          const updatedProfiles = upsertDisplayLayoutProfile(
            latest.display_layouts,
            nextTopo.fingerprint,
            nextTopo.label,
            latest.fences
          );
          persistConfig({ ...latest, display_layouts: updatedProfiles });
        }
        return;
      }

      if (prevTopo.fingerprint !== nextTopo.fingerprint) {
        if (latest.auto_switch_display_layout === false) return;

        // 1. Save outgoing topology layout before switching
        const profilesWithOld = upsertDisplayLayoutProfile(
          latest.display_layouts,
          prevTopo.fingerprint,
          prevTopo.label,
          latest.fences
        );

        // 2. Restore saved layout for the incoming topology if available
        const savedProfile = profilesWithOld.find(
          (p) => p.fingerprint === nextTopo.fingerprint
        );
        if (savedProfile) {
          const restoredFences = applyDisplayLayoutProfile(
            latest.fences,
            savedProfile,
            bounds
          );
          persistConfig({
            ...latest,
            fences: restoredFences,
            display_layouts: profilesWithOld,
          });
          setLayoutToast(`已自动切换至「${nextTopo.label}」桌面布局`);
          if (layoutToastTimerRef.current !== null) {
            window.clearTimeout(layoutToastTimerRef.current);
          }
          layoutToastTimerRef.current = window.setTimeout(() => {
            setLayoutToast(null);
            layoutToastTimerRef.current = null;
          }, 2800);
        } else {
          // Record the new topology so future switches remember it
          const profilesWithNew = upsertDisplayLayoutProfile(
            profilesWithOld,
            nextTopo.fingerprint,
            nextTopo.label,
            latest.fences
          );
          persistConfig({ ...latest, display_layouts: profilesWithNew });
        }
      }
    };

    const syncOverlayBounds = () => {
      invoke<OverlayBounds>("get_overlay_bounds")
        .then((bounds) => handleBoundsUpdate(bounds))
        .catch(() => {});
    };

    const handleResize = () => {
      setOverlayBounds((prev) => ({
        ...prev,
        width: window.innerWidth,
        height: window.innerHeight,
      }));
      syncOverlayBounds();
    };
    window.addEventListener("resize", handleResize);
    syncOverlayBounds();

    const unlistenPromise = listen<OverlayBounds>(
      "overlay-bounds-changed",
      (event) => {
        if (event.payload) {
          handleBoundsUpdate(event.payload);
        }
      }
    );

    return () => {
      cancelled = true;
      window.removeEventListener("resize", handleResize);
      unlistenPromise.then((fn) => fn()).catch(() => {});
    };
  }, [persistConfig]);

  // Ensure every fence stays within the visible monitor work areas visually
  // without overwriting persisted coordinates during transient startup sizing or monitor disconnect
  const visibleFences = useMemo(() => {
    if (!config) return [];
    return config.fences
      .filter((f) => !f.hidden)
      .map((f) =>
        clampFenceToViewport(
          f,
          overlayBounds.width,
          overlayBounds.height,
          overlayBounds.monitors,
          overlayBounds.window_scale
        )
      );
  }, [config, overlayBounds]);

  // Sync clickable hit-test regions to Rust (in overlay-local logical coordinates)
  useEffect(() => {
    if (!config) return;
    const rects: HitRect[] = [];

    if (!config.fences_hidden) {
      for (const f of visibleFences) {
        const scale = getFenceRenderScale(
          f,
          overlayBounds.monitors,
          overlayBounds.window_scale
        );
        rects.push({
          x: f.x - overlayBounds.origin_x,
          y: f.y - overlayBounds.origin_y,
          width: f.width * scale,
          height: (f.collapsed ? 40 : f.height) * scale,
        });
      }
    }

    invoke("update_hit_rects", { rects }).catch(console.error);
  }, [config, visibleFences, overlayBounds]);

  const itemMap = useMemo(() => {
    const map = new Map<string, DesktopItem>();
    for (const item of desktopItems) {
      map.set(item.path, item);
    }
    for (const [p, item] of Object.entries(extraItems)) {
      if (!map.has(p)) {
        map.set(p, item);
      }
    }
    return map;
  }, [desktopItems, extraItems]);

  const handleRenameItem = useCallback(
    async (
      item: DesktopItem,
      newName: string,
      fenceId: string,
      tab: FenceTab,
      isSubfolder: boolean
    ): Promise<string | null> => {
      isDroppingRef.current = true;
      try {
        const newPath = await invoke<string>("rename_item", {
          path: item.path,
          newName,
        });

        if (isSubfolder) {
          setSelection({ fenceId, paths: [newPath], anchorPath: newPath });
          return newPath;
        }

        if (tab.mapped_path) {
          setSelection({ fenceId, paths: [newPath], anchorPath: newPath });
          if (configRef.current) {
            await refreshAllFiles(configRef.current);
          }
          return newPath;
        }

        // Regular fence item: update item metadata cache & persisted item_paths
        try {
          const loaded = await invoke<DesktopItem[]>("get_items_by_paths", {
            paths: [newPath],
          });
          if (loaded.length > 0) {
            setExtraItems((prev) => {
              const next = { ...prev };
              delete next[item.path];
              next[newPath] = loaded[0];
              return next;
            });
          }
        } catch (err) {
          console.error("Failed to reload renamed item:", err);
        }

        const latestCfg = configRef.current;
        if (latestCfg) {
          const oldLower = item.path.toLowerCase();
          const nextFences = latestCfg.fences.map((f) => ({
            ...f,
            tabs: f.tabs.map((t) =>
              t.mapped_path
                ? t
                : {
                    ...t,
                    item_paths: t.item_paths.map((p) =>
                      p.toLowerCase() === oldLower ? newPath : p
                    ),
                  }
            ),
          }));
          persistConfig({ ...latestCfg, fences: nextFences });
        }

        setSelection({ fenceId, paths: [newPath], anchorPath: newPath });
        return newPath;
      } finally {
        setTimeout(() => {
          isDroppingRef.current = false;
        }, 500);
      }
    },
    [persistConfig, refreshAllFiles]
  );

  const handleCreateNewInBody = useCallback(
    async (isDir: boolean, baseName: string) => {
      if (!bodyMenu) return;
      const { fenceId, tab, folderPath } = bodyMenu;
      setBodyMenu(null);
      isDroppingRef.current = true;
      try {
        const targetFence = configRef.current?.fences.find(
          (f) => f.id === fenceId
        );
        const targetTabObj =
          targetFence?.tabs.find((t) => t.id === tab.id) ?? tab;
        let targetVaultFolder = !folderPath
          ? targetTabObj.vault_folder ?? null
          : null;
        if (!folderPath && !targetVaultFolder) {
          targetVaultFolder = await invoke<string>("ensure_fence_vault_dir", {
            fenceId: targetTabObj.id,
            fenceTitle: targetTabObj.title || fenceId,
            existingFolder: null,
          }).catch(() => null);
        }

        const createdPath = await invoke<string>("create_new_entry", {
          targetDir: folderPath,
          isDir,
          baseName,
          fenceFolder: targetVaultFolder,
        });

        if (!folderPath) {
          try {
            const loaded = await invoke<DesktopItem[]>("get_items_by_paths", {
              paths: [createdPath],
            });
            if (loaded.length > 0) {
              setExtraItems((prev) => ({ ...prev, [createdPath]: loaded[0] }));
            }
          } catch (err) {
            console.error("Failed to load newly created item metadata:", err);
          }

          const latestCfg = configRef.current;
          if (latestCfg) {
            const nextFences = latestCfg.fences.map((f) =>
              f.id !== fenceId
                ? f
                : {
                    ...f,
                    tabs: f.tabs.map((t) =>
                      t.id !== tab.id || t.mapped_path
                        ? t
                        : {
                            ...t,
                            vault_folder: targetVaultFolder ?? t.vault_folder,
                            item_paths: [...t.item_paths, createdPath],
                          }
                    ),
                  }
            );
            const updatedCfg = { ...latestCfg, fences: nextFences };
            persistConfig(updatedCfg);
            await refreshAllFiles(updatedCfg);
          }
        } else if (configRef.current) {
          await refreshAllFiles(configRef.current);
        }

        window.dispatchEvent(new Event("deskbox-refresh-browse"));
        setSelection({ fenceId, paths: [createdPath], anchorPath: createdPath });
        setPendingRenamePath(createdPath);
      } catch (err) {
        console.error("Failed to create new entry:", err);
      } finally {
        setTimeout(() => {
          isDroppingRef.current = false;
        }, 500);
      }
    },
    [bodyMenu, persistConfig, refreshAllFiles]
  );

  const handlePasteInBody = useCallback(async () => {
    if (!bodyMenu) return;
    const { fenceId, tab, folderPath } = bodyMenu;
    setBodyMenu(null);
    isDroppingRef.current = true;
    try {
      const targetFence = configRef.current?.fences.find(
        (f) => f.id === fenceId
      );
      const targetTabObj =
        targetFence?.tabs.find((t) => t.id === tab.id) ?? tab;
      let targetVaultFolder = !folderPath
        ? targetTabObj.vault_folder ?? null
        : null;
      if (!folderPath && !targetVaultFolder) {
        targetVaultFolder = await invoke<string>("ensure_fence_vault_dir", {
          fenceId: targetTabObj.id,
          fenceTitle: targetTabObj.title || fenceId,
          existingFolder: null,
        }).catch(() => null);
      }

      const [pastedPaths, isCut, movedSources] = await invoke<
        [string[], boolean, string[]]
      >("paste_files_from_clipboard", {
        targetDir: folderPath,
        fenceFolder: targetVaultFolder,
      });
      if (pastedPaths.length === 0) return;

      const movedLower = new Set(movedSources.map((p) => p.toLowerCase()));
      const pastedLower = new Set(pastedPaths.map((p) => p.toLowerCase()));

      if (!folderPath) {
        try {
          const loaded = await invoke<DesktopItem[]>("get_items_by_paths", {
            paths: pastedPaths,
          });
          if (loaded.length > 0) {
            setExtraItems((prev) => {
              const next = { ...prev };
              for (const it of loaded) {
                next[it.path] = it;
              }
              return next;
            });
          }
        } catch (err) {
          console.error("Failed to load pasted item metadata:", err);
        }
      }

      const currentCfg = configRef.current;
      if (currentCfg) {
        const needsConfigUpdate = !folderPath || (isCut && movedLower.size > 0);
        if (needsConfigUpdate) {
          const nextFences = currentCfg.fences.map((f) => ({
            ...f,
            tabs: f.tabs.map((t) => {
              if (t.mapped_path) return t;
              const filtered = t.item_paths.filter((p) => {
                const low = p.toLowerCase();
                if (isCut && movedLower.has(low)) return false;
                if (!folderPath && pastedLower.has(low)) return false;
                return true;
              });
              if (!folderPath && f.id === fenceId && t.id === tab.id) {
                return { ...t, item_paths: [...filtered, ...pastedPaths] };
              }
              return { ...t, item_paths: filtered };
            }),
          }));
          const updatedCfg = { ...currentCfg, fences: nextFences };
          persistConfig(updatedCfg);
          await refreshAllFiles(updatedCfg);
        } else {
          await refreshAllFiles(currentCfg);
        }
      }
      if (pastedPaths.length > 0) {
        setSelection({
          fenceId,
          paths: pastedPaths,
          anchorPath: pastedPaths[0],
        });
      }
      window.dispatchEvent(new Event("deskbox-refresh-browse"));
    } catch (err) {
      console.error("Failed to paste files from context menu:", err);
    } finally {
      setTimeout(() => {
        isDroppingRef.current = false;
      }, 600);
    }
  }, [bodyMenu, persistConfig, refreshAllFiles]);

  const openFenceCurrentFolder = useCallback(
    async (
      fenceId: string,
      explicitFolderPath: string | null = null,
      explicitTabId: string | null = null
    ) => {
      const latestCfg = configRef.current;
      const fence = latestCfg?.fences.find((f) => f.id === fenceId);
      const targetTab = fence
        ? (explicitTabId
            ? fence.tabs.find((t) => t.id === explicitTabId)
            : null) ??
          fence.tabs.find((t) => t.id === fence.active_tab_id) ??
          fence.tabs[0]
        : null;

      let folderPath = explicitFolderPath;
      if (!folderPath && fence && targetTab) {
        if (explicitTabId) {
          folderPath = targetTab.mapped_path || null;
        } else {
          const cardEl = document.querySelector<HTMLElement>(
            `[data-fence-id="${fence.id}"]`
          );
          folderPath =
            cardEl?.dataset.dropFolderPath || targetTab.mapped_path || null;
        }
      }

      if (folderPath) {
        invoke("open_item", { path: folderPath }).catch(console.error);
        return;
      }

      if (!fence || !targetTab) return;
      try {
        const [folderName] = await invoke<[string, string]>(
          "open_fence_vault_dir",
          {
            fenceId: targetTab.id,
            fenceTitle: targetTab.title || fence.id,
            existingFolder: targetTab.vault_folder ?? null,
          }
        );
        if (latestCfg && targetTab.vault_folder !== folderName) {
          const nextFences = latestCfg.fences.map((f) =>
            f.id !== fence.id
              ? f
              : {
                  ...f,
                  tabs: f.tabs.map((t) =>
                    t.id === targetTab.id
                      ? { ...t, vault_folder: folderName }
                      : t
                  ),
                }
          );
          persistConfig({ ...latestCfg, fences: nextFences });
        }
      } catch (err) {
        console.error("Failed to open current tab vault folder:", err);
      }
    },
    [persistConfig]
  );

  const handleOpenCurrentFolderInBody = useCallback(async () => {
    if (!bodyMenu) return;
    const { fenceId, tab, folderPath } = bodyMenu;
    setBodyMenu(null);
    await openFenceCurrentFolder(fenceId, folderPath, tab.id);
  }, [bodyMenu, openFenceCurrentFolder]);

  const handleRefreshBody = useCallback(async () => {
    setBodyMenu(null);
    if (configRef.current) {
      await refreshAllFiles(configRef.current);
    }
    window.dispatchEvent(new Event("deskbox-refresh-browse"));
  }, [refreshAllFiles]);

  if (!config) return null;

  const handleUpdateFence = (updated: Fence) => {
    const prevFence = config.fences.find((f) => f.id === updated.id);
    const prevTabsById = new Map(
      (prevFence?.tabs ?? []).map((t) => [t.id, t])
    );

    const nextFences = config.fences.map((f) =>
      f.id === updated.id ? updated : f
    );
    let nextDisplayLayouts = config.display_layouts;
    if (
      (config.auto_switch_display_layout ?? true) &&
      overlayBoundsRef.current.width > 0
    ) {
      const topo = computeDisplayTopology(overlayBoundsRef.current);
      lastTopologyRef.current = topo;
      nextDisplayLayouts = upsertDisplayLayoutProfile(
        config.display_layouts,
        topo.fingerprint,
        topo.label,
        nextFences
      );
    }
    persistConfig({
      ...config,
      fences: nextFences,
      display_layouts: nextDisplayLayouts,
    });

    // Ensure newly added regular tabs get their own vault folder,
    // and keep any renamed tab's vault folder name in sync
    for (const nextTab of updated.tabs) {
      if (nextTab.mapped_path) continue;
      const prevTab = prevTabsById.get(nextTab.id);
      if (!prevTab && !nextTab.vault_folder) {
        invoke<string>("ensure_fence_vault_dir", {
          fenceId: nextTab.id,
          fenceTitle: nextTab.title || updated.id,
          existingFolder: null,
        })
          .then((folderName) => {
            const latestCfg = configRef.current;
            if (!latestCfg) return;
            const syncedFences = latestCfg.fences.map((f) =>
              f.id !== updated.id
                ? f
                : {
                    ...f,
                    tabs: f.tabs.map((t) =>
                      t.id === nextTab.id
                        ? { ...t, vault_folder: folderName }
                        : t
                    ),
                  }
            );
            persistConfig({ ...latestCfg, fences: syncedFences });
          })
          .catch(console.error);
      } else if (
        prevTab?.vault_folder &&
        prevTab.title !== nextTab.title &&
        nextTab.title.trim()
      ) {
        const oldFolder = prevTab.vault_folder;
        invoke<[string, string, string] | null>("rename_fence_vault_dir", {
          fenceId: nextTab.id,
          oldFolder,
          newTitle: nextTab.title,
        })
          .then((res) => {
            if (!res) return;
            const [newFolder, oldDirPath, newDirPath] = res;
            const oldPrefixLower = oldDirPath.toLowerCase();
            const rewritePath = (p: string) => {
              const pLower = p.toLowerCase();
              if (
                pLower === oldPrefixLower ||
                pLower.startsWith(oldPrefixLower + "\\") ||
                pLower.startsWith(oldPrefixLower + "/")
              ) {
                return newDirPath + p.slice(oldDirPath.length);
              }
              return p;
            };
            const latestCfg = configRef.current;
            if (!latestCfg) return;
            const syncedFences = latestCfg.fences.map((f) =>
              f.id !== updated.id
                ? f
                : {
                    ...f,
                    tabs: f.tabs.map((t) =>
                      t.id !== nextTab.id || t.mapped_path
                        ? t
                        : {
                            ...t,
                            vault_folder: newFolder,
                            item_paths: t.item_paths.map(rewritePath),
                          }
                    ),
                  }
            );
            const syncedCfg = { ...latestCfg, fences: syncedFences };
            persistConfig(syncedCfg);
            refreshAllFiles(syncedCfg);
          })
          .catch(console.error);
      }
    }
  };

  const handleDropItems = async (
    itemPaths: string[],
    targetFenceId: string,
    targetTabId: string
  ) => {
    const latestCfg = configRef.current ?? config;
    const targetFence = latestCfg.fences.find((f) => f.id === targetFenceId);
    const targetTabObj = targetFence?.tabs.find((t) => t.id === targetTabId);
    let targetVaultFolder = targetTabObj?.vault_folder ?? null;
    if (targetTabObj && !targetTabObj.mapped_path && !targetVaultFolder) {
      targetVaultFolder = await invoke<string>("ensure_fence_vault_dir", {
        fenceId: targetTabObj.id,
        fenceTitle: targetTabObj.title || targetFenceId,
        existingFolder: null,
      }).catch(() => null);
    }

    const finalPaths: string[] = [];
    const oldSet = new Set(itemPaths.map((p) => p.toLowerCase()));
    if (targetVaultFolder) {
      isDroppingRef.current = true;
      try {
        for (const p of itemPaths) {
          try {
            const moved = await invoke<string>("move_vault_item_to_fence", {
              path: p,
              fenceFolder: targetVaultFolder,
            });
            finalPaths.push(moved);
          } catch {
            finalPaths.push(p);
          }
        }
        const changedPaths = finalPaths.filter(
          (p, i) => p.toLowerCase() !== itemPaths[i].toLowerCase()
        );
        if (changedPaths.length > 0) {
          const loaded = await invoke<DesktopItem[]>("get_items_by_paths", {
            paths: changedPaths,
          }).catch(() => []);
          if (loaded.length > 0) {
            setExtraItems((prev) => {
              const next = { ...prev };
              for (const it of loaded) next[it.path] = it;
              return next;
            });
          }
        }
      } finally {
        setTimeout(() => {
          isDroppingRef.current = false;
        }, 500);
      }
    } else {
      finalPaths.push(...itemPaths);
    }

    const finalSet = new Set(finalPaths.map((p) => p.toLowerCase()));
    const cfgNow = configRef.current ?? latestCfg;
    const nextFences = cfgNow.fences.map((f) => ({
      ...f,
      tabs: f.tabs.map((t) => {
        if (t.mapped_path) return t;
        const filtered = t.item_paths.filter(
          (p) => !oldSet.has(p.toLowerCase()) && !finalSet.has(p.toLowerCase())
        );
        if (f.id === targetFenceId && t.id === targetTabId) {
          return {
            ...t,
            vault_folder: targetVaultFolder ?? t.vault_folder,
            item_paths: [...filtered, ...finalPaths],
          };
        }
        return { ...t, item_paths: filtered };
      }),
    }));
    persistConfig({ ...cfgNow, fences: nextFences });
  };

  const handleReorderItems = async (
    sourcePaths: string[],
    targetPath: string,
    targetFenceId: string,
    targetTabId: string
  ) => {
    const latestCfg = configRef.current ?? config;
    const targetFence = latestCfg.fences.find((f) => f.id === targetFenceId);
    const targetTabObj = targetFence?.tabs.find((t) => t.id === targetTabId);
    let targetVaultFolder = targetTabObj?.vault_folder ?? null;
    if (targetTabObj && !targetTabObj.mapped_path && !targetVaultFolder) {
      targetVaultFolder = await invoke<string>("ensure_fence_vault_dir", {
        fenceId: targetTabObj.id,
        fenceTitle: targetTabObj.title || targetFenceId,
        existingFolder: null,
      }).catch(() => null);
    }

    const finalPaths: string[] = [];
    const oldSet = new Set(sourcePaths.map((p) => p.toLowerCase()));
    if (targetVaultFolder) {
      isDroppingRef.current = true;
      try {
        for (const p of sourcePaths) {
          try {
            const moved = await invoke<string>("move_vault_item_to_fence", {
              path: p,
              fenceFolder: targetVaultFolder,
            });
            finalPaths.push(moved);
          } catch {
            finalPaths.push(p);
          }
        }
        const changedPaths = finalPaths.filter(
          (p, i) => p.toLowerCase() !== sourcePaths[i].toLowerCase()
        );
        if (changedPaths.length > 0) {
          const loaded = await invoke<DesktopItem[]>("get_items_by_paths", {
            paths: changedPaths,
          }).catch(() => []);
          if (loaded.length > 0) {
            setExtraItems((prev) => {
              const next = { ...prev };
              for (const it of loaded) next[it.path] = it;
              return next;
            });
          }
        }
      } finally {
        setTimeout(() => {
          isDroppingRef.current = false;
        }, 500);
      }
    } else {
      finalPaths.push(...sourcePaths);
    }

    const finalSet = new Set(finalPaths.map((p) => p.toLowerCase()));
    const cfgNow = configRef.current ?? latestCfg;
    const nextFences = cfgNow.fences.map((f) => ({
      ...f,
      tabs: f.tabs.map((t) => {
        if (t.mapped_path) return t;
        const withoutSource = t.item_paths.filter(
          (p) => !oldSet.has(p.toLowerCase()) && !finalSet.has(p.toLowerCase())
        );
        if (f.id === targetFenceId && t.id === targetTabId) {
          const targetIdx = withoutSource.indexOf(targetPath);
          if (targetIdx >= 0) {
            withoutSource.splice(targetIdx, 0, ...finalPaths);
          } else {
            withoutSource.push(...finalPaths);
          }
          return {
            ...t,
            vault_folder: targetVaultFolder ?? t.vault_folder,
            item_paths: withoutSource,
          };
        }
        return { ...t, item_paths: withoutSource };
      }),
    }));
    persistConfig({ ...cfgNow, fences: nextFences });
  };

  const handleStartPointerDrag = (
    e: React.MouseEvent,
    item: DesktopItem,
    dragItems: DesktopItem[],
    sourceFenceId: string,
    sourceTabId: string,
    fromFolder = false
  ) => {
    const itemsToDrag = dragItems.length > 0 ? dragItems : [item];
    const dragPaths = itemsToDrag.map((it) => it.path);
    const dragPathSetLower = new Set(dragPaths.map((p) => p.toLowerCase()));
    const startX = e.clientX;
    const startY = e.clientY;
    let started = false;

    // Immediately lock overlay cursor capture on mousedown so fast drags across a fence border
    // never lose mousemove events before handoff to Windows native OLE drag.
    invoke("set_modal_open", { open: true }).catch(console.error);

    const inspectPoint = (cx: number, cy: number) => {
      const els = document.elementsFromPoint(cx, cy);
      let hoverItemPath: string | null = null;
      let hoverItemFenceId: string | null = null;
      let hoverItemTabId: string | null = null;
      let hoverItemDirPath: string | null = null;
      let hoverItemDirName: string | null = null;
      let hoverTabId: string | null = null;
      let hoverTabFenceId: string | null = null;
      let hoverTabFolderPath: string | null = null;
      let hoverFenceId: string | null = null;
      let hoverFenceActiveTabId: string | null = null;
      let hoverFenceFolderPath: string | null = null;

      for (const el of els) {
        if (!(el instanceof HTMLElement)) continue;
        if (
          !hoverItemDirPath &&
          el.dataset.dropItemDirPath &&
          !dragPathSetLower.has(el.dataset.dropItemDirPath.toLowerCase())
        ) {
          // For reorderable fence items, only the center zone triggers "move into folder";
          // outer edges fall through to normal drag reordering!
          const isReorderableTarget = Boolean(el.dataset.itemPath) && !fromFolder;
          let inMoveZone = true;
          if (isReorderableTarget) {
            const rect = el.getBoundingClientRect();
            if (el.dataset.itemLayout === "list" && rect.height > 0) {
              const ry = (cy - rect.top) / rect.height;
              inMoveZone = ry >= 0.28 && ry <= 0.72;
            } else if (rect.width > 0) {
              const rx = (cx - rect.left) / rect.width;
              inMoveZone = rx >= 0.25 && rx <= 0.75;
            }
          }
          if (inMoveZone) {
            hoverItemDirPath = el.dataset.dropItemDirPath;
            hoverItemDirName = el.dataset.dropItemDirName ?? null;
            if (!hoverItemPath) {
              hoverItemPath = hoverItemDirPath;
            }
          }
        }
        if (!hoverItemPath && el.dataset.itemPath) {
          hoverItemPath = el.dataset.itemPath;
          hoverItemFenceId = el.dataset.itemFenceId ?? null;
          hoverItemTabId = el.dataset.itemTabId ?? null;
        }
        if (!hoverTabId && el.dataset.dropTabId) {
          hoverTabId = el.dataset.dropTabId;
          hoverTabFenceId = el.dataset.dropFenceId ?? null;
          hoverTabFolderPath = el.dataset.dropTabFolderPath ?? null;
        }
        if (
          !hoverFenceId &&
          el.dataset.dropFenceId &&
          (el.dataset.dropActiveTabId || el.dataset.dropFolderPath)
        ) {
          hoverFenceId = el.dataset.dropFenceId;
          hoverFenceActiveTabId = el.dataset.dropActiveTabId ?? null;
          hoverFenceFolderPath = el.dataset.dropFolderPath ?? null;
        }
      }
      const hoverFolderPath = hoverItemDirPath
        ? hoverItemDirPath
        : hoverTabId
        ? hoverTabFolderPath
        : hoverItemPath
        ? null
        : hoverFenceFolderPath;
      return {
        hoverItemPath,
        hoverItemFenceId,
        hoverItemTabId,
        hoverTabId,
        hoverTabFenceId,
        hoverFenceId,
        hoverFenceActiveTabId,
        hoverFolderPath,
        hoverDirName: hoverItemDirPath ? hoverItemDirName : null,
      };
    };

    const isPointInsideAnyFence = (
      cx: number,
      cy: number,
      margin = 0
    ): boolean => {
      const cfg = configRef.current;
      if (!cfg) return false;
      const bounds = overlayBoundsRef.current;
      const vx = cx + bounds.origin_x;
      const vy = cy + bounds.origin_y;
      return cfg.fences.some((f) => {
        const scale = getFenceRenderScale(
          f,
          bounds.monitors,
          bounds.window_scale
        );
        const w = f.width * scale;
        const h = (f.collapsed ? 40 : f.height) * scale;
        return (
          vx >= f.x - margin &&
          vx <= f.x + w + margin &&
          vy >= f.y - margin &&
          vy <= f.y + h + margin
        );
      });
    };

    const isNearOtherFence = (
      cx: number,
      cy: number,
      excludeFenceId: string,
      radius: number
    ): boolean => {
      const cfg = configRef.current;
      if (!cfg) return false;
      const bounds = overlayBoundsRef.current;
      const vx = cx + bounds.origin_x;
      const vy = cy + bounds.origin_y;
      return cfg.fences.some((f) => {
        if (f.id === excludeFenceId) return false;
        const scale = getFenceRenderScale(
          f,
          bounds.monitors,
          bounds.window_scale
        );
        const w = f.width * scale;
        const h = (f.collapsed ? 40 : f.height) * scale;
        return (
          vx >= f.x - radius &&
          vx <= f.x + w + radius &&
          vy >= f.y - radius &&
          vy <= f.y + h + radius
        );
      });
    };

    let nativeDragHandedOff = false;

    const cleanupRemovedPaths = async (removedList: string[]) => {
      if (removedList.length === 0) return;
      const removedLower = new Set(removedList.map((p) => p.toLowerCase()));
      const latestCfg = configRef.current;
      if (!latestCfg) return;
      if (!fromFolder) {
        let changed = false;
        const nextFences = latestCfg.fences.map((f) => ({
          ...f,
          tabs: f.tabs.map((t) => {
            if (t.mapped_path) return t;
            const filtered = t.item_paths.filter(
              (p) => !removedLower.has(p.toLowerCase())
            );
            if (filtered.length !== t.item_paths.length) {
              changed = true;
            }
            return { ...t, item_paths: filtered };
          }),
        }));
        if (changed) {
          const updatedCfg = { ...latestCfg, fences: nextFences };
          persistConfig(updatedCfg);
          await refreshAllFiles(updatedCfg);
          return;
        }
      }
      await refreshAllFiles(latestCfg);
    };

    const handoffToNativeDrag = async () => {
      nativeDragHandedOff = true;
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      setPointerDrag(null);
      setSelection(null);
      invoke("set_modal_open", { open: false }).catch(console.error);

      isDroppingRef.current = true;
      try {
        const res = await invoke<{
          outcome: string;
          effect: string;
          removed_paths: string[];
          desktop_paths: string[];
        }>("start_native_file_drag", { paths: dragPaths });

        for (const dp of res.desktop_paths) {
          restoredIgnoreSet.current.add(dp.toLowerCase());
        }

        if (res.removed_paths.length > 0) {
          await cleanupRemovedPaths(res.removed_paths);
          window.dispatchEvent(new Event("deskbox-refresh-browse"));
        } else if (res.outcome === "dropped") {
          if (configRef.current) {
            await refreshAllFiles(configRef.current);
          }
          window.dispatchEvent(new Event("deskbox-refresh-browse"));

          // For large cross-volume Shift+Move, Explorer finishes deleting the source asynchronously
          if (res.effect === "move") {
            window.setTimeout(async () => {
              const gone: string[] = [];
              for (const p of dragPaths) {
                const exists = await invoke<boolean>("path_exists", {
                  path: p,
                }).catch(() => true);
                if (!exists) gone.push(p);
              }
              if (gone.length > 0) {
                await cleanupRemovedPaths(gone);
                window.dispatchEvent(new Event("deskbox-refresh-browse"));
              }
            }, 1800);
          }
        }
      } catch (err) {
        console.error("Native OLE drag failed:", err);
      } finally {
        window.setTimeout(() => {
          isDroppingRef.current = false;
        }, 800);
      }
    };

    const onMouseMove = (ev: MouseEvent) => {
      if (nativeDragHandedOff) return;
      if (!started) {
        const dist = Math.hypot(ev.clientX - startX, ev.clientY - startY);
        if (dist < 6) return;
        started = true;
      }

      // Once the cursor leaves all fences, hand off to Windows native OLE DoDragDrop:
      // - Only 4px outside when heading into open space/other apps (instant, effortless trigger)
      // - 24px buffer when heading toward an adjacent fence so cross-fence drag stays smooth
      if (!isPointInsideAnyFence(ev.clientX, ev.clientY, 0)) {
        const margin = isNearOtherFence(
          ev.clientX,
          ev.clientY,
          sourceFenceId,
          48
        )
          ? 24
          : 4;
        if (!isPointInsideAnyFence(ev.clientX, ev.clientY, margin)) {
          handoffToNativeDrag();
          return;
        }
      }

      const hit = inspectPoint(ev.clientX, ev.clientY);
      const outside = !isPointInsideAnyFence(ev.clientX, ev.clientY);
      setPointerDrag({
        item,
        items: itemsToDrag,
        sourceFenceId,
        sourceTabId,
        x: ev.clientX,
        y: ev.clientY,
        hoverItemPath: hit.hoverItemPath,
        hoverTabId: hit.hoverTabId,
        hoverFenceId: hit.hoverItemPath || hit.hoverTabId ? null : hit.hoverFenceId,
        hoverFolderPath: hit.hoverFolderPath,
        hoverDirName: hit.hoverDirName,
        isOutsideAllFences: outside,
      });
    };

    const onMouseUp = async (ev: MouseEvent) => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);

      if (!started) {
        invoke("set_modal_open", { open: false }).catch(console.error);
        return;
      }
      const hit = inspectPoint(ev.clientX, ev.clientY);
      const outside = !isPointInsideAnyFence(ev.clientX, ev.clientY);
      setPointerDrag(null);

      if (hit.hoverFolderPath) {
        const targetDirLower = hit.hoverFolderPath.toLowerCase();
        isDroppingRef.current = true;
        try {
          const movedSet = new Set<string>();
          for (const dragIt of itemsToDrag) {
            if (dragIt.path.toLowerCase() === targetDirLower) continue;
            try {
              await invoke<string>("move_item_to_folder", {
                path: dragIt.path,
                targetDir: hit.hoverFolderPath,
              });
              movedSet.add(dragIt.path);
            } catch (err) {
              console.error("Failed to move item to folder:", dragIt.path, err);
            }
          }
          setSelection(null);
          const latestCfg = configRef.current;
          if (latestCfg) {
            if (!fromFolder && movedSet.size > 0) {
              const nextFences = latestCfg.fences.map((f) => ({
                ...f,
                tabs: f.tabs.map((t) =>
                  t.mapped_path
                    ? t
                    : {
                        ...t,
                        item_paths: t.item_paths.filter((p) => !movedSet.has(p)),
                      }
                ),
              }));
              const updatedCfg = { ...latestCfg, fences: nextFences };
              persistConfig(updatedCfg);
              await refreshAllFiles(updatedCfg);
            } else {
              await refreshAllFiles(latestCfg);
            }
          }
          window.dispatchEvent(new Event("deskbox-refresh-browse"));
        } catch (err) {
          console.error("Failed to move items to mapped folder:", err);
        } finally {
          setTimeout(() => {
            isDroppingRef.current = false;
          }, 600);
        }
      } else if (
        fromFolder &&
        ((hit.hoverItemPath && hit.hoverItemFenceId && hit.hoverItemTabId) ||
          (hit.hoverTabId && hit.hoverTabFenceId) ||
          (hit.hoverFenceId && hit.hoverFenceActiveTabId))
      ) {
        const targetFenceId =
          hit.hoverItemFenceId ?? hit.hoverTabFenceId ?? hit.hoverFenceId;
        const targetTabId =
          hit.hoverItemTabId ?? hit.hoverTabId ?? hit.hoverFenceActiveTabId;
        if (!targetFenceId || !targetTabId) return;

        isDroppingRef.current = true;
        try {
          const targetFenceObj = configRef.current?.fences.find(
            (f) => f.id === targetFenceId
          );
          const targetTabObj = targetFenceObj?.tabs.find(
            (t) => t.id === targetTabId
          );
          let targetVaultFolder = targetTabObj?.vault_folder ?? null;
          if (targetTabObj && !targetTabObj.mapped_path && !targetVaultFolder) {
            targetVaultFolder = await invoke<string>("ensure_fence_vault_dir", {
              fenceId: targetTabObj.id,
              fenceTitle: targetTabObj.title || targetFenceId,
              existingFolder: null,
            }).catch(() => null);
          }

          const vaultedPaths: string[] = [];
          for (const dragIt of itemsToDrag) {
            try {
              const vaultedPath = await invoke<string>("move_item_to_vault", {
                path: dragIt.path,
                fenceFolder: targetVaultFolder,
              });
              vaultedPaths.push(vaultedPath);
            } catch (err) {
              console.error("Failed to move item to vault:", dragIt.path, err);
            }
          }
          setSelection(null);
          if (vaultedPaths.length > 0) {
            try {
              const loaded = await invoke<DesktopItem[]>("get_items_by_paths", {
                paths: vaultedPaths,
              });
              if (loaded.length > 0) {
                setExtraItems((prev) => {
                  const next = { ...prev };
                  for (const it of loaded) {
                    next[it.path] = it;
                  }
                  return next;
                });
              }
            } catch (err) {
              console.error("Failed to load moved items metadata:", err);
            }

            const vaultedLower = new Set(
              vaultedPaths.map((p) => p.toLowerCase())
            );
            const latestCfg = configRef.current;
            if (latestCfg) {
              const nextFences = latestCfg.fences.map((f) => ({
                ...f,
                tabs: f.tabs.map((t) => {
                  if (t.mapped_path) return t;
                  const filtered = t.item_paths.filter(
                    (p) => !vaultedLower.has(p.toLowerCase())
                  );
                  if (f.id === targetFenceId && t.id === targetTabId) {
                    if (hit.hoverItemPath) {
                      const idx = filtered.indexOf(hit.hoverItemPath);
                      if (idx >= 0) {
                        filtered.splice(idx, 0, ...vaultedPaths);
                        return { ...t, item_paths: filtered };
                      }
                    }
                    return { ...t, item_paths: [...filtered, ...vaultedPaths] };
                  }
                  return { ...t, item_paths: filtered };
                }),
              }));
              const updatedCfg = { ...latestCfg, fences: nextFences };
              persistConfig(updatedCfg);
              await refreshAllFiles(updatedCfg);
            }
          }
          window.dispatchEvent(new Event("deskbox-refresh-browse"));
        } catch (err) {
          console.error("Failed to move items from folder to fence:", err);
        } finally {
          setTimeout(() => {
            isDroppingRef.current = false;
          }, 600);
        }
      } else if (
        !fromFolder &&
        hit.hoverItemPath &&
        !dragPathSetLower.has(hit.hoverItemPath.toLowerCase()) &&
        hit.hoverItemFenceId &&
        hit.hoverItemTabId
      ) {
        handleReorderItems(
          dragPaths,
          hit.hoverItemPath,
          hit.hoverItemFenceId,
          hit.hoverItemTabId
        );
      } else if (!fromFolder && hit.hoverTabId && hit.hoverTabFenceId) {
        handleDropItems(dragPaths, hit.hoverTabFenceId, hit.hoverTabId);
        setSelection(null);
      } else if (!fromFolder && hit.hoverFenceId && hit.hoverFenceActiveTabId) {
        handleDropItems(dragPaths, hit.hoverFenceId, hit.hoverFenceActiveTabId);
        setSelection(null);
      } else if (outside) {
        setSelection(null);
        if (fromFolder) {
          isDroppingRef.current = true;
          try {
            const dropPos = await invoke<[number, number] | null>(
              "get_cursor_screen_pos"
            ).catch(() => null);
            const movedPaths: string[] = [];
            for (const dragIt of itemsToDrag) {
              try {
                const movedPath = await invoke<string>("move_item_to_desktop", {
                  path: dragIt.path,
                  atCursor: false,
                });
                movedPaths.push(movedPath);
              } catch (err) {
                console.error("Failed to move item to desktop:", dragIt.path, err);
              }
            }
            if (dropPos && movedPaths.length > 0) {
              invoke("position_desktop_icons", {
                paths: movedPaths,
                x: dropPos[0],
                y: dropPos[1],
              }).catch(console.error);
            }
            if (configRef.current) {
              await refreshAllFiles(configRef.current);
            }
            window.dispatchEvent(new Event("deskbox-refresh-browse"));
          } catch (err) {
            console.error("Failed to move items to desktop:", err);
          } finally {
            setTimeout(() => {
              isDroppingRef.current = false;
            }, 600);
          }
        } else if (itemsToDrag.length === 1) {
          handleMoveOutToDesktop(item, sourceFenceId, sourceTabId, true);
        } else {
          // Batch restore multiple normal-fence items out to Desktop at the drop position
          isDroppingRef.current = true;
          try {
            const dropPos = await invoke<[number, number] | null>(
              "get_cursor_screen_pos"
            ).catch(() => null);
            const restoredSet = new Set<string>();
            const restoredPaths: string[] = [];
            for (const dragIt of itemsToDrag) {
              try {
                const restoredPath = await invoke<string>("restore_to_desktop", {
                  path: dragIt.path,
                  atCursor: false,
                });
                restoredIgnoreSet.current.add(restoredPath.toLowerCase());
                restoredSet.add(dragIt.path);
                restoredPaths.push(restoredPath);
              } catch (err) {
                console.error("Failed to restore item:", dragIt.path, err);
              }
            }
            if (dropPos && restoredPaths.length > 0) {
              invoke("position_desktop_icons", {
                paths: restoredPaths,
                x: dropPos[0],
                y: dropPos[1],
              }).catch(console.error);
            }
            const latestCfg = configRef.current;
            if (latestCfg && restoredSet.size > 0) {
              const nextFences = latestCfg.fences.map((f) =>
                f.id !== sourceFenceId
                  ? f
                  : {
                      ...f,
                      tabs: f.tabs.map((t) =>
                        t.id !== sourceTabId || t.mapped_path
                          ? t
                          : {
                              ...t,
                              item_paths: t.item_paths.filter(
                                (p) => !restoredSet.has(p)
                              ),
                            }
                      ),
                    }
              );
              const updatedCfg = { ...latestCfg, fences: nextFences };
              persistConfig(updatedCfg);
              await refreshAllFiles(updatedCfg);
            }
          } finally {
            setTimeout(() => {
              isDroppingRef.current = false;
            }, 600);
          }
        }
      }
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  };

  const handleStartTabDrag = (
    e: React.MouseEvent,
    sourceFenceId: string,
    tab: FenceTab
  ) => {
    const startX = e.clientX;
    const startY = e.clientY;
    let started = false;

    const inspectTabDrop = (cx: number, cy: number) => {
      const els = document.elementsFromPoint(cx, cy);
      let hoverFenceId: string | null = null;
      let hoverTabId: string | null = null;
      let insertAfter = false;

      for (const el of els) {
        if (!(el instanceof HTMLElement)) continue;
        if (!hoverTabId && el.dataset.dropTabId && el.dataset.dropFenceId) {
          hoverTabId = el.dataset.dropTabId;
          hoverFenceId = el.dataset.dropFenceId;
          const rect = el.getBoundingClientRect();
          insertAfter = cx > rect.left + rect.width / 2;
          break;
        }
        if (!hoverFenceId && (el.dataset.fenceId || el.dataset.dropFenceId)) {
          hoverFenceId = el.dataset.fenceId ?? el.dataset.dropFenceId ?? null;
        }
      }

      const cfg = configRef.current;
      const sourceFence = cfg?.fences.find((f) => f.id === sourceFenceId);
      const canDetach = Boolean(sourceFence && sourceFence.tabs.length > 1);
      const isDetaching = !hoverFenceId && canDetach;

      return { hoverFenceId, hoverTabId, insertAfter, isDetaching };
    };

    const onMouseMove = (ev: MouseEvent) => {
      if (!started) {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (Math.hypot(dx, dy) < 6) return;
        started = true;
        invoke("set_modal_open", { open: true }).catch(console.error);
      }

      const hit = inspectTabDrop(ev.clientX, ev.clientY);
      setTabDrag({
        sourceFenceId,
        tab,
        x: ev.clientX,
        y: ev.clientY,
        hoverFenceId: hit.hoverFenceId,
        hoverTabId: hit.hoverTabId,
        insertAfter: hit.insertAfter,
        isDetaching: hit.isDetaching,
      });
    };

    const onMouseUp = (ev: MouseEvent) => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      if (!started) return;

      setTabDrag(null);
      invoke("set_modal_open", { open: false }).catch(console.error);

      const latestCfg = configRef.current;
      if (!latestCfg) return;
      const sourceFence = latestCfg.fences.find((f) => f.id === sourceFenceId);
      if (!sourceFence) return;
      const liveTab = sourceFence.tabs.find((t) => t.id === tab.id);
      if (!liveTab) return;

      const hit = inspectTabDrop(ev.clientX, ev.clientY);

      if (hit.hoverFenceId) {
        const targetFenceId = hit.hoverFenceId;
        if (targetFenceId === sourceFenceId) {
          // Reorder tab within the same fence
          if (hit.hoverTabId === liveTab.id) return;
          const remaining = sourceFence.tabs.filter((t) => t.id !== liveTab.id);
          let insertIdx = remaining.length;
          if (hit.hoverTabId) {
            const idx = remaining.findIndex((t) => t.id === hit.hoverTabId);
            if (idx >= 0) {
              insertIdx = hit.insertAfter ? idx + 1 : idx;
            }
          }
          remaining.splice(insertIdx, 0, liveTab);
          const sameOrder =
            remaining.length === sourceFence.tabs.length &&
            remaining.every((t, i) => t.id === sourceFence.tabs[i].id);
          if (sameOrder) return;
          const nextFences = latestCfg.fences.map((f) =>
            f.id !== sourceFenceId
              ? f
              : { ...f, tabs: remaining, active_tab_id: liveTab.id }
          );
          persistConfig({ ...latestCfg, fences: nextFences });
        } else {
          // Move / merge tab into another fence
          const nextFences = latestCfg.fences
            .map((f) => {
              if (f.id === sourceFenceId) {
                const remaining = f.tabs.filter((t) => t.id !== liveTab.id);
                if (remaining.length === 0) return null;
                return {
                  ...f,
                  tabs: remaining,
                  active_tab_id:
                    f.active_tab_id === liveTab.id
                      ? remaining[0].id
                      : f.active_tab_id,
                };
              }
              if (f.id === targetFenceId) {
                const targetTabs = f.tabs.filter((t) => t.id !== liveTab.id);
                let insertIdx = targetTabs.length;
                if (hit.hoverTabId) {
                  const idx = targetTabs.findIndex(
                    (t) => t.id === hit.hoverTabId
                  );
                  if (idx >= 0) {
                    insertIdx = hit.insertAfter ? idx + 1 : idx;
                  }
                }
                targetTabs.splice(insertIdx, 0, liveTab);
                return {
                  ...f,
                  tabs: targetTabs,
                  active_tab_id: liveTab.id,
                  collapsed: false,
                };
              }
              return f;
            })
            .filter((f): f is Fence => f !== null);
          persistConfig({ ...latestCfg, fences: nextFences });
        }
      } else if (hit.isDetaching && sourceFence.tabs.length > 1) {
        // Split / detach tab into a brand-new independent fence at drop position
        const bounds = overlayBoundsRef.current;
        const dropVx = ev.clientX + bounds.origin_x;
        const dropVy = ev.clientY + bounds.origin_y;
        const newW = sourceFence.width || 340;
        const newH = sourceFence.height || 280;
        const activeMon =
          bounds.monitors.find(
            (m) =>
              dropVx >= m.x &&
              dropVx <= m.x + m.width &&
              dropVy >= m.y &&
              dropVy <= m.y + m.height
          ) ?? bounds.monitors[0];
        let x = Math.round(dropVx - newW / 2);
        let y = Math.round(dropVy - 20);
        if (activeMon) {
          x = Math.max(
            activeMon.x + 12,
            Math.min(x, activeMon.x + activeMon.width - newW - 12)
          );
          y = Math.max(
            activeMon.y + 12,
            Math.min(y, activeMon.y + activeMon.height - newH - 12)
          );
        }

        const newFence: Fence = {
          id: `fence-${Date.now()}`,
          x,
          y,
          width: newW,
          height: newH,
          collapsed: false,
          color: sourceFence.color,
          tabs: [liveTab],
          active_tab_id: liveTab.id,
          view_mode: sourceFence.view_mode ?? "grid",
          locked: false,
          icon_size: sourceFence.icon_size ?? null,
          theme: sourceFence.theme ?? null,
          sort_by: sourceFence.sort_by ?? null,
          sort_order: sourceFence.sort_order ?? null,
          sort_dirs_first: sourceFence.sort_dirs_first ?? null,
          auto_sort: sourceFence.auto_sort ?? false,
          vault_folder: liveTab.vault_folder ?? null,
        };

        const nextFences = latestCfg.fences.map((f) => {
          if (f.id !== sourceFenceId) return f;
          const remaining = f.tabs.filter((t) => t.id !== liveTab.id);
          return {
            ...f,
            tabs: remaining,
            active_tab_id:
              f.active_tab_id === liveTab.id
                ? remaining[0].id
                : f.active_tab_id,
          };
        });
        persistConfig({
          ...latestCfg,
          fences: [...nextFences, newFence],
        });
      }
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  };

  const handleCreateFenceFromOverlay = async () => {
    setFenceMenu(null);
    const latestCfg = configRef.current ?? config;
    const idx = latestCfg.fences.length + 1;
    const fenceId = `fence-${Date.now()}`;
    const tabId = `tab-${Date.now()}`;
    const title = `分区 ${idx}`;
    const width = 340;
    const height = 280;
    const primaryMonitor =
      overlayBounds.monitors.find((m) => m.is_primary) ??
      overlayBounds.monitors[0];
    const { x, y } = computeNewFencePosition(
      width,
      height,
      latestCfg.fences.length,
      window.innerWidth || overlayBounds.width,
      window.innerHeight || overlayBounds.height,
      primaryMonitor
    );

    const vaultFolder = await invoke<string>("ensure_fence_vault_dir", {
      fenceId: tabId,
      fenceTitle: title,
      existingFolder: null,
    }).catch(() => null);

    const newFence: Fence = {
      id: fenceId,
      x,
      y,
      width,
      height,
      collapsed: false,
      color: "rgba(10, 14, 22, 0.72)",
      tabs: [
        {
          id: tabId,
          title,
          mapped_path: null,
          item_paths: [],
          vault_folder: vaultFolder,
        },
      ],
      active_tab_id: tabId,
      view_mode: "grid",
      locked: false,
      vault_folder: vaultFolder,
    };
    persistConfig({ ...latestCfg, fences: [...latestCfg.fences, newFence] });
  };

  const handleAddTabFromMenu = async (fenceId: string) => {
    setFenceMenu(null);
    setTabMenu(null);
    const latestCfg = configRef.current ?? config;
    const targetFence = latestCfg.fences.find((f) => f.id === fenceId);
    if (!targetFence) return;
    const newTabId = `tab-${Date.now()}`;
    const newTabTitle = `标签 ${targetFence.tabs.length + 1}`;
    const vaultFolder = await invoke<string>("ensure_fence_vault_dir", {
      fenceId: newTabId,
      fenceTitle: newTabTitle,
      existingFolder: null,
    }).catch(() => null);
    const cfgNow = configRef.current ?? latestCfg;
    const nextFences = cfgNow.fences.map((f) => {
      if (f.id !== fenceId) return f;
      const newTab: FenceTab = {
        id: newTabId,
        title: newTabTitle,
        mapped_path: null,
        item_paths: [],
        vault_folder: vaultFolder,
      };
      return {
        ...f,
        tabs: [...f.tabs, newTab],
        active_tab_id: newTabId,
        collapsed: false,
      };
    });
    persistConfig({ ...cfgNow, fences: nextFences });
  };

  const handleDissolveTab = async (fenceId: string, tabId: string) => {
    setTabMenu(null);
    const latestCfg = configRef.current ?? config;
    const targetFence = latestCfg.fences.find((f) => f.id === fenceId);
    const targetTab = targetFence?.tabs.find((t) => t.id === tabId);
    if (targetTab && !targetTab.mapped_path && targetTab.item_paths.length > 0) {
      isDroppingRef.current = true;
      for (const p of targetTab.item_paths) {
        try {
          const restored = await invoke<string>("restore_to_desktop", { path: p });
          restoredIgnoreSet.current.add(restored.toLowerCase());
          restoredIgnoreSet.current.add(p.toLowerCase());
        } catch {
          // ignore non-vault paths
        }
      }
      setTimeout(() => {
        isDroppingRef.current = false;
      }, 600);
    }

    if (targetTab?.vault_folder) {
      invoke("remove_empty_fence_vault_dir", {
        folderName: targetTab.vault_folder,
      }).catch(console.error);
    }
    if (
      targetFence &&
      targetFence.tabs.length <= 1 &&
      targetFence.vault_folder &&
      targetFence.vault_folder !== targetTab?.vault_folder
    ) {
      invoke("remove_empty_fence_vault_dir", {
        folderName: targetFence.vault_folder,
      }).catch(console.error);
    }

    const nextFences = latestCfg.fences
      .map((f) => {
        if (f.id !== fenceId) return f;
        const remaining = f.tabs.filter((t) => t.id !== tabId);
        if (remaining.length === 0) return null;
        return {
          ...f,
          tabs: remaining,
          active_tab_id:
            f.active_tab_id === tabId ? remaining[0].id : f.active_tab_id,
        };
      })
      .filter((f): f is Fence => f !== null);

    persistConfig({ ...latestCfg, fences: nextFences });
  };

  const handleDissolveFence = async (fenceId: string) => {
    setFenceMenu(null);
    const latestCfg = configRef.current ?? config;
    const target = latestCfg.fences.find((f) => f.id === fenceId);
    if (target) {
      isDroppingRef.current = true;
      const paths = target.tabs
        .filter((t) => !t.mapped_path)
        .flatMap((t) => t.item_paths);
      for (const p of paths) {
        try {
          const restored = await invoke<string>("restore_to_desktop", { path: p });
          restoredIgnoreSet.current.add(restored.toLowerCase());
          restoredIgnoreSet.current.add(p.toLowerCase());
        } catch {
          // ignore non-vault paths
        }
      }
      const foldersToClean = new Set<string>();
      for (const t of target.tabs) {
        if (t.vault_folder) foldersToClean.add(t.vault_folder);
      }
      if (target.vault_folder) foldersToClean.add(target.vault_folder);
      for (const folderName of foldersToClean) {
        invoke("remove_empty_fence_vault_dir", { folderName }).catch(
          console.error
        );
      }
      setTimeout(() => {
        isDroppingRef.current = false;
      }, 600);
    }
    persistConfig({
      ...latestCfg,
      fences: latestCfg.fences.filter((f) => f.id !== fenceId),
    });
  };

  const handleNativeItemContextMenu = async (
    item: DesktopItem,
    fenceId: string,
    tab: FenceTab,
    isSubfolder = false
  ) => {
    setFenceMenu(null);
    setContextMenu(null);
    isNativeMenuOpenRef.current = true;
    try {
      const action = await invoke<string>("show_native_context_menu", {
        path: item.path,
        allowEject: !tab.mapped_path && !isSubfolder,
      });

      if (action === "ejected") {
        await handleMoveOutToDesktop(item, fenceId, tab.id);
      } else if (action === "invoked") {
        // After invoking a native shell command (e.g. Delete or Cut), check if the file was removed
        setTimeout(async () => {
          const stillExists = await invoke<boolean>("path_exists", {
            path: item.path,
          }).catch(() => true);

          if (!stillExists) {
            if (tab.mapped_path) {
              if (configRef.current) refreshAllFiles(configRef.current);
            } else {
              const latestCfg = configRef.current;
              if (!latestCfg) return;
              const nextFences = latestCfg.fences.map((f) =>
                f.id !== fenceId
                  ? f
                  : {
                      ...f,
                      tabs: f.tabs.map((t) =>
                        t.id !== tab.id
                          ? t
                          : {
                              ...t,
                              item_paths: t.item_paths.filter(
                                (p) => p !== item.path
                              ),
                            }
                      ),
                    }
              );
              persistConfig({ ...latestCfg, fences: nextFences });
            }
          } else if (tab.mapped_path && configRef.current) {
            refreshAllFiles(configRef.current);
          }
        }, 450);
      }
    } catch (err) {
      console.error("Native context menu failed:", err);
    } finally {
      window.setTimeout(() => {
        isNativeMenuOpenRef.current = false;
      }, 100);
    }
  };

  const handleOpenItem = (path: string) => {
    invoke("open_item", { path }).catch(console.error);
  };

  const handleMoveOutToDesktop = async (
    item: DesktopItem,
    fenceId: string,
    tabId: string,
    atCursor = false
  ) => {
    setContextMenu(null);
    isDroppingRef.current = true;
    try {
      const restoredPath = await invoke<string>("restore_to_desktop", {
        path: item.path,
        atCursor,
      });
      restoredIgnoreSet.current.add(restoredPath.toLowerCase());
      restoredIgnoreSet.current.add(item.path.toLowerCase());
    } catch (err) {
      console.error("Failed to restore item to desktop:", err);
    }

    const latestCfg = configRef.current ?? config;
    const nextFences = latestCfg.fences.map((f) =>
      f.id !== fenceId
        ? f
        : {
            ...f,
            tabs: f.tabs.map((t) =>
              t.id !== tabId
                ? t
                : {
                    ...t,
                    item_paths: t.item_paths.filter((p) => p !== item.path),
                  }
            ),
          }
    );
    persistConfig({ ...latestCfg, fences: nextFences });
    setTimeout(() => {
      isDroppingRef.current = false;
    }, 600);
  };

  const handleDeleteItem = async (
    item: DesktopItem,
    fenceId: string,
    tab: FenceTab
  ) => {
    setContextMenu(null);
    try {
      await invoke("delete_file_to_recycle_bin", { path: item.path });
    } catch (err) {
      console.error("Failed to delete item:", err);
      return;
    }

    if (tab.mapped_path) {
      refreshAllFiles(config);
    } else {
      const nextFences = config.fences.map((f) =>
        f.id !== fenceId
          ? f
          : {
              ...f,
              tabs: f.tabs.map((t) =>
                t.id !== tab.id
                  ? t
                  : {
                      ...t,
                      item_paths: t.item_paths.filter((p) => p !== item.path),
                    }
              ),
            }
      );
      persistConfig({ ...config, fences: nextFences });
    }
  };

  const handleMoveItemsToTarget = async (
    items: DesktopItem[],
    _sourceFenceId: string,
    sourceTab: FenceTab,
    targetFenceId: string,
    targetTabId: string,
    fromSubfolder: boolean
  ) => {
    const latestCfg = configRef.current ?? config;
    const targetFence = latestCfg.fences.find((f) => f.id === targetFenceId);
    const targetTab = targetFence?.tabs.find((t) => t.id === targetTabId);
    if (!targetFence || !targetTab || items.length === 0) return;

    const fromFolder = Boolean(sourceTab.mapped_path) || fromSubfolder;
    isDroppingRef.current = true;
    try {
      if (targetTab.mapped_path) {
        // Move into a mapped folder on disk
        const targetDirLower = targetTab.mapped_path.toLowerCase();
        const movedSet = new Set<string>();
        for (const it of items) {
          if (it.path.toLowerCase() === targetDirLower) continue;
          try {
            await invoke<string>("move_item_to_folder", {
              path: it.path,
              targetDir: targetTab.mapped_path,
            });
            movedSet.add(it.path);
          } catch (err) {
            console.error("Failed to move item to mapped folder:", it.path, err);
          }
        }
        const cfgNow = configRef.current ?? latestCfg;
        if (!fromFolder && movedSet.size > 0) {
          const nextFences = cfgNow.fences.map((f) => ({
            ...f,
            tabs: f.tabs.map((t) =>
              t.mapped_path
                ? t
                : {
                    ...t,
                    item_paths: t.item_paths.filter((p) => !movedSet.has(p)),
                  }
            ),
          }));
          const updated = { ...cfgNow, fences: nextFences };
          persistConfig(updated);
          await refreshAllFiles(updated);
        } else {
          await refreshAllFiles(cfgNow);
        }
        window.dispatchEvent(new Event("deskbox-refresh-browse"));
      } else if (fromFolder) {
        // Move from mapped folder / subfolder into regular vault tab
        let targetVaultFolder = targetTab.vault_folder ?? null;
        if (!targetVaultFolder) {
          targetVaultFolder = await invoke<string>("ensure_fence_vault_dir", {
            fenceId: targetTab.id,
            fenceTitle: targetTab.title || targetFence.id,
            existingFolder: null,
          }).catch(() => null);
        }
        const vaultedPaths: string[] = [];
        for (const it of items) {
          try {
            const vp = await invoke<string>("move_item_to_vault", {
              path: it.path,
              fenceFolder: targetVaultFolder,
            });
            vaultedPaths.push(vp);
          } catch (err) {
            console.error("Failed to move item to vault:", it.path, err);
          }
        }
        if (vaultedPaths.length > 0) {
          try {
            const loaded = await invoke<DesktopItem[]>("get_items_by_paths", {
              paths: vaultedPaths,
            });
            if (loaded.length > 0) {
              setExtraItems((prev) => {
                const next = { ...prev };
                for (const it of loaded) next[it.path] = it;
                return next;
              });
            }
          } catch (err) {
            console.error("Failed to hydrate vaulted items:", err);
          }
          const cfgNow = configRef.current ?? latestCfg;
          const vaultedLower = new Set(vaultedPaths.map((p) => p.toLowerCase()));
          const nextFences = cfgNow.fences.map((f) => ({
            ...f,
            tabs: f.tabs.map((t) => {
              if (t.mapped_path) return t;
              const cleaned = t.item_paths.filter(
                (p) => !vaultedLower.has(p.toLowerCase())
              );
              if (f.id === targetFenceId && t.id === targetTabId) {
                return { ...t, item_paths: [...cleaned, ...vaultedPaths] };
              }
              return { ...t, item_paths: cleaned };
            }),
          }));
          const updated = { ...cfgNow, fences: nextFences };
          persistConfig(updated);
          await refreshAllFiles(updated);
          window.dispatchEvent(new Event("deskbox-refresh-browse"));
        }
      } else {
        // Move between two regular vault tabs (also move vaulted files into target tab's folder)
        let targetVaultFolder = targetTab.vault_folder ?? null;
        if (!targetVaultFolder) {
          targetVaultFolder = await invoke<string>("ensure_fence_vault_dir", {
            fenceId: targetTab.id,
            fenceTitle: targetTab.title || targetFence.id,
            existingFolder: null,
          }).catch(() => null);
        }
        const oldPaths = items.map((i) => i.path);
        const movePaths: string[] = [];
        for (const p of oldPaths) {
          if (targetVaultFolder) {
            try {
              const moved = await invoke<string>("move_vault_item_to_fence", {
                path: p,
                fenceFolder: targetVaultFolder,
              });
              movePaths.push(moved);
            } catch {
              movePaths.push(p);
            }
          } else {
            movePaths.push(p);
          }
        }
        const changedPaths = movePaths.filter(
          (p, i) => p.toLowerCase() !== oldPaths[i].toLowerCase()
        );
        if (changedPaths.length > 0) {
          const loaded = await invoke<DesktopItem[]>("get_items_by_paths", {
            paths: changedPaths,
          }).catch(() => []);
          if (loaded.length > 0) {
            setExtraItems((prev) => {
              const next = { ...prev };
              for (const it of loaded) next[it.path] = it;
              return next;
            });
          }
        }
        const oldSet = new Set(oldPaths.map((p) => p.toLowerCase()));
        const moveSet = new Set(movePaths.map((p) => p.toLowerCase()));
        const cfgNow = configRef.current ?? latestCfg;
        const nextFences = cfgNow.fences.map((f) => ({
          ...f,
          tabs: f.tabs.map((t) => {
            if (t.mapped_path) return t;
            const cleaned = t.item_paths.filter(
              (p) => !oldSet.has(p.toLowerCase()) && !moveSet.has(p.toLowerCase())
            );
            if (f.id === targetFenceId && t.id === targetTabId) {
              return {
                ...t,
                vault_folder: targetVaultFolder ?? t.vault_folder,
                item_paths: [...cleaned, ...movePaths],
              };
            }
            return { ...t, item_paths: cleaned };
          }),
        }));
        persistConfig({ ...cfgNow, fences: nextFences });
      }
    } finally {
      setTimeout(() => {
        isDroppingRef.current = false;
      }, 600);
    }
  };

  const handleBatchRestoreToDesktop = async (
    items: DesktopItem[],
    fenceId: string,
    tabId: string
  ) => {
    if (items.length === 0) return;
    isDroppingRef.current = true;
    const restoredSet = new Set<string>();
    try {
      for (const it of items) {
        try {
          const restoredPath = await invoke<string>("restore_to_desktop", {
            path: it.path,
            atCursor: false,
          });
          restoredIgnoreSet.current.add(restoredPath.toLowerCase());
          restoredIgnoreSet.current.add(it.path.toLowerCase());
          restoredSet.add(it.path);
        } catch (err) {
          console.error("Failed to restore item to desktop:", it.path, err);
        }
      }
      if (restoredSet.size > 0) {
        const latestCfg = configRef.current ?? config;
        const nextFences = latestCfg.fences.map((f) =>
          f.id !== fenceId
            ? f
            : {
                ...f,
                tabs: f.tabs.map((t) =>
                  t.id !== tabId
                    ? t
                    : {
                        ...t,
                        item_paths: t.item_paths.filter(
                          (p) => !restoredSet.has(p)
                        ),
                      }
                ),
              }
        );
        const updated = { ...latestCfg, fences: nextFences };
        persistConfig(updated);
        await refreshAllFiles(updated);
      }
    } finally {
      setTimeout(() => {
        isDroppingRef.current = false;
      }, 600);
    }
  };

  const handleBatchDeleteItems = async (
    items: DesktopItem[],
    fenceId: string,
    tab: FenceTab,
    isSubfolder: boolean
  ) => {
    if (items.length === 0) return;
    isDroppingRef.current = true;
    const deletedSet = new Set<string>();
    try {
      for (const it of items) {
        try {
          await invoke("delete_file_to_recycle_bin", { path: it.path });
          deletedSet.add(it.path);
        } catch (err) {
          console.error("Failed to delete item:", it.path, err);
        }
      }
      if (deletedSet.size > 0) {
        const latestCfg = configRef.current ?? config;
        if (tab.mapped_path || isSubfolder) {
          await refreshAllFiles(latestCfg);
          window.dispatchEvent(new Event("deskbox-refresh-browse"));
        } else {
          const nextFences = latestCfg.fences.map((f) =>
            f.id !== fenceId
              ? f
              : {
                  ...f,
                  tabs: f.tabs.map((t) =>
                    t.id !== tab.id
                      ? t
                      : {
                          ...t,
                          item_paths: t.item_paths.filter(
                            (p) => !deletedSet.has(p)
                          ),
                        }
                  ),
                }
          );
          persistConfig({ ...latestCfg, fences: nextFences });
        }
      }
    } finally {
      setTimeout(() => {
        isDroppingRef.current = false;
      }, 600);
    }
  };

  const getContextMenuStyle = (
    x: number,
    y: number,
    menuW: number,
    menuH: number
  ): React.CSSProperties => {
    const bounds = overlayBounds;
    const vx = x + bounds.origin_x;
    const vy = y + bounds.origin_y;
    const scale = getMonitorScaleAtPoint(
      vx,
      vy,
      bounds.monitors,
      bounds.window_scale
    );
    const visualW = menuW * scale;
    const visualH = menuH * scale;

    let monLeft = 0;
    let monTop = 0;
    let monRight = window.innerWidth;
    let monBottom = window.innerHeight;
    if (bounds.monitors.length > 0) {
      const activeMon =
        bounds.monitors.find(
          (m) =>
            vx >= m.x &&
            vx <= m.x + m.width &&
            vy >= m.y &&
            vy <= m.y + m.height
        ) ?? bounds.monitors[0];
      monLeft = activeMon.x - bounds.origin_x;
      monTop = activeMon.y - bounds.origin_y;
      monRight = activeMon.x + activeMon.width - bounds.origin_x;
      monBottom = activeMon.y + activeMon.height - bounds.origin_y;
    }

    const left = Math.max(monLeft + 8, Math.min(x, monRight - visualW - 8));
    const top = Math.max(monTop + 8, Math.min(y, monBottom - visualH - 8));
    return {
      left: Math.round(left),
      top: Math.round(top),
      transform: scale !== 1 ? `scale(${scale})` : undefined,
      transformOrigin: scale !== 1 ? "top left" : undefined,
    };
  };

  return (
    <div
      className={`desktop-canvas ${
        resolvedTheme === "light" ? "app-theme-light" : "app-theme-dark"
      }`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          setSelection(null);
        }
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {!config.fences_hidden &&
        visibleFences.map((fence) => {
          const itemsByTab: Record<string, DesktopItem[]> = {};
          for (const tab of fence.tabs) {
            itemsByTab[tab.id] = tab.mapped_path
              ? mappedItems[tab.id] ?? []
              : tab.item_paths
                  .map((p) => itemMap.get(p))
                  .filter((x): x is DesktopItem => Boolean(x));
          }

          return (
            <FenceCard
              key={fence.id}
              fence={fence}
              otherFences={visibleFences.filter((f) => f.id !== fence.id)}
              originX={overlayBounds.origin_x}
              originY={overlayBounds.origin_y}
              monitors={overlayBounds.monitors}
              windowScale={overlayBounds.window_scale}
              opacity={config.fence_opacity ?? 0.72}
              iconSize={fence.icon_size ?? config.icon_size ?? 36}
              hideControls={Boolean(config.hide_fence_controls)}
              systemTheme={resolvedTheme}
              isActiveFence={
                (selection?.fenceId ?? activeFenceId) === fence.id
              }
              selectedPaths={
                selection?.fenceId === fence.id ? selection.paths : []
              }
              selectionAnchorPath={
                selection?.fenceId === fence.id ? selection.anchorPath : null
              }
              pendingRenamePath={
                selection?.fenceId === fence.id ? pendingRenamePath : null
              }
              isExternalDragOver={
                externalHover?.fenceId === fence.id && !externalHover.dirPath
              }
              externalHoverDirName={
                externalHover?.fenceId === fence.id
                  ? externalHover.dirName
                  : null
              }
              draggingItemPaths={
                pointerDrag ? pointerDrag.items.map((it) => it.path) : []
              }
              hoverTargetItemPath={pointerDrag?.hoverItemPath ?? null}
              hoverDropIntoDirPath={
                pointerDrag?.hoverDirName
                  ? pointerDrag.hoverFolderPath
                  : externalHover?.fenceId === fence.id
                  ? externalHover.dirPath
                  : null
              }
              hoverTargetTabId={pointerDrag?.hoverTabId ?? null}
              hoverTargetFenceId={pointerDrag?.hoverFenceId ?? null}
              itemsByTab={itemsByTab}
              onUpdate={handleUpdateFence}
              onChangeIconSize={handleChangeFenceIconSize}
              onSelectItems={handleSelectItems}
              onActivateFence={setActiveFenceId}
              onConsumePendingRename={() => setPendingRenamePath(null)}
              onRenameItem={handleRenameItem}
              onOpenItem={handleOpenItem}
              onStartPointerDrag={handleStartPointerDrag}
              draggingTabId={tabDrag?.tab.id ?? null}
              tabDropTarget={
                tabDrag && tabDrag.hoverFenceId
                  ? {
                      fenceId: tabDrag.hoverFenceId,
                      tabId: tabDrag.hoverTabId,
                      insertAfter: tabDrag.insertAfter,
                    }
                  : null
              }
              onStartTabDrag={handleStartTabDrag}
              onContextMenuItem={(_x, _y, item, fenceId, tab, isSubfolder) => {
                setBodyMenu(null);
                setTabMenu(null);
                handleNativeItemContextMenu(item, fenceId, tab, isSubfolder);
              }}
              onOpenFenceMenu={(x, y, fenceId) => {
                setContextMenu(null);
                setBodyMenu(null);
                setTabMenu(null);
                setFenceMenu({ x, y, fenceId });
              }}
              onOpenTabMenu={(x, y, fenceId, tab) => {
                setContextMenu(null);
                setFenceMenu(null);
                setBodyMenu(null);
                setTabMenu({ x, y, fenceId, tab });
              }}
              onOpenBodyMenu={(x, y, fenceId, tab, folderPath) => {
                setContextMenu(null);
                setFenceMenu(null);
                setTabMenu(null);
                setBodyMenu({ x, y, fenceId, tab, folderPath });
              }}
              onOpenFenceModal={(fenceId) => {
                setContextMenu(null);
                setFenceMenu(null);
                setTabMenu(null);
                setBodyMenu(null);
                setModalFenceId(fenceId);
              }}
              onPopoverOpenChange={handlePopoverOpenChange}
              highlighted={highlightedFenceId === fence.id}
            />
          );
        })}

      {bodyMenu && (
        <div
          className="item-context-menu"
          style={getContextMenuStyle(bodyMenu.x, bodyMenu.y, 210, 210)}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            onClick={() => handleCreateNewInBody(true, "新建文件夹")}
          >
            <FolderPlus size={13} /> 新建文件夹
          </button>
          <button
            onClick={() => handleCreateNewInBody(false, "新建文本文档.txt")}
          >
            <FilePlus size={13} /> 新建文本文档 (.txt)
          </button>
          <button onClick={handlePasteInBody}>
            <ClipboardPaste size={13} /> 粘贴
          </button>
          <div className="context-divider" />
          <button onClick={handleOpenCurrentFolderInBody}>
            <FolderOpen size={13} /> 打开当前文件夹
          </button>
          <button onClick={handleRefreshBody}>
            <RefreshCw size={13} /> 刷新
          </button>
        </div>
      )}

      {tabMenu && (
        <div
          className="item-context-menu"
          style={getContextMenuStyle(tabMenu.x, tabMenu.y, 196, 146)}
          onClick={(e) => e.stopPropagation()}
        >
          <button onClick={() => handleAddTabFromMenu(tabMenu.fenceId)}>
            <Plus size={13} /> 添加标签
          </button>
          <button
            onClick={() => {
              const { fenceId, tab } = tabMenu;
              setTabMenu(null);
              openFenceCurrentFolder(fenceId, tab.mapped_path, tab.id);
            }}
          >
            <FolderOpen size={13} /> 打开当前文件夹
          </button>
          <div className="context-divider" />
          <button
            className="danger"
            onClick={() => handleDissolveTab(tabMenu.fenceId, tabMenu.tab.id)}
          >
            <Trash2 size={13} /> 解散标签
          </button>
        </div>
      )}

      {fenceMenu && (
        <div
          className="item-context-menu"
          style={getContextMenuStyle(fenceMenu.x, fenceMenu.y, 196, 215)}
          onClick={(e) => e.stopPropagation()}
        >
          <button onClick={handleCreateFenceFromOverlay}>
            <Plus size={13} /> 新建分区
          </button>
          <button onClick={() => handleAddTabFromMenu(fenceMenu.fenceId)}>
            <Plus size={13} /> 添加标签
          </button>
          <button
            onClick={() => {
              const targetId = fenceMenu.fenceId;
              setFenceMenu(null);
              openFenceCurrentFolder(targetId);
            }}
          >
            <FolderOpen size={13} /> 打开当前文件夹
          </button>
          <button
            onClick={() => {
              setFenceMenu(null);
              invoke("open_settings_window").catch(console.error);
            }}
          >
            <Settings size={13} /> 设置中心
          </button>
          <div className="context-divider" />
          <button
            className="danger"
            onClick={() => handleDissolveFence(fenceMenu.fenceId)}
          >
            <Trash2 size={13} /> 解散当前分区
          </button>
        </div>
      )}

      {tabDrag && (
        <div
          className={`tab-drag-ghost ${
            tabDrag.isDetaching ? "tab-drag-ghost-detach" : ""
          }`}
          style={{
            left: tabDrag.x + 12,
            top: tabDrag.y - 16,
          }}
        >
          {tabDrag.tab.mapped_path && <FolderOpen size={13} />}
          <span className="tab-drag-ghost-title">{tabDrag.tab.title}</span>
          {tabDrag.isDetaching && (
            <span className="tab-drag-ghost-badge">松手拆分为新分区</span>
          )}
          {!tabDrag.isDetaching &&
            tabDrag.hoverFenceId &&
            tabDrag.hoverFenceId !== tabDrag.sourceFenceId && (
              <span className="tab-drag-ghost-badge merge">合并到此分区</span>
            )}
        </div>
      )}

      {pointerDrag && (
        <div
          className={`drag-ghost ${
            pointerDrag.isOutsideAllFences ? "drag-ghost-eject" : ""
          }`}
          style={{
            left: pointerDrag.x - 36,
            top: pointerDrag.y - 30,
          }}
        >
          <div className="item-icon">
            {pointerDrag.item.icon_base64 ? (
              <img src={pointerDrag.item.icon_base64} alt="" draggable={false} />
            ) : pointerDrag.item.is_dir ? (
              <FolderIcon size={28} color="#fbbf24" />
            ) : (
              <FileIcon size={28} color="#94a3b8" />
            )}
            {pointerDrag.items.length > 1 && (
              <span className="drag-count-badge">{pointerDrag.items.length}</span>
            )}
          </div>
          <div className="item-name">
            {pointerDrag.items.length > 1
              ? `${pointerDrag.item.name} 等 ${pointerDrag.items.length} 项`
              : pointerDrag.item.name}
          </div>
          {pointerDrag.hoverFolderPath ? (
            <div className="drag-move-badge">
              {pointerDrag.hoverDirName
                ? `移入 ${pointerDrag.hoverDirName}`
                : "松手移入文件夹"}
            </div>
          ) : (
            pointerDrag.isOutsideAllFences && (
              <div className="drag-eject-badge">松手移回桌面</div>
            )
          )}
        </div>
      )}

      {moveProgress && (
        <div className="move-progress-toast">
          <div className="move-progress-header">
            <span className="move-progress-name" title={moveProgress.name}>
              {moveProgress.done
                ? `已移动 ${moveProgress.name}`
                : `正在移动 ${moveProgress.name}`}
            </span>
            <span className="move-progress-pct">
              {Math.round(moveProgress.percent)}%
            </span>
          </div>
          <div className="move-progress-track">
            <div
              className="move-progress-fill"
              style={{
                width: `${Math.max(3, Math.min(100, moveProgress.percent))}%`,
              }}
            />
          </div>
          {moveProgress.total_bytes > 0 && (
            <div className="move-progress-size">
              {(moveProgress.copied_bytes / 1048576).toFixed(1)} /{" "}
              {(moveProgress.total_bytes / 1048576).toFixed(1)} MB
            </div>
          )}
        </div>
      )}

      {modalFenceId &&
        (() => {
          const targetFence = config.fences.find((f) => f.id === modalFenceId);
          if (!targetFence) return null;
          const modalItemsByTab: Record<string, DesktopItem[]> = {};
          for (const tab of targetFence.tabs) {
            modalItemsByTab[tab.id] = tab.mapped_path
              ? mappedItems[tab.id] ?? []
              : tab.item_paths
                  .map((p) => itemMap.get(p))
                  .filter((x): x is DesktopItem => Boolean(x));
          }
          return (
            <FenceModal
              fence={targetFence}
              allFences={config.fences}
              overlayBounds={overlayBounds}
              opacity={config.fence_opacity ?? 0.72}
              iconSize={targetFence.icon_size ?? config.icon_size ?? 36}
              systemTheme={resolvedTheme}
              itemsByTab={modalItemsByTab}
              onClose={() => setModalFenceId(null)}
              onUpdateFence={handleUpdateFence}
              onChangeIconSize={handleChangeFenceIconSize}
              onOpenItem={handleOpenItem}
              onRenameItem={handleRenameItem}
              onMoveItemsToTarget={handleMoveItemsToTarget}
              onRestoreItemsToDesktop={handleBatchRestoreToDesktop}
              onDeleteItems={handleBatchDeleteItems}
              onContextMenuItem={(item, fenceId, tab, isSubfolder) => {
                handleNativeItemContextMenu(item, fenceId, tab, isSubfolder);
              }}
            />
          );
        })()}

      {quickLook &&
        (() => {
          const primaryMon =
            overlayBounds.monitors.find((m) => m.is_primary) ??
            overlayBounds.monitors[0];
          const overlayStyle: React.CSSProperties | undefined = primaryMon
            ? {
                left: primaryMon.x - overlayBounds.origin_x,
                top: primaryMon.y - overlayBounds.origin_y,
                width: primaryMon.width,
                height: primaryMon.height,
              }
            : undefined;
          return (
            <QuickLookModal
              items={quickLook.items}
              currentIndex={quickLook.index}
              onChangeIndex={(idx) =>
                setQuickLook((prev) => (prev ? { ...prev, index: idx } : null))
              }
              onClose={() => setQuickLook(null)}
              systemTheme={resolvedTheme}
              overlayStyle={overlayStyle}
            />
          );
        })()}

      {layoutToast && (
        <div
          className={`layout-switch-toast ${
            resolvedTheme === "light" ? "light" : ""
          }`}
        >
          {layoutToast}
        </div>
      )}

      {contextMenu && (
        <div
          className="item-context-menu"
          style={getContextMenuStyle(contextMenu.x, contextMenu.y, 210, 180)}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            onClick={() => {
              handleOpenItem(contextMenu.item.path);
              setContextMenu(null);
            }}
          >
            <ExternalLink size={13} /> 打开
          </button>
          <button
            onClick={() => {
              invoke("reveal_in_explorer", { path: contextMenu.item.path }).catch(
                console.error
              );
              setContextMenu(null);
            }}
          >
            <FolderOpen size={13} /> 在资源管理器中显示
          </button>
          {!contextMenu.tab.mapped_path && (
            <button
              onClick={() =>
                handleMoveOutToDesktop(
                  contextMenu.item,
                  contextMenu.fenceId,
                  contextMenu.tab.id
                )
              }
            >
              <LogOut size={13} /> 移出分区（还原到桌面）
            </button>
          )}
          <div className="context-divider" />
          <button
            className="danger"
            onClick={() =>
              handleDeleteItem(
                contextMenu.item,
                contextMenu.fenceId,
                contextMenu.tab
              )
            }
          >
            <Trash2 size={13} /> 删除文件（移入回收站）
          </button>
        </div>
      )}
    </div>
  );
};

export default App;
