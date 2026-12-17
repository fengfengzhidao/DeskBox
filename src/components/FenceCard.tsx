import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  ArrowLeft,
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ExternalLink,
  File as FileIcon,
  Folder as FolderIcon,
  FolderOpen,
  LayoutGrid,
  List,
  Lock,
  MoreHorizontal,
  Palette,
  Play,
  Plus,
  Search,
  Unlock,
  X,
} from "lucide-react";
import {
  DesktopItem,
  Fence,
  FenceTab,
  MonitorBounds,
  SortBy,
  SortOrder,
} from "../types";
import {
  getFenceRenderScale,
  getMonitorScaleAtPoint,
  ResizeDir,
  snapFencePosition,
  snapFenceResize,
} from "../utils/snap";
import { getSortLabel, SORT_OPTIONS, sortDesktopItems } from "../utils/sort";
import { ResolvedTheme } from "../utils/systemTheme";
import {
  computeThemeAlpha,
  FENCE_THEMES,
  getSelectedThemeId,
  resolveFenceTheme,
} from "../utils/themes";

interface BrowseCrumb {
  name: string;
  path: string;
}

interface FenceCardProps {
  fence: Fence;
  otherFences: Fence[];
  originX?: number;
  originY?: number;
  monitors?: MonitorBounds[];
  windowScale?: number;
  opacity: number;
  iconSize: number;
  hideControls?: boolean;
  systemTheme: ResolvedTheme;
  isActiveFence: boolean;
  selectedPaths: string[];
  selectionAnchorPath: string | null;
  pendingRenamePath?: string | null;
  isExternalDragOver: boolean;
  externalHoverDirName?: string | null;
  draggingItemPaths: string[];
  hoverTargetItemPath: string | null;
  hoverDropIntoDirPath?: string | null;
  hoverTargetTabId: string | null;
  hoverTargetFenceId: string | null;
  itemsByTab: Record<string, DesktopItem[]>;
  onUpdate: (updated: Fence) => void;
  onChangeIconSize: (fenceId: string, size: number) => void;
  onSelectItems: (
    fenceId: string,
    paths: string[],
    anchorPath?: string | null
  ) => void;
  onActivateFence: (fenceId: string) => void;
  onConsumePendingRename?: () => void;
  onRenameItem: (
    item: DesktopItem,
    newName: string,
    fenceId: string,
    tab: FenceTab,
    isSubfolder: boolean
  ) => Promise<string | null>;
  onOpenItem: (path: string) => void;
  onStartPointerDrag: (
    e: React.MouseEvent,
    item: DesktopItem,
    dragItems: DesktopItem[],
    fenceId: string,
    tabId: string,
    fromFolder?: boolean
  ) => void;
  draggingTabId?: string | null;
  tabDropTarget?: {
    fenceId: string;
    tabId: string | null;
    insertAfter: boolean;
  } | null;
  onStartTabDrag?: (
    e: React.MouseEvent,
    fenceId: string,
    tab: FenceTab
  ) => void;
  onContextMenuItem: (
    x: number,
    y: number,
    item: DesktopItem,
    fenceId: string,
    tab: FenceTab,
    isSubfolder?: boolean
  ) => void;
  onOpenFenceMenu: (x: number, y: number, fenceId: string) => void;
  onOpenTabMenu: (x: number, y: number, fenceId: string, tab: FenceTab) => void;
  onOpenBodyMenu: (
    x: number,
    y: number,
    fenceId: string,
    tab: FenceTab,
    folderPath: string | null
  ) => void;
  onOpenFenceModal?: (fenceId: string) => void;
  onPopoverOpenChange?: (fenceId: string, open: boolean) => void;
  highlighted?: boolean;
}

