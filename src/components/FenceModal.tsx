import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRightLeft,
  ArrowUp,
  ArrowUpDown,
  Check,
  CheckSquare,
  ChevronRight,
  ExternalLink,
  File as FileIcon,
  Folder as FolderIcon,
  FolderOpen,
  GripVertical,
  LayoutGrid,
  List,
  Lock,
  LogOut,
  Palette,
  Pencil,
  Plus,
  Search,
  Square,
  Trash2,
  Unlock,
  X,
} from "lucide-react";
import {
  DesktopItem,
  Fence,
  FenceTab,
  OverlayBounds,
  SortBy,
  SortOrder,
} from "../types";
import { getFenceRenderScale } from "../utils/snap";
import { getSortLabel, SORT_OPTIONS, sortDesktopItems } from "../utils/sort";
import { ResolvedTheme } from "../utils/systemTheme";
import {
  FENCE_THEMES,
  getSelectedThemeId,
  resolveFenceTheme,
} from "../utils/themes";

interface BrowseCrumb {
  name: string;
  path: string;
}

export interface MoveTargetOption {
  fenceId: string;
  fenceTitle: string;
  tabId: string;
  tabTitle: string;
  mappedPath: string | null;
}

interface FenceModalProps {
  fence: Fence;
  allFences: Fence[];
  overlayBounds: OverlayBounds;
  opacity: number;
  iconSize: number;
  systemTheme: ResolvedTheme;
  itemsByTab: Record<string, DesktopItem[]>;
  onClose: () => void;
  onUpdateFence: (updated: Fence) => void;
  onChangeIconSize: (fenceId: string, size: number) => void;
  onOpenItem: (path: string) => void;
  onRenameItem: (
    item: DesktopItem,
    newName: string,
    fenceId: string,
    tab: FenceTab,
    isSubfolder: boolean
  ) => Promise<string | null>;
  onMoveItemsToTarget: (
    items: DesktopItem[],
    sourceFenceId: string,
    sourceTab: FenceTab,
    targetFenceId: string,
    targetTabId: string,
    fromSubfolder: boolean
  ) => Promise<void>;
  onRestoreItemsToDesktop: (
    items: DesktopItem[],
    fenceId: string,
    tabId: string
  ) => Promise<void>;
  onDeleteItems: (
    items: DesktopItem[],
    fenceId: string,
    tab: FenceTab,
    isSubfolder: boolean
  ) => Promise<void>;
  onContextMenuItem: (
    item: DesktopItem,
    fenceId: string,
    tab: FenceTab,
    isSubfolder: boolean
  ) => void;
}