export const FenceCard: React.FC<FenceCardProps> = ({
  fence,
  otherFences,
  originX = 0,
  originY = 0,
  monitors,
  windowScale = 1,
  opacity,
  iconSize,
  hideControls = false,
  systemTheme,
  isActiveFence,
  selectedPaths,
  selectionAnchorPath,
  pendingRenamePath,
  isExternalDragOver,
  externalHoverDirName,
  draggingItemPaths,
  hoverTargetItemPath,
  hoverDropIntoDirPath,
  hoverTargetTabId,
  hoverTargetFenceId,
  itemsByTab,
  onUpdate,
  onChangeIconSize,
  onSelectItems,
  onActivateFence,
  onConsumePendingRename,
  onRenameItem,
  onOpenItem,
  onStartPointerDrag,
  draggingTabId = null,
  tabDropTarget = null,
  onStartTabDrag,
  onContextMenuItem,
  onOpenFenceMenu,
  onOpenTabMenu,
  onOpenBodyMenu,
  onOpenFenceModal,
  onPopoverOpenChange,
  highlighted = false,
}) => {
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusToast, setStatusToast] = useState<string | null>(null);
  const [showThemePicker, setShowThemePicker] = useState(false);
  const [showSortMenu, setShowSortMenu] = useState(false);
  const [sortPopoverPos, setSortPopoverPos] = useState<{
    left: number;
    top: number;
  }>({ left: -9999, top: -9999 });
  const sortBtnRef = useRef<HTMLButtonElement | null>(null);
  const sortPopoverRef = useRef<HTMLDivElement | null>(null);
  const renderScale = getFenceRenderScale(fence, monitors, windowScale);

  // Marquee drag-box selection state
  const [marqueeRect, setMarqueeRect] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const marqueeJustEndedRef = useRef(false);

  // Inline item rename state
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const renameInputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const renameSubmittingRef = useRef(false);
  const renameStartedAtRef = useRef(0);
  const lastSelectedRef = useRef<{ path: string; at: number } | null>(null);
  const renameDelayTimerRef = useRef<number | null>(null);
  const pointerDownPosRef = useRef<{ x: number; y: number } | null>(null);

  // Per-tab folder drill-down stack
  const [browseStacks, setBrowseStacks] = useState<Record<string, BrowseCrumb[]>>(
    {}
  );
  const [browseItems, setBrowseItems] = useState<DesktopItem[]>([]);
  const [browseLoading, setBrowseLoading] = useState(false);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const iconSizeRef = useRef(iconSize);
  iconSizeRef.current = iconSize;
  const fenceIdRef = useRef(fence.id);
  fenceIdRef.current = fence.id;
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string, duration = 1400) => {
    setStatusToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setStatusToast(null);
    }, duration);
  }, []);

  const activeTab: FenceTab | undefined =
    fence.tabs.find((t) => t.id === fence.active_tab_id) ?? fence.tabs[0];
  const currentStack: BrowseCrumb[] = activeTab
    ? browseStacks[activeTab.id] ?? []
    : [];
  const currentBrowseFolder =
    currentStack.length > 0 ? currentStack[currentStack.length - 1] : null;
  const isBrowsingSubfolder = currentBrowseFolder !== null;

  const loadBrowseFolder = useCallback(async (folderPath: string) => {
    setBrowseLoading(true);
    try {
      const items = await invoke<DesktopItem[]>("get_mapped_folder_items", {
        folderPath,
      });
      setBrowseItems(items);
    } catch (err) {
      console.error("Failed to list folder:", err);
      setBrowseItems([]);
    } finally {
      setBrowseLoading(false);
    }
  }, []);

  // Load items whenever currentBrowseFolder changes
  useEffect(() => {
    if (!currentBrowseFolder) {
      setBrowseItems([]);
      return;
    }
    loadBrowseFolder(currentBrowseFolder.path);
  }, [currentBrowseFolder, loadBrowseFolder]);

  // Auto-refresh active subfolder on FS changes or explicit drop refresh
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

  // Per-fence Ctrl + Wheel icon zoom
  useEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      e.stopPropagation();
      const delta = e.deltaY < 0 ? 2 : -2;
      const next = Math.max(20, Math.min(64, iconSizeRef.current + delta));
      if (next !== iconSizeRef.current) {
        onChangeIconSize(fenceIdRef.current, next);
      }
      showToast(`图标 ${next}px`, 1200);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (renameDelayTimerRef.current !== null) {
        window.clearTimeout(renameDelayTimerRef.current);
      }
    };
  }, [onChangeIconSize, showToast]);

  // Close theme picker & sort popover when clicking outside or pressing Escape
  useEffect(() => {
    if (!showThemePicker && !showSortMenu) return;
    const close = () => {
      setShowThemePicker(false);
      setShowSortMenu(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [showThemePicker, showSortMenu]);

  // Keep overlay mouse capture active while portaled sort popover is open
  useEffect(() => {
    onPopoverOpenChange?.(fence.id, showSortMenu);
    return () => {
      if (showSortMenu) {
        onPopoverOpenChange?.(fence.id, false);
      }
    };
  }, [fence.id, showSortMenu, onPopoverOpenChange]);

  // Smart-position the portaled sort popover within the active monitor work area
  // (prefer above button; auto-flip below when near screen top; clamp inside monitor)
  useLayoutEffect(() => {
    if (!showSortMenu) return;
    const btn = sortBtnRef.current;
    const pop = sortPopoverRef.current;
    if (!btn || !pop) return;

    const btnRect = btn.getBoundingClientRect();
    const popW = (pop.offsetWidth || 176) * renderScale;
    const popH = (pop.offsetHeight || 260) * renderScale;
    const gap = 6;
    const pad = 8;

    // Determine active monitor bounds in overlay-local CSS coordinates
    let monLeft = 0;
    let monTop = 0;
    let monRight = window.innerWidth;
    let monBottom = window.innerHeight;
    if (monitors && monitors.length > 0) {
      const btnVx = btnRect.left + btnRect.width / 2 + originX;
      const btnVy = btnRect.top + btnRect.height / 2 + originY;
      const activeMon =
        monitors.find(
          (m) =>
            btnVx >= m.x &&
            btnVx <= m.x + m.width &&
            btnVy >= m.y &&
            btnVy <= m.y + m.height
        ) ?? monitors[0];
      monLeft = activeMon.x - originX;
      monTop = activeMon.y - originY;
      monRight = activeMon.x + activeMon.width - originX;
      monBottom = activeMon.y + activeMon.height - originY;
    }

    const spaceAbove = btnRect.top - monTop - pad;
    const spaceBelow = monBottom - btnRect.bottom - pad;

    let top: number;
    if (spaceAbove >= popH + gap) {
      top = btnRect.top - popH - gap;
    } else if (spaceBelow >= popH + gap) {
      top = btnRect.bottom + gap;
    } else if (spaceBelow > spaceAbove) {
      top = Math.min(monBottom - popH - pad, btnRect.bottom + gap);
    } else {
      top = Math.max(monTop + pad, btnRect.top - popH - gap);
    }
    top = Math.max(monTop + pad, Math.min(monBottom - popH - pad, top));

    let left = btnRect.right - popW;
    left = Math.max(monLeft + pad, Math.min(monRight - popW - pad, left));

    setSortPopoverPos({ left: Math.round(left), top: Math.round(top) });
  }, [showSortMenu, monitors, originX, originY, renderScale]);

  const sortBy: SortBy = (fence.sort_by as SortBy) || "manual";
  const sortOrder: SortOrder = (fence.sort_order as SortOrder) || "asc";
  const sortDirsFirst: boolean = fence.sort_dirs_first ?? true;
  const autoSort: boolean = Boolean(fence.auto_sort);

  const selectedPathSet = useMemo(() => new Set(selectedPaths), [selectedPaths]);
  const draggingPathSet = useMemo(
    () => new Set(draggingItemPaths),
    [draggingItemPaths]
  );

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

  const startRename = useCallback((item: DesktopItem) => {
    if (renameDelayTimerRef.current !== null) {
      window.clearTimeout(renameDelayTimerRef.current);
      renameDelayTimerRef.current = null;
    }
    renameSubmittingRef.current = false;
    renameStartedAtRef.current = Date.now();
    setRenamingPath(item.path);
    setRenameValue(item.name);
  }, []);

  // Auto-enter inline rename when a newly created folder/file appears in this fence
  useEffect(() => {
    if (!pendingRenamePath) return;
    const matched = rawItems.find(
      (i) => i.path.toLowerCase() === pendingRenamePath.toLowerCase()
    );
    if (matched) {
      startRename(matched);
      onConsumePendingRename?.();
    }
  }, [pendingRenamePath, rawItems, startRename, onConsumePendingRename]);

  const rawItemsRef = useRef(rawItems);
  rawItemsRef.current = rawItems;

  // Auto-focus, scroll into view, auto-size textarea, & select filename stem (excluding extension)
  useEffect(() => {
    if (!renamingPath) return;
    const targetItem = rawItemsRef.current.find((i) => i.path === renamingPath);
    const focusAndSelect = () => {
      const input = renameInputRef.current;
      if (!input) return;
      input.scrollIntoView({ block: "nearest" });
      if (input instanceof HTMLTextAreaElement) {
        input.style.height = "auto";
        input.style.height = `${input.scrollHeight}px`;
      }
      input.focus();
      if (targetItem && !targetItem.is_dir && !targetItem.is_shortcut) {
        const dotIdx = targetItem.name.lastIndexOf(".");
        if (dotIdx > 0) {
          input.setSelectionRange(0, dotIdx);
          return;
        }
      }
      input.select();
    };
    const frame = window.requestAnimationFrame(focusAndSelect);
    // Secondary pass after context-menu teardown so focus & selection reliably stick
    const timer = window.setTimeout(focusAndSelect, 45);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [renamingPath]);

  // F2 to rename single selected item; Ctrl+A to select all items in active fence
  useEffect(() => {
    if (renamingPath || fence.collapsed) return;

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || target?.isContentEditable) {
        return;
      }

      if (e.key === "F2" && selectedPaths.length === 1) {
        const matched = activeItems.find((i) => i.path === selectedPaths[0]);
        if (matched) {
          e.preventDefault();
          startRename(matched);
        }
        return;
      }

      if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === "a" &&
        isActiveFence &&
        activeItems.length > 0
      ) {
        e.preventDefault();
        const allPaths = activeItems.map((i) => i.path);
        onSelectItems(fence.id, allPaths, allPaths[0] ?? null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    selectedPaths,
    renamingPath,
    fence.collapsed,
    fence.id,
    isActiveFence,
    activeItems,
    startRename,
    onSelectItems,
  ]);

  const cancelRename = useCallback(() => {
    setRenamingPath(null);
    setRenameValue("");
  }, []);

  const commitItemRename = useCallback(
    async (item: DesktopItem, fromBlur = false) => {
      // Guard against transient blur caused by context-menu dismissal right as rename opens
      if (fromBlur && Date.now() - renameStartedAtRef.current < 150) {
        renameInputRef.current?.focus();
        return;
      }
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
      } catch (err) {
        showToast(String(err), 2400);
      } finally {
        renameSubmittingRef.current = false;
      }
    },
    [
      renameValue,
      activeTab,
      onRenameItem,
      fence.id,
      isBrowsingSubfolder,
      currentBrowseFolder,
      loadBrowseFolder,
      showToast,
    ]
  );

  const handleItemClick = (e: React.MouseEvent, item: DesktopItem) => {
    e.stopPropagation();
    if (renamingPath === item.path) return;

    // Ignore click if the pointer actually moved (drag gesture)
    if (pointerDownPosRef.current) {
      const dist = Math.hypot(
        e.clientX - pointerDownPosRef.current.x,
        e.clientY - pointerDownPosRef.current.y
      );
      if (dist > 5) return;
    }

    const now = Date.now();
    const isCtrl = e.ctrlKey || e.metaKey;
    const isShift = e.shiftKey;

    if (renameDelayTimerRef.current !== null) {
      window.clearTimeout(renameDelayTimerRef.current);
      renameDelayTimerRef.current = null;
    }

    if (isShift) {
      const targetIdx = activeItems.findIndex((i) => i.path === item.path);
      const anchorIdx = selectionAnchorPath
        ? activeItems.findIndex((i) => i.path === selectionAnchorPath)
        : -1;
      const fromIdx = anchorIdx >= 0 ? anchorIdx : 0;
      if (targetIdx >= 0) {
        const start = Math.min(fromIdx, targetIdx);
        const end = Math.max(fromIdx, targetIdx);
        const rangePaths = activeItems.slice(start, end + 1).map((i) => i.path);
        onSelectItems(
          fence.id,
          rangePaths,
          selectionAnchorPath ?? activeItems[fromIdx]?.path ?? item.path
        );
      }
      return;
    }

    if (isCtrl) {
      const exists = selectedPathSet.has(item.path);
      const next = exists
        ? selectedPaths.filter((p) => p !== item.path)
        : [...selectedPaths, item.path];
      onSelectItems(fence.id, next, item.path);
      lastSelectedRef.current = { path: item.path, at: now };
      return;
    }

    const isSoleSelected =
      selectedPaths.length === 1 && selectedPaths[0] === item.path;

    if (!isSoleSelected) {
      onSelectItems(fence.id, [item.path], item.path);
      lastSelectedRef.current = { path: item.path, at: now };
      return;
    }

    // Only clicking on the filename text of an already sole-selected item enters rename
    const clickedLabel = Boolean(
      (e.target as HTMLElement | null)?.closest(".item-name, .list-item-name")
    );
    if (!clickedLabel) return;

    const last = lastSelectedRef.current;
    const elapsed = last && last.path === item.path ? now - last.at : 999;
    if (elapsed > 350) {
      renameDelayTimerRef.current = window.setTimeout(() => {
        renameDelayTimerRef.current = null;
        startRename(item);
      }, 260);
    }
  };

  const handleBodyMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0 || renamingPath) return;
    const target = e.target as HTMLElement | null;
    if (
      target?.closest(
        ".desktop-item, .desktop-list-item, .item-rename-input, button, input"
      )
    ) {
      return;
    }
    const bodyEl = bodyRef.current;
    if (!bodyEl) return;

    onActivateFence(fence.id);
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const bodyRect = bodyEl.getBoundingClientRect();
    const startRelX =
      (startClientX - bodyRect.left) / renderScale + bodyEl.scrollLeft;
    const startRelY =
      (startClientY - bodyRect.top) / renderScale + bodyEl.scrollTop;
    const additive = e.ctrlKey || e.metaKey;
    const baseSelection = additive ? [...selectedPaths] : [];
    let activeMarquee = false;

    const onMouseMove = (ev: MouseEvent) => {
      const dist = Math.hypot(
        ev.clientX - startClientX,
        ev.clientY - startClientY
      );
      if (!activeMarquee && dist < 5) return;
      activeMarquee = true;

      const curRect = bodyEl.getBoundingClientRect();
      const curRelX =
        (ev.clientX - curRect.left) / renderScale + bodyEl.scrollLeft;
      const curRelY =
        (ev.clientY - curRect.top) / renderScale + bodyEl.scrollTop;

      const left = Math.min(startRelX, curRelX);
      const top = Math.min(startRelY, curRelY);
      const width = Math.abs(curRelX - startRelX);
      const height = Math.abs(curRelY - startRelY);
      setMarqueeRect({ left, top, width, height });

      const selLeft = Math.min(startClientX, ev.clientX);
      const selRight = Math.max(startClientX, ev.clientX);
      const selTop = Math.min(startClientY, ev.clientY);
      const selBottom = Math.max(startClientY, ev.clientY);

      const hitPaths: string[] = [];
      const nodes = bodyEl.querySelectorAll<HTMLElement>(
        "[data-selectable-path]"
      );
      nodes.forEach((node) => {
        const r = node.getBoundingClientRect();
        if (
          r.right >= selLeft &&
          r.left <= selRight &&
          r.bottom >= selTop &&
          r.top <= selBottom
        ) {
          const p = node.dataset.selectablePath;
          if (p) hitPaths.push(p);
        }
      });

      const merged = additive
        ? Array.from(new Set([...baseSelection, ...hitPaths]))
        : hitPaths;
      onSelectItems(fence.id, merged, merged[0] ?? null);
    };

    const onMouseUp = () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      if (activeMarquee) {
        marqueeJustEndedRef.current = true;
        setMarqueeRect(null);
      }
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  };

  const handleItemDoubleClick = (e: React.MouseEvent, item: DesktopItem) => {
    e.stopPropagation();
    if (renamingPath === item.path) return;
    if (renameDelayTimerRef.current !== null) {
      window.clearTimeout(renameDelayTimerRef.current);
      renameDelayTimerRef.current = null;
    }

    if (item.is_dir && activeTab) {
      // Drill down into folder right inside this fence card!
      setSearchQuery("");
      onSelectItems(fence.id, [], null);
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

  const handleNavigateBack = () => {
    if (!activeTab) return;
    onSelectItems(fence.id, [], null);
    setBrowseStacks((prev) => {
      const stack = prev[activeTab.id] ?? [];
      if (stack.length === 0) return prev;
      return { ...prev, [activeTab.id]: stack.slice(0, -1) };
    });
  };

  const handleNavigateCrumb = (index: number) => {
    if (!activeTab) return;
    onSelectItems(fence.id, [], null);
    setBrowseStacks((prev) => {
      const stack = prev[activeTab.id] ?? [];
      return {
        ...prev,
        [activeTab.id]: index < 0 ? [] : stack.slice(0, index + 1),
      };
    });
  };

  const dragOffset = useRef<{ dx: number; dy: number } | null>(null);
  const resizeStart = useRef<{
    dir: ResizeDir;
    mx: number;
    my: number;
    x: number;
    y: number;
    w: number;
    h: number;
  } | null>(null);

  const viewMode = fence.view_mode ?? "grid";
  const locked = Boolean(fence.locked);
  const selectedThemeId = getSelectedThemeId(fence.theme);
  const theme = resolveFenceTheme(fence.theme, systemTheme);

  const handleHeaderMouseDown = (e: React.MouseEvent) => {
    if (locked) return;
    if ((e.target as HTMLElement).closest("button, input, .fence-tab")) return;
    e.preventDefault();
    const startVisualW = Math.max(1, fence.width * renderScale);
    const grabRatioX = Math.max(
      0,
      Math.min(1, (e.clientX - (fence.x - originX)) / startVisualW)
    );
    const grabUnscaledY = (e.clientY - (fence.y - originY)) / renderScale;
    dragOffset.current = {
      dx: grabRatioX,
      dy: grabUnscaledY,
    };

    const currentW = fence.width;
    const currentH = fence.collapsed ? 40 : fence.height;

    const onMouseMove = (ev: MouseEvent) => {
      if (!dragOffset.current) return;
      const targetScale = getMonitorScaleAtPoint(
        ev.clientX + originX,
        ev.clientY + originY,
        monitors,
        windowScale
      );
      const rawX =
        ev.clientX + originX - dragOffset.current.dx * currentW * targetScale;
      const rawY = ev.clientY + originY - dragOffset.current.dy * targetScale;
      const snapped = snapFencePosition(
        rawX,
        rawY,
        currentW,
        currentH,
        window.innerWidth,
        window.innerHeight,
        otherFences,
        monitors,
        windowScale
      );
      onUpdate({
        ...fence,
        x: snapped.x,
        y: snapped.y,
      });
    };
    const onMouseUp = () => {
      dragOffset.current = null;
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  };

  const handleHeaderDoubleClick = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest("button, input, .fence-tab")) return;
    onOpenFenceModal?.(fence.id);
  };

  const handleResizeMouseDown =
    (dir: ResizeDir) => (e: React.MouseEvent) => {
      if (locked) return;
      e.preventDefault();
      e.stopPropagation();
      resizeStart.current = {
        dir,
        mx: e.clientX,
        my: e.clientY,
        x: fence.x,
        y: fence.y,
        w: fence.width,
        h: fence.height,
      };

      const onMouseMove = (ev: MouseEvent) => {
        if (!resizeStart.current) return;
        const { dir: activeDir, mx, my, x, y, w, h } = resizeStart.current;
        const snapped = snapFenceResize(
          activeDir,
          x,
          y,
          w,
          h,
          ev.clientX - mx,
          ev.clientY - my,
          window.innerWidth,
          window.innerHeight,
          otherFences,
          220,
          150,
          monitors,
          windowScale
        );

        onUpdate({
          ...fence,
          x: snapped.x,
          y: snapped.y,
          width: snapped.width,
          height: snapped.height,
        });
      };
      const onMouseUp = () => {
        resizeStart.current = null;
        window.removeEventListener("mousemove", onMouseMove);
        window.removeEventListener("mouseup", onMouseUp);
      };
      window.addEventListener("mousemove", onMouseMove);
      window.addEventListener("mouseup", onMouseUp);
    };

  const handleAddTab = () => {
    const newTabId = `tab-${Date.now()}`;
    const newTab: FenceTab = {
      id: newTabId,
      title: `标签 ${fence.tabs.length + 1}`,
      mapped_path: null,
      item_paths: [],
    };
    onUpdate({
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

    onUpdate({
      ...fence,
      tabs: remaining,
      active_tab_id:
        fence.active_tab_id === tabId ? remaining[0].id : fence.active_tab_id,
    });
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

    onUpdate({
      ...fence,
      tabs: nextTabs,
      sort_by: resolvedSortBy,
      sort_order: nextOrder,
      sort_dirs_first: nextDirsFirst,
      auto_sort: nextAutoSort,
    });

    if (resolvedSortBy !== "manual") {
      showToast(
        `${getSortLabel(resolvedSortBy, nextOrder)}${nextAutoSort ? " · 自动" : ""}`,
        1400
      );
    } else {
      showToast("已恢复手动排序", 1200);
    }
  };

  const commitRename = () => {
    if (!editingTabId) return;
    const trimmed = editingTitle.trim();
    if (trimmed) {
      onUpdate({
        ...fence,
        tabs: fence.tabs.map((t) =>
          t.id === editingTabId ? { ...t, title: trimmed } : t
        ),
      });
    }
    setEditingTabId(null);
  };

  const cardWidth = fence.width;
  const cardHeight = fence.collapsed ? 40 : fence.height;
  const effectiveAlpha = computeThemeAlpha(theme, opacity);
  const safeIconSize = Math.max(20, Math.min(64, Math.round(iconSize || 36)));
  const gridCellMin = Math.max(52, safeIconSize + 30);
  const itemFontSize = safeIconSize <= 26 ? 11 : safeIconSize >= 48 ? 13 : 12;
  const listIconSize = Math.round(Math.max(14, Math.min(34, safeIconSize * 0.5)));
  const listFontSize = Math.round(Math.max(11, Math.min(18, 9.5 + safeIconSize * 0.1)));
  const listPadY = Math.round(Math.max(3, Math.min(9, safeIconSize * 0.14)));
  const [r, g, b] = theme.rgb;
  const activeDropFolderPath =
    currentBrowseFolder?.path ?? activeTab?.mapped_path ?? undefined;

  return (
    <div
      ref={cardRef}
      className={`fence-card ${
        theme.isLight ? "fence-theme-light" : "fence-theme-dark"
      } ${
        isExternalDragOver || hoverTargetFenceId === fence.id
          ? "fence-drag-over"
          : ""
      } ${highlighted ? "fence-highlight-pulse" : ""}`}
      data-fence-id={fence.id}
      data-drop-fence-id={activeTab ? fence.id : undefined}
      data-drop-active-tab-id={
        activeTab && !activeDropFolderPath ? activeTab.id : undefined
      }
      data-drop-folder-path={activeDropFolderPath}
      style={
        {
          left: fence.x - originX,
          top: fence.y - originY,
          width: cardWidth,
          height: cardHeight,
          transform: renderScale !== 1 ? `scale(${renderScale})` : undefined,
          transformOrigin: renderScale !== 1 ? "top left" : undefined,
          backgroundColor: `rgba(${r}, ${g}, ${b}, ${effectiveAlpha})`,
          borderColor: theme.border,
          "--fence-accent": theme.accent,
          "--icon-size": `${safeIconSize}px`,
          "--grid-cell-min": `${gridCellMin}px`,
          "--item-font-size": `${itemFontSize}px`,
          "--list-icon-size": `${listIconSize}px`,
          "--list-font-size": `${listFontSize}px`,
          "--list-pad-y": `${listPadY}px`,
        } as React.CSSProperties
      }
      onMouseDown={(e) => {
        onActivateFence(fence.id);
        if (
          e.button === 0 &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.shiftKey &&
          !(e.target as HTMLElement | null)?.closest(
            ".desktop-item, .desktop-list-item, .item-rename-input, .list-item-rename-input"
          )
        ) {
          onSelectItems(fence.id, [], null);
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onOpenFenceMenu(e.clientX, e.clientY, fence.id);
      }}
    >
      {/* Top Header */}
      <div
        className={`fence-header ${locked ? "locked" : ""} ${
          tabDropTarget?.fenceId === fence.id && !tabDropTarget.tabId
            ? "tab-merge-target"
            : ""
        }`}
        onMouseDown={handleHeaderMouseDown}
        onDoubleClick={handleHeaderDoubleClick}
      >
        <div className="fence-header-left">
          {!hideControls && (
            <>
              <button
                className="header-icon-btn"
                title={fence.collapsed ? "展开分区" : "收起分区"}
                onClick={() => onUpdate({ ...fence, collapsed: !fence.collapsed })}
              >
                {fence.collapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
              </button>
              <button
                className={`header-icon-btn ${locked ? "is-locked" : ""}`}
                title={locked ? "已锁定位置（点击解锁）" : "锁定分区位置与大小"}
                onClick={() => onUpdate({ ...fence, locked: !locked })}
              >
                {locked ? <Lock size={13} /> : <Unlock size={13} />}
              </button>
            </>
          )}

          <div className="fence-tabs-scroll">
            {fence.tabs.map((tab) => {
              const isActive = activeTab?.id === tab.id;
              return (
                <div
                  key={tab.id}
                  className={`fence-tab ${isActive ? "active" : ""} ${
                    hoverTargetTabId === tab.id ? "tab-drag-over" : ""
                  } ${draggingTabId === tab.id ? "tab-dragging" : ""} ${
                    tabDropTarget?.fenceId === fence.id &&
                    tabDropTarget.tabId === tab.id
                      ? tabDropTarget.insertAfter
                        ? "tab-drop-after"
                        : "tab-drop-before"
                      : ""
                  }`}
                  data-drop-tab-id={tab.id}
                  data-drop-fence-id={fence.id}
                  data-drop-tab-folder-path={tab.mapped_path ?? undefined}
                  onMouseDown={(e) => {
                    if (e.button !== 0 || editingTabId === tab.id) return;
                    if (
                      (e.target as HTMLElement).closest(".tab-close-btn, input")
                    ) {
                      return;
                    }
                    onStartTabDrag?.(e, fence.id, tab);
                  }}
                  onClick={() => {
                    if (isActive && isBrowsingSubfolder) {
                      handleNavigateCrumb(-1);
                    } else {
                      onUpdate({ ...fence, active_tab_id: tab.id, collapsed: false });
                    }
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    setEditingTabId(tab.id);
                    setEditingTitle(tab.title);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onOpenTabMenu(e.clientX, e.clientY, fence.id, tab);
                  }}
                  title={
                    tab.mapped_path
                      ? `映射目录: ${tab.mapped_path}（拖拽可重排/合并/拆分）`
                      : "双击重命名 · 拖拽可重排/合并/拆分"
                  }
                >
                  {tab.mapped_path && (
                    <span className="mapped-badge">
                      <FolderOpen size={11} />
                    </span>
                  )}
                  {editingTabId === tab.id ? (
                    <input
                      className="tab-rename-input"
                      value={editingTitle}
                      autoFocus
                      onChange={(e) => setEditingTitle(e.target.value)}
                      onBlur={commitRename}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") commitRename();
                        if (e.key === "Escape") setEditingTabId(null);
                      }}
                    />
                  ) : (
                    <span className="fence-tab-title">{tab.title}</span>
                  )}
                  {fence.tabs.length > 1 && !fence.collapsed && !hideControls && (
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
          </div>
        </div>

        {!fence.collapsed && !hideControls && (
          <div className="fence-header-right">
            <button
              className="header-icon-btn"
              title="新建子标签 (Tab)"
              onClick={handleAddTab}
            >
              <Plus size={14} />
            </button>
            <button
              className={`header-icon-btn ${showThemePicker ? "active" : ""}`}
              title="切换分区主题色"
              onClick={(e) => {
                e.stopPropagation();
                setShowThemePicker((v) => !v);
              }}
            >
              <Palette size={13} />
            </button>
            <button
              className={`header-icon-btn ${showSearch ? "active" : ""}`}
              title="搜索分区内文件"
              onClick={() => {
                setShowSearch((v) => !v);
                if (showSearch) setSearchQuery("");
              }}
            >
              <Search size={13} />
            </button>
            <button
              className="header-icon-btn"
              title="更多操作"
              onClick={(e) => {
                e.stopPropagation();
                const rect = e.currentTarget.getBoundingClientRect();
                onOpenFenceMenu(rect.right - 160, rect.bottom + 4, fence.id);
              }}
            >
              <MoreHorizontal size={14} />
            </button>
          </div>
        )}
      </div>

      {/* Theme Picker Popover */}
      {!fence.collapsed && !hideControls && showThemePicker && (
        <div
          className="theme-picker-popover"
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
                    onUpdate({ ...fence, theme: t.id });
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

      {/* Folder Drill-Down Breadcrumb Bar */}
      {!fence.collapsed && isBrowsingSubfolder && currentBrowseFolder && (
        <div
          className="fence-breadcrumb"
          onContextMenu={(e) => {
            if (!activeTab) return;
            e.preventDefault();
            e.stopPropagation();
            onOpenBodyMenu(
              e.clientX,
              e.clientY,
              fence.id,
              activeTab,
              currentBrowseFolder.path
            );
          }}
        >
          <button
            className="breadcrumb-back-btn"
            title="返回上一级"
            onClick={handleNavigateBack}
          >
            <ArrowLeft size={12} />
          </button>
          <div className="breadcrumb-trail">
            <button
              className="breadcrumb-crumb"
              title="返回分区根目录"
              onClick={() => handleNavigateCrumb(-1)}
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
                    title={crumb.path}
                    onClick={() => !isLast && handleNavigateCrumb(idx)}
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
            <ExternalLink size={12} />
          </button>
        </div>
      )}

      {/* Inline Search Bar */}
      {!fence.collapsed && showSearch && (
        <div className="fence-search-bar">
          <input
            type="text"
            placeholder="搜索文件名..."
            value={searchQuery}
            autoFocus
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          {searchQuery && (
            <button
              className="header-icon-btn"
              onClick={() => setSearchQuery("")}
            >
              <X size={12} />
            </button>
          )}
        </div>
      )}

      {/* Body: Grid or List View */}
      {!fence.collapsed && (
        <>
          <div
            ref={bodyRef}
            className="fence-body"
            onMouseDown={handleBodyMouseDown}
            onClick={() => {
              if (marqueeJustEndedRef.current) {
                marqueeJustEndedRef.current = false;
                return;
              }
              if (!renamingPath) {
                onSelectItems(fence.id, [], null);
              }
            }}
            onContextMenu={(e) => {
              if (!activeTab) return;
              e.preventDefault();
              e.stopPropagation();
              onActivateFence(fence.id);
              onSelectItems(fence.id, [], null);
              onOpenBodyMenu(
                e.clientX,
                e.clientY,
                fence.id,
                activeTab,
                currentBrowseFolder?.path ?? activeTab.mapped_path ?? null
              );
            }}
          >
            {marqueeRect && (
              <div
                className="marquee-box"
                style={{
                  left: marqueeRect.left,
                  top: marqueeRect.top,
                  width: marqueeRect.width,
                  height: marqueeRect.height,
                }}
              />
            )}
            {browseLoading ? (
              <div className="fence-empty">正在读取文件夹...</div>
            ) : activeItems.length === 0 ? (
              <div className="fence-empty">
                {searchQuery
                  ? "未找到匹配文件"
                  : isBrowsingSubfolder
                  ? "此文件夹为空"
                  : "可将文件直接拖入此分区"}
              </div>
            ) : viewMode === "grid" ? (
              <div className="items-grid">
                {activeItems.map((item) => {
                  const isDraggingSelf = draggingPathSet.has(item.path);
                  const isDropIntoDir =
                    hoverDropIntoDirPath === item.path && !isDraggingSelf;
                  const isDropTarget =
                    hoverTargetItemPath === item.path &&
                    !isDraggingSelf &&
                    !isDropIntoDir;
                  const isSelected = selectedPathSet.has(item.path);
                  const isRenaming = renamingPath === item.path;
                  return (
                    <div
                      key={item.path}
                      className={`desktop-item ${
                        isSelected ? "selected" : ""
                      } ${
                        isDropIntoDir
                          ? "item-drop-into-folder"
                          : isDropTarget
                          ? "item-drag-over"
                          : ""
                      } ${isDraggingSelf ? "item-dragging" : ""}`}
                      data-selectable-path={item.path}
                      data-item-layout="grid"
                      data-item-path={
                        !isBrowsingSubfolder ? item.path : undefined
                      }
                      data-item-fence-id={
                        !isBrowsingSubfolder ? fence.id : undefined
                      }
                      data-item-tab-id={
                        !isBrowsingSubfolder ? activeTab?.id : undefined
                      }
                      data-drop-item-dir-path={item.is_dir ? item.path : undefined}
                      data-drop-item-dir-name={item.is_dir ? item.name : undefined}
                      onMouseDown={(e) => {
                        pointerDownPosRef.current = {
                          x: e.clientX,
                          y: e.clientY,
                        };
                        if (e.button !== 0 || isRenaming || !activeTab) {
                          return;
                        }
                        const isFromFolder = Boolean(
                          activeTab.mapped_path || isBrowsingSubfolder
                        );
                        const dragItems =
                          selectedPathSet.has(item.path) &&
                          selectedPaths.length > 1
                            ? activeItems.filter((it) =>
                                selectedPathSet.has(it.path)
                              )
                            : [item];
                        onStartPointerDrag(
                          e,
                          item,
                          dragItems,
                          fence.id,
                          activeTab.id,
                          isFromFolder
                        );
                      }}
                      onClick={(e) => handleItemClick(e, item)}
                      onDoubleClick={(e) => handleItemDoubleClick(e, item)}
                      onContextMenu={(e) => {
                        if (!activeTab) return;
                        e.preventDefault();
                        e.stopPropagation();
                        if (!selectedPathSet.has(item.path)) {
                          onSelectItems(fence.id, [item.path], item.path);
                        }
                        onContextMenuItem(
                          e.clientX,
                          e.clientY,
                          item,
                          fence.id,
                          activeTab,
                          isBrowsingSubfolder
                        );
                      }}
                      title={
                        item.is_dir
                          ? `${item.path}\n双击在分区内打开文件夹`
                          : item.path
                      }
                    >
                      <div
                        className={`item-icon ${
                          item.is_thumbnail ? "is-thumbnail" : ""
                        }`}
                      >
                        {item.icon_base64 ? (
                          <img
                            src={item.icon_base64}
                            alt={item.name}
                            draggable={false}
                          />
                        ) : item.is_dir ? (
                          <FolderIcon
                            size={Math.round(safeIconSize * 0.9)}
                            color="#fbbf24"
                          />
                        ) : (
                          <FileIcon
                            size={Math.round(safeIconSize * 0.9)}
                            color="#94a3b8"
                          />
                        )}
                        {item.is_thumbnail &&
                          [
                            "mp4",
                            "mkv",
                            "avi",
                            "mov",
                            "wmv",
                            "webm",
                            "m4v",
                            "flv",
                            "ts",
                          ].includes(item.ext.toLowerCase()) && (
                            <span className="thumb-video-badge">
                              <Play size={9} fill="currentColor" />
                            </span>
                          )}
                      </div>
                      {isRenaming ? (
                        <textarea
                          ref={(el) => {
                            renameInputRef.current = el;
                          }}
                          rows={1}
                          className="item-rename-input"
                          value={renameValue}
                          onChange={(e) => {
                            setRenameValue(e.target.value);
                            e.currentTarget.style.height = "auto";
                            e.currentTarget.style.height = `${e.currentTarget.scrollHeight}px`;
                          }}
                          autoFocus
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => e.stopPropagation()}
                          onDoubleClick={(e) => e.stopPropagation()}
                          onBlur={() => commitItemRename(item, true)}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === "Enter") {
                              e.preventDefault();
                              commitItemRename(item);
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              cancelRename();
                            }
                          }}
                        />
                      ) : (
                        <div className="item-name">{item.name}</div>
                      )}
                      {isDropIntoDir && (
                        <span className="drop-into-folder-badge">移入</span>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="items-list">
                {activeItems.map((item) => {
                  const isDraggingSelf = draggingPathSet.has(item.path);
                  const isDropIntoDir =
                    hoverDropIntoDirPath === item.path && !isDraggingSelf;
                  const isDropTarget =
                    hoverTargetItemPath === item.path &&
                    !isDraggingSelf &&
                    !isDropIntoDir;
                  const isSelected = selectedPathSet.has(item.path);
                  const isRenaming = renamingPath === item.path;
                  return (
                    <div
                      key={item.path}
                      className={`desktop-list-item ${
                        isSelected ? "selected" : ""
                      } ${
                        isDropIntoDir
                          ? "item-drop-into-folder"
                          : isDropTarget
                          ? "list-item-drag-over"
                          : ""
                      } ${isDraggingSelf ? "item-dragging" : ""}`}
                      data-selectable-path={item.path}
                      data-item-layout="list"
                      data-item-path={
                        !isBrowsingSubfolder ? item.path : undefined
                      }
                      data-item-fence-id={
                        !isBrowsingSubfolder ? fence.id : undefined
                      }
                      data-item-tab-id={
                        !isBrowsingSubfolder ? activeTab?.id : undefined
                      }
                      data-drop-item-dir-path={item.is_dir ? item.path : undefined}
                      data-drop-item-dir-name={item.is_dir ? item.name : undefined}
                      onMouseDown={(e) => {
                        pointerDownPosRef.current = {
                          x: e.clientX,
                          y: e.clientY,
                        };
                        if (e.button !== 0 || isRenaming || !activeTab) {
                          return;
                        }
                        const isFromFolder = Boolean(
                          activeTab.mapped_path || isBrowsingSubfolder
                        );
                        const dragItems =
                          selectedPathSet.has(item.path) &&
                          selectedPaths.length > 1
                            ? activeItems.filter((it) =>
                                selectedPathSet.has(it.path)
                              )
                            : [item];
                        onStartPointerDrag(
                          e,
                          item,
                          dragItems,
                          fence.id,
                          activeTab.id,
                          isFromFolder
                        );
                      }}
                      onClick={(e) => handleItemClick(e, item)}
                      onDoubleClick={(e) => handleItemDoubleClick(e, item)}
                      onContextMenu={(e) => {
                        if (!activeTab) return;
                        e.preventDefault();
                        e.stopPropagation();
                        if (!selectedPathSet.has(item.path)) {
                          onSelectItems(fence.id, [item.path], item.path);
                        }
                        onContextMenuItem(
                          e.clientX,
                          e.clientY,
                          item,
                          fence.id,
                          activeTab,
                          isBrowsingSubfolder
                        );
                      }}
                      title={
                        item.is_dir
                          ? `${item.path}\n双击在分区内打开文件夹`
                          : item.path
                      }
                    >
                      <div
                        className={`list-item-icon ${
                          item.is_thumbnail ? "is-thumbnail" : ""
                        }`}
                      >
                        {item.icon_base64 ? (
                          <img
                            src={item.icon_base64}
                            alt={item.name}
                            draggable={false}
                          />
                        ) : item.is_dir ? (
                          <FolderIcon size={Math.max(14, listIconSize - 2)} color="#fbbf24" />
                        ) : (
                          <FileIcon size={Math.max(14, listIconSize - 2)} color="#94a3b8" />
                        )}
                      </div>
                      {isRenaming ? (
                        <input
                          ref={(el) => {
                            renameInputRef.current = el;
                          }}
                          className="list-item-rename-input"
                          value={renameValue}
                          onChange={(e) => setRenameValue(e.target.value)}
                          autoFocus
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => e.stopPropagation()}
                          onDoubleClick={(e) => e.stopPropagation()}
                          onBlur={() => commitItemRename(item, true)}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === "Enter") {
                              e.preventDefault();
                              commitItemRename(item);
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              cancelRename();
                            }
                          }}
                        />
                      ) : (
                        <div className="list-item-name">{item.name}</div>
                      )}
                      {isDropIntoDir && (
                        <span className="drop-into-folder-pill">移入此文件夹</span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* External Drag-and-Drop Destination Banner */}
          {(isExternalDragOver || externalHoverDirName) && (
            <div
              className={`fence-drop-banner ${
                externalHoverDirName ? "is-folder" : "is-fence"
              }`}
            >
              {externalHoverDirName ? (
                <>
                  <FolderOpen size={13} />
                  <span>松手移入文件夹「{externalHoverDirName}」</span>
                </>
              ) : currentBrowseFolder ? (
                <>
                  <FolderOpen size={13} />
                  <span>松手移入文件夹「{currentBrowseFolder.name}」</span>
                </>
              ) : activeTab?.mapped_path ? (
                <>
                  <FolderOpen size={13} />
                  <span>松手移入目录「{activeTab.title}」</span>
                </>
              ) : (
                <span>松手移入分区「{activeTab?.title ?? ""}」</span>
              )}
            </div>
          )}

          {/* Subtle Bottom Footer Bar (keep fixed height in pure mode so body area stays identical) */}
          <div className="fence-footer">
            <div className="fence-footer-left">
              {statusToast !== null ? (
                <span className="icon-size-toast">{statusToast}</span>
              ) : selectedPaths.length > 1 ? (
                <span className="icon-size-toast">
                  已选 {selectedPaths.length} 项
                </span>
              ) : null}
            </div>
            {!hideControls && (
              <div className="fence-footer-right">
                  {activeTab && (
                    <div
                      className="sort-popover-anchor"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        ref={sortBtnRef}
                        className={`footer-icon-btn ${
                          autoSort && sortBy !== "manual" ? "active" : ""
                        }`}
                        title={
                          sortBy !== "manual"
                            ? `${getSortLabel(sortBy, sortOrder)}${
                                autoSort ? "（持续自动排序）" : ""
                              }`
                            : "排序方式"
                        }
                        onClick={() => {
                          setShowThemePicker(false);
                          setShowSortMenu((v) => !v);
                        }}
                      >
                        <ArrowUpDown size={13} />
                      </button>

                      {showSortMenu &&
                        createPortal(
                          <div
                            ref={sortPopoverRef}
                            className={`sort-popover ${
                              theme.isLight ? "sort-popover-light" : ""
                            }`}
                            style={{
                              left: sortPopoverPos.left,
                              top: sortPopoverPos.top,
                              transform:
                                renderScale !== 1
                                  ? `scale(${renderScale})`
                                  : undefined,
                              transformOrigin:
                                renderScale !== 1 ? "top left" : undefined,
                            }}
                            onClick={(e) => e.stopPropagation()}
                            onMouseDown={(e) => e.stopPropagation()}
                          >
                            <div className="sort-popover-title">排序方式</div>
                            {SORT_OPTIONS.map((opt) => {
                              const active = sortBy === opt.value;
                              return (
                                <button
                                  key={opt.value}
                                  className={`sort-popover-item ${
                                    active ? "active" : ""
                                  }`}
                                  onClick={() => {
                                    const nextOrder: SortOrder =
                                      active && sortOrder === "asc"
                                        ? "desc"
                                        : "asc";
                                    applySort(
                                      opt.value,
                                      nextOrder,
                                      sortDirsFirst,
                                      autoSort
                                    );
                                  }}
                                >
                                  <span>按{opt.label}</span>
                                  <span className="sort-popover-meta">
                                    {active
                                      ? sortOrder === "asc"
                                        ? "↑ 升序"
                                        : "↓ 降序"
                                      : ""}
                                  </span>
                                </button>
                              );
                            })}
                            <div className="sort-popover-sep" />
                            <button
                              className="sort-popover-item"
                              onClick={() =>
                                applySort(
                                  sortBy === "manual" ? "name" : sortBy,
                                  sortOrder === "asc" ? "desc" : "asc",
                                  sortDirsFirst,
                                  autoSort
                                )
                              }
                            >
                              <span>排序方向</span>
                              <span className="sort-popover-meta">
                                {sortOrder === "asc" ? "↑ 升序" : "↓ 降序"}
                              </span>
                            </button>
                            <button
                              className="sort-popover-item"
                              onClick={() =>
                                applySort(
                                  sortBy,
                                  sortOrder,
                                  !sortDirsFirst,
                                  autoSort
                                )
                              }
                            >
                              <span>文件夹置顶</span>
                              <span className="sort-popover-check">
                                {sortDirsFirst && <Check size={12} />}
                              </span>
                            </button>
                            {!activeTab.mapped_path && !isBrowsingSubfolder && (
                              <button
                                className="sort-popover-item"
                                onClick={() =>
                                  applySort(
                                    sortBy,
                                    sortOrder,
                                    sortDirsFirst,
                                    !autoSort
                                  )
                                }
                              >
                                <span>持续自动排序</span>
                                <span className="sort-popover-check">
                                  {autoSort && <Check size={12} />}
                                </span>
                              </button>
                            )}
                          </div>,
                          document.body
                        )}
                    </div>
                  )}
                  <button
                    className="footer-icon-btn"
                    title={
                      viewMode === "grid" ? "切换为列表视图" : "切换为图标网格视图"
                    }
                    onClick={() =>
                      onUpdate({
                        ...fence,
                        view_mode: viewMode === "grid" ? "list" : "grid",
                      })
                    }
                  >
                    {viewMode === "grid" ? (
                      <List size={14} />
                    ) : (
                      <LayoutGrid size={13} />
                    )}
                  </button>
                </div>
              )}
            </div>

          {!locked && (
            <>
              <div
                className="resize-edge resize-edge-t"
                onMouseDown={handleResizeMouseDown("t")}
              />
              <div
                className="resize-edge resize-edge-b"
                onMouseDown={handleResizeMouseDown("b")}
              />
              <div
                className="resize-edge resize-edge-l"
                onMouseDown={handleResizeMouseDown("l")}
              />
              <div
                className="resize-edge resize-edge-r"
                onMouseDown={handleResizeMouseDown("r")}
              />
              <div
                className="resize-handle resize-handle-tl"
                onMouseDown={handleResizeMouseDown("tl")}
              />
              <div
                className="resize-handle resize-handle-tr"
                onMouseDown={handleResizeMouseDown("tr")}
              />
              <div
                className="resize-handle resize-handle-br"
                onMouseDown={handleResizeMouseDown("br")}
              />
              <div
                className="resize-handle resize-handle-bl"
                onMouseDown={handleResizeMouseDown("bl")}
              />
            </>
          )}
        </>
      )}
    </div>
  );
};