function formatFileSize(bytes: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export const FenceModal: React.FC<FenceModalProps> = ({
  fence,
  allFences,
  overlayBounds,
  iconSize,
  systemTheme,
  itemsByTab,
  onClose,
  onUpdateFence,
  onChangeIconSize,
  onOpenItem,
  onRenameItem,
  onMoveItemsToTarget,
  onRestoreItemsToDesktop,
  onDeleteItems,
  onContextMenuItem,
}) => {
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [anchorPath, setAnchorPath] = useState<string | null>(null);
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [editingTabTitle, setEditingTabTitle] = useState("");
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [showThemePicker, setShowThemePicker] = useState(false);
  const [showSortMenu, setShowSortMenu] = useState(false);
  const [showMoveMenu, setShowMoveMenu] = useState(false);
  const [singleMoveItem, setSingleMoveItem] = useState<DesktopItem | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const renameSubmittingRef = useRef(false);

  // Subfolder drill-down inside modal
  const [browseStacks, setBrowseStacks] = useState<Record<string, BrowseCrumb[]>>(
    {}
  );
  const [browseItems, setBrowseItems] = useState<DesktopItem[]>([]);
  const [browseLoading, setBrowseLoading] = useState(false);

  // Pointer-based drag-to-reorder state (WebView2 intercepts HTML5 draggable)
  const [dragState, setDragState] = useState<{
    item: DesktopItem;
    x: number;
    y: number;
    hoverPath: string | null;
  } | null>(null);

  const showToast = useCallback((msg: string, duration = 1500) => {
    setToastMsg(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMsg(null);
    }, duration);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const activeTab: FenceTab | undefined =
    fence.tabs.find((t) => t.id === fence.active_tab_id) ?? fence.tabs[0];
  const currentStack: BrowseCrumb[] = activeTab
    ? browseStacks[activeTab.id] ?? []
    : [];
  const currentBrowseFolder =
    currentStack.length > 0 ? currentStack[currentStack.length - 1] : null;
  const isBrowsingSubfolder = currentBrowseFolder !== null;
  const isMappedOrSubfolder = Boolean(activeTab?.mapped_path) || isBrowsingSubfolder;

  const loadBrowseFolder = useCallback(async (folderPath: string) => {
    setBrowseLoading(true);
    try {
      const items = await invoke<DesktopItem[]>("get_mapped_folder_items", {
        folderPath,
      });
      setBrowseItems(items);
    } catch (err) {
      console.error("Failed to list folder in modal:", err);
      setBrowseItems([]);
    } finally {
      setBrowseLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!currentBrowseFolder) {
      setBrowseItems([]);
      return;
    }
    loadBrowseFolder(currentBrowseFolder.path);
  }, [currentBrowseFolder, loadBrowseFolder]);

  useEffect(() => {
    if (!currentBrowseFolder) return;
    const folderPath = currentBrowseFolder.path;
    const onRefresh = () => loadBrowseFolder(folderPath);
    const unlistenPromise = listen("desktop-fs-changed", onRefresh);
    window.addEventListener("deskbox-refresh-browse", onRefresh);
    return () => {
      unlistenPromise.then((u) => u());
      window.removeEventListener("deskbox-refresh-browse", onRefresh);
    };
  }, [currentBrowseFolder, loadBrowseFolder]);

  // Clear selection when switching tab
  useEffect(() => {
    setSelectedPaths([]);
    setAnchorPath(null);
    setRenamingPath(null);
    setShowMoveMenu(false);
    setSingleMoveItem(null);
  }, [activeTab?.id, isBrowsingSubfolder]);

  const sortBy: SortBy = (fence.sort_by as SortBy) || "manual";
  const sortOrder: SortOrder = (fence.sort_order as SortOrder) || "asc";
  const sortDirsFirst: boolean = fence.sort_dirs_first ?? true;
  const autoSort: boolean = Boolean(fence.auto_sort);
  const viewMode = fence.view_mode ?? "grid";
  const locked = Boolean(fence.locked);
  const selectedThemeId = getSelectedThemeId(fence.theme);
  const theme = resolveFenceTheme(fence.theme, systemTheme);
  const safeIconSize = Math.max(20, Math.min(64, Math.round(iconSize || 36)));

  const rawItems = isBrowsingSubfolder
    ? browseItems
    : activeTab
    ? itemsByTab[activeTab.id] ?? []
    : [];

  const activeItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? rawItems.filter((i) => i.name.toLowerCase().includes(q))
      : rawItems;
    const shouldSortDynamic =
      sortBy !== "manual" &&
      (autoSort || Boolean(activeTab?.mapped_path) || isBrowsingSubfolder);
    return shouldSortDynamic
      ? sortDesktopItems(filtered, sortBy, sortOrder, sortDirsFirst)
      : filtered;
  }, [
    rawItems,
    searchQuery,
    sortBy,
    sortOrder,
    sortDirsFirst,
    autoSort,
    activeTab?.mapped_path,
    isBrowsingSubfolder,
  ]);

  const selectedPathSet = useMemo(() => new Set(selectedPaths), [selectedPaths]);
  const selectedItems = useMemo(
    () => activeItems.filter((i) => selectedPathSet.has(i.path)),
    [activeItems, selectedPathSet]
  );

  // Build move destination options (all tabs across all fences except current tab)
  const moveTargetOptions = useMemo<MoveTargetOption[]>(() => {
    const opts: MoveTargetOption[] = [];
    for (const f of allFences) {
      const fTitle = f.tabs[0]?.title || "未命名分区";
      for (const t of f.tabs) {
        if (!isBrowsingSubfolder && f.id === fence.id && t.id === activeTab?.id) {
          continue;
        }
        opts.push({
          fenceId: f.id,
          fenceTitle: fTitle,
          tabId: t.id,
          tabTitle: t.title,
          mappedPath: t.mapped_path,
        });
      }
    }
    return opts;
  }, [allFences, fence.id, activeTab?.id, isBrowsingSubfolder]);

  // Global keyboard shortcuts inside modal: Escape, Ctrl+A, F2
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      const inInput =
        tag === "INPUT" || tag === "TEXTAREA" || target?.isContentEditable;

      if (e.key === "Escape") {
        if (renamingPath) {
          e.stopPropagation();
          setRenamingPath(null);
          return;
        }
        if (editingTabId) {
          e.stopPropagation();
          setEditingTabId(null);
          return;
        }
        if (showThemePicker || showSortMenu || showMoveMenu || singleMoveItem) {
          e.stopPropagation();
          setShowThemePicker(false);
          setShowSortMenu(false);
          setShowMoveMenu(false);
          setSingleMoveItem(null);
          return;
        }
        e.stopPropagation();
        onClose();
        return;
      }

      if (inInput) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        const all = activeItems.map((i) => i.path);
        setSelectedPaths(all);
        setAnchorPath(all[0] ?? null);
        return;
      }

      if (e.key === "F2" && selectedItems.length === 1) {
        e.preventDefault();
        renameSubmittingRef.current = false;
        setRenamingPath(selectedItems[0].path);
        setRenameValue(selectedItems[0].name);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    renamingPath,
    editingTabId,
    showThemePicker,
    showSortMenu,
    showMoveMenu,
    singleMoveItem,
    activeItems,
    selectedItems,
    onClose,
  ]);

  // Auto-focus rename input
  useEffect(() => {
    if (!renamingPath) return;
    const item = rawItems.find((i) => i.path === renamingPath);
    const frame = window.requestAnimationFrame(() => {
      const input = renameInputRef.current;
      if (!input) return;
      input.focus();
      if (item && !item.is_dir && !item.is_shortcut) {
        const dotIdx = item.name.lastIndexOf(".");
        if (dotIdx > 0) {
          input.setSelectionRange(0, dotIdx);
          return;
        }
      }
      input.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [renamingPath, rawItems]);

  // Tab operations
  const handleAddTab = () => {
    const newTabId = `tab-${Date.now()}`;
    const newTab: FenceTab = {
      id: newTabId,
      title: `标签 ${fence.tabs.length + 1}`,
      mapped_path: null,
      item_paths: [],
    };
    onUpdateFence({
      ...fence,
      tabs: [...fence.tabs, newTab],
      active_tab_id: newTabId,
      collapsed: false,
    });
  };

  const handleCloseTab = (tabId: string) => {
    if (fence.tabs.length <= 1) return;
    const closingTab = fence.tabs.find((t) => t.id === tabId);
    const remaining = fence.tabs.filter((t) => t.id !== tabId);
    if (closingTab && !closingTab.mapped_path && closingTab.item_paths.length > 0) {
      const fallback = remaining.find((t) => !t.mapped_path);
      if (fallback) {
        fallback.item_paths = Array.from(
          new Set([...fallback.item_paths, ...closingTab.item_paths])
        );
      }
    }
    onUpdateFence({
      ...fence,
      tabs: remaining,
      active_tab_id:
        fence.active_tab_id === tabId ? remaining[0].id : fence.active_tab_id,
    });
  };

  const commitTabRename = () => {
    if (!editingTabId) return;
    const trimmed = editingTabTitle.trim();
    if (trimmed) {
      onUpdateFence({
        ...fence,
        tabs: fence.tabs.map((t) =>
          t.id === editingTabId ? { ...t, title: trimmed } : t
        ),
      });
    }
    setEditingTabId(null);
  };

  const applySort = (
    nextSortBy: SortBy,
    nextOrder: SortOrder,
    nextDirsFirst: boolean,
    nextAutoSort: boolean
  ) => {
    const resolvedSortBy: SortBy =
      nextAutoSort && nextSortBy === "manual" ? "name" : nextSortBy;

    let nextTabs = fence.tabs;
    if (
      !nextAutoSort &&
      activeTab &&
      !activeTab.mapped_path &&
      !isBrowsingSubfolder &&
      resolvedSortBy !== "manual"
    ) {
      const itemByPath = new Map(rawItems.map((i) => [i.path, i]));
      const orderedItems = sortDesktopItems(
        rawItems,
        resolvedSortBy,
        nextOrder,
        nextDirsFirst
      );
      const orderedSet = new Set(orderedItems.map((i) => i.path));
      const remainingPaths = activeTab.item_paths.filter(
        (p) => !orderedSet.has(p) && !itemByPath.has(p)
      );
      const sortedPaths = [
        ...orderedItems.map((i) => i.path),
        ...remainingPaths,
      ];
      nextTabs = fence.tabs.map((t) =>
        t.id === activeTab.id ? { ...t, item_paths: sortedPaths } : t
      );
    }

    onUpdateFence({
      ...fence,
      tabs: nextTabs,
      sort_by: resolvedSortBy,
      sort_order: nextOrder,
      sort_dirs_first: nextDirsFirst,
      auto_sort: nextAutoSort,
    });

    showToast(
      resolvedSortBy !== "manual"
        ? `${getSortLabel(resolvedSortBy, nextOrder)}${nextAutoSort ? " · 自动" : ""}`
        : "已恢复手动排序"
    );
  };

  // Manual reorder helpers (for non-mapped root tabs)
  const reorderItemToTarget = useCallback(
    (sourcePath: string, targetPath: string) => {
      if (!activeTab || activeTab.mapped_path || isBrowsingSubfolder) return;
      if (sourcePath === targetPath) return;

      // Build complete ordered path list starting from current visible order
      const visiblePaths = activeItems.map((i) => i.path);
      const visibleSet = new Set(visiblePaths);
      const hiddenPaths = activeTab.item_paths.filter((p) => !visibleSet.has(p));
      const combined = [...visiblePaths, ...hiddenPaths];

      const fromIdx = combined.indexOf(sourcePath);
      const toIdx = combined.indexOf(targetPath);
      if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;

      const nextPaths = [...combined];
      const [moved] = nextPaths.splice(fromIdx, 1);
      nextPaths.splice(toIdx, 0, moved);

      onUpdateFence({
        ...fence,
        auto_sort: false,
        sort_by: "manual",
        tabs: fence.tabs.map((t) =>
          t.id === activeTab.id ? { ...t, item_paths: nextPaths } : t
        ),
      });
    },
    [activeTab, isBrowsingSubfolder, activeItems, fence, onUpdateFence]
  );

  const nudgeItemOrder = (itemPath: string, delta: -1 | 1) => {
    if (!activeTab || activeTab.mapped_path || isBrowsingSubfolder) return;
    const idx = activeItems.findIndex((i) => i.path === itemPath);
    const targetIdx = idx + delta;
    if (idx < 0 || targetIdx < 0 || targetIdx >= activeItems.length) return;
    reorderItemToTarget(itemPath, activeItems[targetIdx].path);
  };

  // Pointer drag-to-reorder inside modal
  const handleItemPointerDown = (e: React.MouseEvent, item: DesktopItem) => {
    if (e.button !== 0 || renamingPath) return;
    if (isMappedOrSubfolder || searchQuery.trim()) return;
    if (
      (e.target as HTMLElement | null)?.closest(
        "button, input, .modal-item-actions, .modal-checkbox"
      )
    ) {
      return;
    }

    const startX = e.clientX;
    const startY = e.clientY;
    let dragging = false;
    let latestHoverPath: string | null = null;

    const onMouseMove = (ev: MouseEvent) => {
      if (!dragging) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) return;
        dragging = true;
      }
      const el = document.elementFromPoint(ev.clientX, ev.clientY) as
        | HTMLElement
        | null;
      const targetNode = el?.closest<HTMLElement>("[data-modal-item-path]");
      const targetPath = targetNode?.dataset.modalItemPath ?? null;
      latestHoverPath =
        targetPath && targetPath !== item.path ? targetPath : null;

      setDragState({
        item,
        x: ev.clientX,
        y: ev.clientY,
        hoverPath: latestHoverPath,
      });
    };

    const onMouseUp = () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      if (dragging) {
        setDragState(null);
        if (latestHoverPath) {
          reorderItemToTarget(item.path, latestHoverPath);
        }
      }
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  };

  const handleItemClick = (e: React.MouseEvent, item: DesktopItem) => {
    e.stopPropagation();
    if (renamingPath === item.path) return;

    const isCtrl = e.ctrlKey || e.metaKey;
    const isShift = e.shiftKey;

    if (isShift) {
      const targetIdx = activeItems.findIndex((i) => i.path === item.path);
      const anchorIdx = anchorPath
        ? activeItems.findIndex((i) => i.path === anchorPath)
        : 0;
      const fromIdx = anchorIdx >= 0 ? anchorIdx : 0;
      if (targetIdx >= 0) {
        const start = Math.min(fromIdx, targetIdx);
        const end = Math.max(fromIdx, targetIdx);
        setSelectedPaths(activeItems.slice(start, end + 1).map((i) => i.path));
      }
      return;
    }

    if (isCtrl) {
      setSelectedPaths((prev) =>
        prev.includes(item.path)
          ? prev.filter((p) => p !== item.path)
          : [...prev, item.path]
      );
      setAnchorPath(item.path);
      return;
    }

    setSelectedPaths([item.path]);
    setAnchorPath(item.path);
  };

  const toggleItemSelection = (e: React.MouseEvent, itemPath: string) => {
    e.stopPropagation();
    setSelectedPaths((prev) =>
      prev.includes(itemPath)
        ? prev.filter((p) => p !== itemPath)
        : [...prev, itemPath]
    );
    setAnchorPath(itemPath);
  };

  const handleItemDoubleClick = (e: React.MouseEvent, item: DesktopItem) => {
    e.stopPropagation();
    if (renamingPath === item.path) return;
    if (item.is_dir && activeTab) {
      setSearchQuery("");
      setBrowseStacks((prev) => ({
        ...prev,
        [activeTab.id]: [
          ...(prev[activeTab.id] ?? []),
          { name: item.name, path: item.path },
        ],
      }));
      return;
    }
    onOpenItem(item.path);
  };

  const commitItemRename = async (item: DesktopItem) => {
    if (renameSubmittingRef.current) return;
    renameSubmittingRef.current = true;
    const trimmed = renameValue.trim();
    setRenamingPath(null);
    if (!trimmed || trimmed === item.name || !activeTab) {
      renameSubmittingRef.current = false;
      return;
    }
    try {
      const newPath = await onRenameItem(
        item,
        trimmed,
        fence.id,
        activeTab,
        isBrowsingSubfolder
      );
      if (newPath && isBrowsingSubfolder && currentBrowseFolder) {
        await loadBrowseFolder(currentBrowseFolder.path);
      }
      showToast("已重命名");
    } catch (err) {
      showToast(String(err), 2400);
    } finally {
      renameSubmittingRef.current = false;
    }
  };

  const handleExecuteMove = async (
    items: DesktopItem[],
    target: MoveTargetOption
  ) => {
    if (!activeTab || items.length === 0) return;
    setShowMoveMenu(false);
    setSingleMoveItem(null);
    await onMoveItemsToTarget(
      items,
      fence.id,
      activeTab,
      target.fenceId,
      target.tabId,
      isBrowsingSubfolder
    );
    setSelectedPaths([]);
    if (isBrowsingSubfolder && currentBrowseFolder) {
      await loadBrowseFolder(currentBrowseFolder.path);
    }
    showToast(`已移动 ${items.length} 项到「${target.tabTitle}」`);
  };

  const handleExecuteRestore = async (items: DesktopItem[]) => {
    if (!activeTab || isMappedOrSubfolder || items.length === 0) return;
    await onRestoreItemsToDesktop(items, fence.id, activeTab.id);
    setSelectedPaths([]);
    showToast(`已将 ${items.length} 项移回桌面`);
  };

  const handleExecuteDelete = async (items: DesktopItem[]) => {
    if (!activeTab || items.length === 0) return;
    await onDeleteItems(items, fence.id, activeTab, isBrowsingSubfolder);
    setSelectedPaths([]);
    if (isBrowsingSubfolder && currentBrowseFolder) {
      await loadBrowseFolder(currentBrowseFolder.path);
    }
    showToast(`已将 ${items.length} 项移入回收站`);
  };

  // Compute modal placement centered on the monitor containing this fence
  const renderScale = getFenceRenderScale(
    fence,
    overlayBounds.monitors,
    overlayBounds.window_scale
  );
  const modalBoxStyle = useMemo<React.CSSProperties>(() => {
    const monitors = overlayBounds.monitors;
    let monLeft = 0;
    let monTop = 0;
    let monW = window.innerWidth || overlayBounds.width || 1280;
    let monH = window.innerHeight || overlayBounds.height || 800;

    if (monitors && monitors.length > 0) {
      const cx = fence.x + (fence.width * renderScale) / 2;
      const cy = fence.y + ((fence.collapsed ? 40 : fence.height) * renderScale) / 2;
      const mon =
        monitors.find(
          (m) => cx >= m.x && cx <= m.x + m.width && cy >= m.y && cy <= m.y + m.height
        ) ??
        monitors.find((m) => m.is_primary) ??
        monitors[0];
      monLeft = mon.x - overlayBounds.origin_x;
      monTop = mon.y - overlayBounds.origin_y;
      monW = mon.width;
      monH = mon.height;
    }

    const baseW = Math.min(820, Math.max(520, Math.floor((monW - 64) / renderScale)));
    const baseH = Math.min(600, Math.max(400, Math.floor((monH - 64) / renderScale)));
    const visualW = baseW * renderScale;
    const visualH = baseH * renderScale;
    const left = Math.round(monLeft + (monW - visualW) / 2);
    const top = Math.round(monTop + (monH - visualH) / 2);

    return {
      left,
      top,
      width: baseW,
      height: baseH,
      transform: renderScale !== 1 ? `scale(${renderScale})` : undefined,
      transformOrigin: renderScale !== 1 ? "top left" : undefined,
      "--fence-accent": theme.accent,
      "--modal-icon-size": `${safeIconSize}px`,
      "--modal-grid-min": `${Math.max(76, safeIconSize + 44)}px`,
    } as React.CSSProperties;
  }, [fence, overlayBounds, renderScale, theme.accent, safeIconSize]);

  const allSelected =
    activeItems.length > 0 && selectedPaths.length === activeItems.length;
  const canReorder = !isMappedOrSubfolder && !searchQuery.trim();

  return (
    <div
      className={`fence-modal-backdrop ${
        theme.isLight ? "fence-theme-light" : "fence-theme-dark"
      }`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div
        className={`fence-modal-dialog ${
          theme.isLight ? "fence-modal-light" : "fence-modal-dark"
        }`}
        style={modalBoxStyle}
        onClick={() => {
          setShowThemePicker(false);
          setShowSortMenu(false);
          setShowMoveMenu(false);
          setSingleMoveItem(null);
        }}
      >
        {/* Header: Tabs & Quick Controls */}
        <div className="fence-modal-header">
          <div className="fence-modal-tabs">
            {fence.tabs.map((tab) => {
              const isActive = activeTab?.id === tab.id;
              const count = (itemsByTab[tab.id] ?? []).length;
              return (
                <div
                  key={tab.id}
                  className={`fence-modal-tab ${isActive ? "active" : ""}`}
                  onClick={() => {
                    if (isActive && isBrowsingSubfolder) {
                      setBrowseStacks((prev) => ({ ...prev, [tab.id]: [] }));
                    } else {
                      onUpdateFence({
                        ...fence,
                        active_tab_id: tab.id,
                        collapsed: false,
                      });
                    }
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    setEditingTabId(tab.id);
                    setEditingTabTitle(tab.title);
                  }}
                  title={
                    tab.mapped_path
                      ? `映射目录: ${tab.mapped_path}`
                      : "双击重命名标签"
                  }
                >
                  {tab.mapped_path && (
                    <FolderOpen size={12} className="mapped-badge" />
                  )}
                  {editingTabId === tab.id ? (
                    <input
                      className="tab-rename-input"
                      value={editingTabTitle}
                      autoFocus
                      onChange={(e) => setEditingTabTitle(e.target.value)}
                      onBlur={commitTabRename}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") commitTabRename();
                        if (e.key === "Escape") setEditingTabId(null);
                      }}
                    />
                  ) : (
                    <span className="fence-modal-tab-title">{tab.title}</span>
                  )}
                  <span className="fence-modal-tab-count">{count}</span>
                  {fence.tabs.length > 1 && (
                    <button
                      className="tab-close-btn"
                      title="关闭标签"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleCloseTab(tab.id);
                      }}
                    >
                      ×
                    </button>
                  )}
                </div>
              );
            })}
            <button
              className="fence-modal-icon-btn"
              title="新建子标签"
              onClick={handleAddTab}
            >
              <Plus size={15} />
            </button>
          </div>

          <div className="fence-modal-header-actions">
            <button
              className={`fence-modal-icon-btn ${locked ? "active" : ""}`}
              title={locked ? "已锁定分区位置（点击解锁）" : "锁定分区位置与大小"}
              onClick={() => onUpdateFence({ ...fence, locked: !locked })}
            >
              {locked ? <Lock size={14} /> : <Unlock size={14} />}
            </button>

            <div className="fence-modal-popover-anchor">
              <button
                className={`fence-modal-icon-btn ${showThemePicker ? "active" : ""}`}
                title="切换分区主题色"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowThemePicker((v) => !v);
                  setShowSortMenu(false);
                }}
              >
                <Palette size={14} />
              </button>
              {showThemePicker && (
                <div
                  className="fence-modal-popover"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="theme-picker-title">分区主题配色</div>
                  <div className="theme-swatch-grid">
                    {FENCE_THEMES.map((t) => {
                      const isSelected = t.id === selectedThemeId;
                      return (
                        <button
                          key={t.id}
                          className={`theme-swatch ${isSelected ? "active" : ""} ${
                            t.isLight ? "light-swatch" : ""
                          } ${t.id === "auto" ? "auto-swatch" : ""}`}
                          style={{ background: t.swatch }}
                          title={t.name}
                          onClick={() => {
                            onUpdateFence({ ...fence, theme: t.id });
                            setShowThemePicker(false);
                          }}
                        >
                          {isSelected && <Check size={12} strokeWidth={3} />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            <button
              className="fence-modal-icon-btn close-btn"
              title="关闭 (Esc)"
              onClick={onClose}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Toolbar: Search, Sort, View Mode, Icon Size */}
        <div className="fence-modal-toolbar">
          <div className="fence-modal-search">
            <Search size={14} className="search-icon" />
            <input
              type="text"
              placeholder="搜索当前分区内的文件..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            {searchQuery && (
              <button
                className="search-clear-btn"
                onClick={() => setSearchQuery("")}
                title="清空搜索"
              >
                <X size={12} />
              </button>
            )}
          </div>

          <div className="fence-modal-toolbar-right">
            <button
              className={`fence-modal-pill-btn ${allSelected ? "active" : ""}`}
              title={allSelected ? "取消全选" : "全选当前列表 (Ctrl+A)"}
              onClick={() => {
                if (allSelected) {
                  setSelectedPaths([]);
                } else {
                  setSelectedPaths(activeItems.map((i) => i.path));
                }
              }}
            >
              {allSelected ? <CheckSquare size={13} /> : <Square size={13} />}
              <span>{allSelected ? "取消全选" : "全选"}</span>
            </button>

            <div className="fence-modal-popover-anchor">
              <button
                className={`fence-modal-pill-btn ${
                  sortBy !== "manual" ? "active" : ""
                }`}
                onClick={(e) => {
                  e.stopPropagation();
                  setShowSortMenu((v) => !v);
                  setShowThemePicker(false);
                }}
              >
                <ArrowUpDown size={13} />
                <span>{getSortLabel(sortBy, sortOrder)}</span>
              </button>
              {showSortMenu && (
                <div
                  className="fence-modal-popover sort-menu-popover"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="sort-popover-title">排序方式</div>
                  <button
                    className={`sort-option-row ${sortBy === "manual" ? "active" : ""}`}
                    onClick={() => {
                      applySort("manual", sortOrder, sortDirsFirst, false);
                      setShowSortMenu(false);
                    }}
                  >
                    <span>手动排序</span>
                    <span className="sort-option-meta">
                      {sortBy === "manual" ? "✓" : ""}
                    </span>
                  </button>
                  {SORT_OPTIONS.map((opt) => {
                    const isActive = sortBy === opt.value;
                    return (
                      <button
                        key={opt.value}
                        className={`sort-option-row ${isActive ? "active" : ""}`}
                        onClick={() => {
                          const nextOrder: SortOrder = isActive
                            ? sortOrder === "asc"
                              ? "desc"
                              : "asc"
                            : opt.value === "modified" || opt.value === "size"
                            ? "desc"
                            : "asc";
                          applySort(opt.value, nextOrder, sortDirsFirst, autoSort);
                          setShowSortMenu(false);
                        }}
                      >
                        <span>{opt.label}</span>
                        <span className="sort-option-meta">
                          {isActive ? (sortOrder === "asc" ? "↑" : "↓") : ""}
                        </span>
                      </button>
                    );
                  })}
                  <div className="sort-popover-divider" />
                  <button
                    className={`sort-option-row ${sortDirsFirst ? "active" : ""}`}
                    onClick={() =>
                      applySort(sortBy, sortOrder, !sortDirsFirst, autoSort)
                    }
                  >
                    <span>文件夹优先</span>
                    <span className="sort-option-meta">
                      {sortDirsFirst ? "✓" : ""}
                    </span>
                  </button>
                  <button
                    className={`sort-option-row ${autoSort ? "active" : ""}`}
                    onClick={() =>
                      applySort(sortBy, sortOrder, sortDirsFirst, !autoSort)
                    }
                  >
                    <span>保持自动排序</span>
                    <span className="sort-option-meta">{autoSort ? "✓" : ""}</span>
                  </button>
                </div>
              )}
            </div>

            <div className="fence-modal-size-control" title="调整此分区图标大小">
              <span>图标</span>
              <input
                type="range"
                min={20}
                max={64}
                step={2}
                value={safeIconSize}
                onChange={(e) =>
                  onChangeIconSize(fence.id, Number(e.target.value))
                }
              />
              <span className="size-val">{safeIconSize}</span>
            </div>

            <div className="fence-modal-view-toggle">
              <button
                className={viewMode === "grid" ? "active" : ""}
                title="图标网格视图"
                onClick={() => onUpdateFence({ ...fence, view_mode: "grid" })}
              >
                <LayoutGrid size={14} />
              </button>
              <button
                className={viewMode === "list" ? "active" : ""}
                title="详细列表视图"
                onClick={() => onUpdateFence({ ...fence, view_mode: "list" })}
              >
                <List size={14} />
              </button>
            </div>
          </div>
        </div>

        {/* Subfolder Breadcrumb Bar */}
        {isBrowsingSubfolder && currentBrowseFolder && (
          <div className="fence-modal-breadcrumb">
            <button
              className="breadcrumb-back-btn"
              title="返回上一级"
              onClick={() => {
                if (!activeTab) return;
                setBrowseStacks((prev) => ({
                  ...prev,
                  [activeTab.id]: (prev[activeTab.id] ?? []).slice(0, -1),
                }));
              }}
            >
              <ArrowLeft size={13} />
            </button>
            <div className="breadcrumb-trail">
              <button
                className="breadcrumb-crumb"
                onClick={() =>
                  activeTab &&
                  setBrowseStacks((prev) => ({ ...prev, [activeTab.id]: [] }))
                }
              >
                {activeTab?.title ?? "根目录"}
              </button>
              {currentStack.map((crumb, idx) => {
                const isLast = idx === currentStack.length - 1;
                return (
                  <React.Fragment key={crumb.path}>
                    <ChevronRight size={11} className="breadcrumb-sep" />
                    <button
                      className={`breadcrumb-crumb ${isLast ? "current" : ""}`}
                      onClick={() =>
                        !isLast &&
                        activeTab &&
                        setBrowseStacks((prev) => ({
                          ...prev,
                          [activeTab.id]: (prev[activeTab.id] ?? []).slice(
                            0,
                            idx + 1
                          ),
                        }))
                      }
                    >
                      {crumb.name}
                    </button>
                  </React.Fragment>
                );
              })}
            </div>
            <button
              className="breadcrumb-open-btn"
              title="在资源管理器中打开此文件夹"
              onClick={() => onOpenItem(currentBrowseFolder.path)}
            >
              <ExternalLink size={13} />
            </button>
          </div>
        )}

        {/* Batch Selection Action Bar */}
        {selectedItems.length > 0 && (
          <div className="fence-modal-batch-bar">
            <span className="batch-count">已选中 {selectedItems.length} 项</span>
            <div className="batch-actions">
              {moveTargetOptions.length > 0 && (
                <div className="fence-modal-popover-anchor">
                  <button
                    className="fence-modal-pill-btn primary"
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowMoveMenu((v) => !v);
                    }}
                  >
                    <ArrowRightLeft size={13} />
                    <span>移动到分区 / 标签</span>
                  </button>
                  {showMoveMenu && (
                    <div
                      className="fence-modal-popover move-target-popover"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="sort-popover-title">选择目标分区 / 标签</div>
                      {moveTargetOptions.map((opt) => (
                        <button
                          key={`${opt.fenceId}:${opt.tabId}`}
                          className="sort-option-row"
                          onClick={() => handleExecuteMove(selectedItems, opt)}
                        >
                          <span className="move-target-label">
                            {opt.fenceId === fence.id
                              ? `当前分区 · ${opt.tabTitle}`
                              : `${opt.fenceTitle}${
                                  opt.tabTitle !== opt.fenceTitle
                                    ? ` · ${opt.tabTitle}`
                                    : ""
                                }`}
                          </span>
                          {opt.mappedPath && (
                            <FolderOpen size={11} className="mapped-badge" />
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {selectedItems.length === 1 && (
                <button
                  className="fence-modal-pill-btn"
                  onClick={() => {
                    renameSubmittingRef.current = false;
                    setRenamingPath(selectedItems[0].path);
                    setRenameValue(selectedItems[0].name);
                  }}
                >
                  <Pencil size={13} />
                  <span>重命名</span>
                </button>
              )}

              {!isMappedOrSubfolder && (
                <button
                  className="fence-modal-pill-btn"
                  onClick={() => handleExecuteRestore(selectedItems)}
                >
                  <LogOut size={13} />
                  <span>移回桌面</span>
                </button>
              )}

              <button
                className="fence-modal-pill-btn danger"
                onClick={() => handleExecuteDelete(selectedItems)}
              >
                <Trash2 size={13} />
                <span>移入回收站</span>
              </button>

              <button
                className="fence-modal-pill-btn ghost"
                onClick={() => setSelectedPaths([])}
              >
                取消
              </button>
            </div>
          </div>
        )}

        {/* Main Item Body */}
        <div
          className="fence-modal-body"
          onClick={() => setSelectedPaths([])}
        >
          {browseLoading ? (
            <div className="fence-empty">正在读取文件夹...</div>
          ) : activeItems.length === 0 ? (
            <div className="fence-empty">
              {searchQuery ? "未找到匹配的文件" : "当前分区暂无内容"}
            </div>
          ) : viewMode === "grid" ? (
            <div className="fence-modal-grid">
              {activeItems.map((item) => {
                const isSelected = selectedPathSet.has(item.path);
                const isDragging = dragState?.item.path === item.path;
                const isDropTarget = dragState?.hoverPath === item.path;
                const isRenaming = renamingPath === item.path;

                return (
                  <div
                    key={item.path}
                    data-modal-item-path={item.path}
                    className={`modal-grid-item ${isSelected ? "selected" : ""} ${
                      isDragging ? "is-dragging" : ""
                    } ${isDropTarget ? "is-drop-target" : ""}`}
                    onMouseDown={(e) => handleItemPointerDown(e, item)}
                    onClick={(e) => handleItemClick(e, item)}
                    onDoubleClick={(e) => handleItemDoubleClick(e, item)}
                    onContextMenu={(e) => {
                      if (!activeTab) return;
                      e.preventDefault();
                      e.stopPropagation();
                      onContextMenuItem(item, fence.id, activeTab, isBrowsingSubfolder);
                    }}
                    title={item.path}
                  >
                    <button
                      className={`modal-checkbox ${isSelected ? "checked" : ""}`}
                      title="勾选以批量操作"
                      onClick={(e) => toggleItemSelection(e, item.path)}
                    >
                      {isSelected && <Check size={11} strokeWidth={3} />}
                    </button>

                    <div className="modal-grid-icon">
                      {item.icon_base64 ? (
                        <img src={item.icon_base64} alt="" draggable={false} />
                      ) : item.is_dir ? (
                        <FolderIcon size={safeIconSize} color="#fbbf24" />
                      ) : (
                        <FileIcon size={safeIconSize} color="#94a3b8" />
                      )}
                    </div>

                    {isRenaming ? (
                      <input
                        ref={renameInputRef}
                        className="modal-rename-input"
                        value={renameValue}
                        onClick={(e) => e.stopPropagation()}
                        onDoubleClick={(e) => e.stopPropagation()}
                        onChange={(e) => setRenameValue(e.target.value)}
                        onBlur={() => commitItemRename(item)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            commitItemRename(item);
                          } else if (e.key === "Escape") {
                            e.preventDefault();
                            setRenamingPath(null);
                          }
                        }}
                      />
                    ) : (
                      <div className="modal-grid-name">{item.name}</div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="fence-modal-list">
              {activeItems.map((item, idx) => {
                const isSelected = selectedPathSet.has(item.path);
                const isDragging = dragState?.item.path === item.path;
                const isDropTarget = dragState?.hoverPath === item.path;
                const isRenaming = renamingPath === item.path;

                return (
                  <div
                    key={item.path}
                    data-modal-item-path={item.path}
                    className={`modal-list-row ${isSelected ? "selected" : ""} ${
                      isDragging ? "is-dragging" : ""
                    } ${isDropTarget ? "is-drop-target" : ""}`}
                    onMouseDown={(e) => handleItemPointerDown(e, item)}
                    onClick={(e) => handleItemClick(e, item)}
                    onDoubleClick={(e) => handleItemDoubleClick(e, item)}
                    onContextMenu={(e) => {
                      if (!activeTab) return;
                      e.preventDefault();
                      e.stopPropagation();
                      onContextMenuItem(item, fence.id, activeTab, isBrowsingSubfolder);
                    }}
                  >
                    <button
                      className={`modal-checkbox inline ${
                        isSelected ? "checked" : ""
                      }`}
                      onClick={(e) => toggleItemSelection(e, item.path)}
                    >
                      {isSelected && <Check size={11} strokeWidth={3} />}
                    </button>

                    {canReorder && (
                      <span className="modal-drag-handle" title="按住拖拽排序">
                        <GripVertical size={13} />
                      </span>
                    )}

                    <div className="modal-list-icon">
                      {item.icon_base64 ? (
                        <img src={item.icon_base64} alt="" draggable={false} />
                      ) : item.is_dir ? (
                        <FolderIcon size={20} color="#fbbf24" />
                      ) : (
                        <FileIcon size={20} color="#94a3b8" />
                      )}
                    </div>

                    <div className="modal-list-main">
                      {isRenaming ? (
                        <input
                          ref={renameInputRef}
                          className="modal-rename-input list"
                          value={renameValue}
                          onClick={(e) => e.stopPropagation()}
                          onDoubleClick={(e) => e.stopPropagation()}
                          onChange={(e) => setRenameValue(e.target.value)}
                          onBlur={() => commitItemRename(item)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              commitItemRename(item);
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              setRenamingPath(null);
                            }
                          }}
                        />
                      ) : (
                        <span className="modal-list-name" title={item.name}>
                          {item.name}
                        </span>
                      )}
                      <span className="modal-list-meta">
                        {item.is_dir
                          ? "文件夹"
                          : item.is_shortcut
                          ? "快捷方式"
                          : item.ext
                          ? item.ext.toUpperCase()
                          : "文件"}
                        {!item.is_dir && item.size > 0
                          ? ` · ${formatFileSize(item.size)}`
                          : ""}
                      </span>
                    </div>

                    <div
                      className="modal-item-actions"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {canReorder && (
                        <>
                          <button
                            className="modal-row-btn"
                            title="上移一位"
                            disabled={idx === 0}
                            onClick={() => nudgeItemOrder(item.path, -1)}
                          >
                            <ArrowUp size={13} />
                          </button>
                          <button
                            className="modal-row-btn"
                            title="下移一位"
                            disabled={idx === activeItems.length - 1}
                            onClick={() => nudgeItemOrder(item.path, 1)}
                          >
                            <ArrowDown size={13} />
                          </button>
                        </>
                      )}
                      <button
                        className="modal-row-btn"
                        title="重命名 (F2)"
                        onClick={() => {
                          renameSubmittingRef.current = false;
                          setRenamingPath(item.path);
                          setRenameValue(item.name);
                        }}
                      >
                        <Pencil size={13} />
                      </button>
                      {moveTargetOptions.length > 0 && (
                        <div className="fence-modal-popover-anchor">
                          <button
                            className="modal-row-btn"
                            title="移动到其他分区/标签"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSingleMoveItem((prev) =>
                                prev?.path === item.path ? null : item
                              );
                            }}
                          >
                            <ArrowRightLeft size={13} />
                          </button>
                          {singleMoveItem?.path === item.path && (
                            <div
                              className="fence-modal-popover move-target-popover row-popover"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="sort-popover-title">移动到...</div>
                              {moveTargetOptions.map((opt) => (
                                <button
                                  key={`${opt.fenceId}:${opt.tabId}`}
                                  className="sort-option-row"
                                  onClick={() => handleExecuteMove([item], opt)}
                                >
                                  <span className="move-target-label">
                                    {opt.fenceId === fence.id
                                      ? `当前分区 · ${opt.tabTitle}`
                                      : `${opt.fenceTitle}${
                                          opt.tabTitle !== opt.fenceTitle
                                            ? ` · ${opt.tabTitle}`
                                            : ""
                                        }`}
                                  </span>
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                      {!isMappedOrSubfolder && (
                        <button
                          className="modal-row-btn"
                          title="移回桌面"
                          onClick={() => handleExecuteRestore([item])}
                        >
                          <LogOut size={13} />
                        </button>
                      )}
                      <button
                        className="modal-row-btn danger"
                        title="移入回收站"
                        onClick={() => handleExecuteDelete([item])}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer Hints & Status */}
        <div className="fence-modal-footer">
          <div className="fence-modal-hints">
            <span>共 {activeItems.length} 项</span>
            {canReorder && <span>· 拖拽图标可调整顺序</span>}
            <span>· 支持 Ctrl/Shift 多选、F2 重命名、右键系统菜单</span>
          </div>
          {activeTab?.mapped_path && (
            <button
              className="fence-modal-pill-btn ghost"
              onClick={() => onOpenItem(activeTab.mapped_path!)}
            >
              <ExternalLink size={12} />
              <span>打开映射目录</span>
            </button>
          )}
        </div>

        {toastMsg && <div className="fence-modal-toast">{toastMsg}</div>}
      </div>

      {/* Floating drag ghost while reordering inside modal */}
      {dragState && (
        <div
          className="drag-ghost modal-drag-ghost"
          style={{
            left: dragState.x - 32,
            top: dragState.y - 26,
          }}
        >
          <div className="item-icon">
            {dragState.item.icon_base64 ? (
              <img src={dragState.item.icon_base64} alt="" draggable={false} />
            ) : dragState.item.is_dir ? (
              <FolderIcon size={26} color="#fbbf24" />
            ) : (
              <FileIcon size={26} color="#94a3b8" />
            )}
          </div>
          <div className="item-name">{dragState.item.name}</div>
        </div>
      )}
    </div>
  );
};
