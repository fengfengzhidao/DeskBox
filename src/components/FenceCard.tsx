import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpDown,
  ChevronDown,
  ChevronUp,
  File as FileIcon,
  Folder as FolderIcon,
  FolderOpen,
  LayoutGrid,
  List,
  Lock,
  MoreHorizontal,
  Plus,
  Search,
  Unlock,
  X,
} from "lucide-react";
import { DesktopItem, Fence, FenceTab } from "../types";
import { ResizeDir, snapFencePosition, snapFenceResize } from "../utils/snap";

interface FenceCardProps {
  fence: Fence;
  otherFences: Fence[];
  opacity: number;
  iconSize: number;
  isExternalDragOver: boolean;
  draggingItemPath: string | null;
  hoverTargetItemPath: string | null;
  hoverTargetTabId: string | null;
  hoverTargetFenceId: string | null;
  itemsByTab: Record<string, DesktopItem[]>;
  onUpdate: (updated: Fence) => void;
  onChangeIconSize: (size: number) => void;
  onOpenItem: (path: string) => void;
  onStartPointerDrag: (
    e: React.MouseEvent,
    item: DesktopItem,
    fenceId: string,
    tabId: string
  ) => void;
  onContextMenuItem: (
    x: number,
    y: number,
    item: DesktopItem,
    fenceId: string,
    tab: FenceTab
  ) => void;
  onOpenFenceMenu: (x: number, y: number, fenceId: string) => void;
}

export const FenceCard: React.FC<FenceCardProps> = ({
  fence,
  otherFences,
  opacity,
  iconSize,
  isExternalDragOver,
  draggingItemPath,
  hoverTargetItemPath,
  hoverTargetTabId,
  hoverTargetFenceId,
  itemsByTab,
  onUpdate,
  onChangeIconSize,
  onOpenItem,
  onStartPointerDrag,
  onContextMenuItem,
  onOpenFenceMenu,
}) => {
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [showSearch, setShowSearch] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [sortAsc, setSortAsc] = useState(true);
  const [sizeToast, setSizeToast] = useState<number | null>(null);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const iconSizeRef = useRef(iconSize);
  iconSizeRef.current = iconSize;
  const toastTimerRef = useRef<number | null>(null);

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
        onChangeIconSize(next);
      }
      setSizeToast(next);
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      toastTimerRef.current = window.setTimeout(() => {
        setSizeToast(null);
      }, 1200);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, [onChangeIconSize]);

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

  const activeTab: FenceTab | undefined =
    fence.tabs.find((t) => t.id === fence.active_tab_id) ?? fence.tabs[0];
  const rawItems = activeTab ? itemsByTab[activeTab.id] ?? [] : [];

  const activeItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return rawItems;
    return rawItems.filter((i) => i.name.toLowerCase().includes(q));
  }, [rawItems, searchQuery]);

  const handleHeaderMouseDown = (e: React.MouseEvent) => {
    if (locked) return;
    if ((e.target as HTMLElement).closest("button, input, .fence-tab")) return;
    e.preventDefault();
    dragOffset.current = {
      dx: e.clientX - fence.x,
      dy: e.clientY - fence.y,
    };

    const currentW = fence.width;
    const currentH = fence.collapsed ? 40 : fence.height;

    const onMouseMove = (ev: MouseEvent) => {
      if (!dragOffset.current) return;
      const rawX = ev.clientX - dragOffset.current.dx;
      const rawY = ev.clientY - dragOffset.current.dy;
      const snapped = snapFencePosition(
        rawX,
        rawY,
        currentW,
        currentH,
        window.innerWidth,
        window.innerHeight,
        otherFences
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
    onUpdate({ ...fence, collapsed: !fence.collapsed });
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
          otherFences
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

  const handleSortActiveTab = () => {
    if (!activeTab || activeTab.mapped_path) return;
    const nameByPath = new Map(rawItems.map((i) => [i.path, i.name.toLowerCase()]));
    const nextAsc = !sortAsc;
    setSortAsc(nextAsc);

    const sortedPaths = [...activeTab.item_paths].sort((a, b) => {
      const na = nameByPath.get(a) ?? a.toLowerCase();
      const nb = nameByPath.get(b) ?? b.toLowerCase();
      return nextAsc ? na.localeCompare(nb, "zh-CN") : nb.localeCompare(na, "zh-CN");
    });

    onUpdate({
      ...fence,
      tabs: fence.tabs.map((t) =>
        t.id === activeTab.id ? { ...t, item_paths: sortedPaths } : t
      ),
    });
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
  const safeOpacity = Math.max(0.05, Math.min(1, opacity));
  const safeIconSize = Math.max(20, Math.min(64, Math.round(iconSize || 36)));
  const gridCellMin = Math.max(52, safeIconSize + 30);
  const itemFontSize = safeIconSize <= 26 ? 11 : safeIconSize >= 48 ? 13 : 12;

  return (
    <div
      ref={cardRef}
      className={`fence-card ${
        isExternalDragOver || hoverTargetFenceId === fence.id
          ? "fence-drag-over"
          : ""
      }`}
      data-drop-fence-id={activeTab && !activeTab.mapped_path ? fence.id : undefined}
      data-drop-active-tab-id={
        activeTab && !activeTab.mapped_path ? activeTab.id : undefined
      }
      style={
        {
          left: fence.x,
          top: fence.y,
          width: cardWidth,
          height: cardHeight,
          backgroundColor: `rgba(10, 14, 22, ${safeOpacity})`,
          "--icon-size": `${safeIconSize}px`,
          "--grid-cell-min": `${gridCellMin}px`,
          "--item-font-size": `${itemFontSize}px`,
        } as React.CSSProperties
      }
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onOpenFenceMenu(e.clientX, e.clientY, fence.id);
      }}
    >
      {/* Top Header */}
      <div
        className={`fence-header ${locked ? "locked" : ""}`}
        onMouseDown={handleHeaderMouseDown}
        onDoubleClick={handleHeaderDoubleClick}
      >
        <div className="fence-header-left">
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

          <div className="fence-tabs-scroll">
            {fence.tabs.map((tab) => {
              const isActive = activeTab?.id === tab.id;
              return (
                <div
                  key={tab.id}
                  className={`fence-tab ${isActive ? "active" : ""} ${
                    hoverTargetTabId === tab.id ? "tab-drag-over" : ""
                  }`}
                  data-drop-tab-id={!tab.mapped_path ? tab.id : undefined}
                  data-drop-fence-id={!tab.mapped_path ? fence.id : undefined}
                  onClick={() =>
                    onUpdate({ ...fence, active_tab_id: tab.id, collapsed: false })
                  }
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    setEditingTabId(tab.id);
                    setEditingTitle(tab.title);
                  }}
                  title={
                    tab.mapped_path ? `映射目录: ${tab.mapped_path}` : "双击重命名标签"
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
                  {fence.tabs.length > 1 && !fence.collapsed && (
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

        {!fence.collapsed && (
          <div className="fence-header-right">
            <button
              className="header-icon-btn"
              title="新建子标签 (Tab)"
              onClick={handleAddTab}
            >
              <Plus size={14} />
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
          <div className="fence-body">
            {activeItems.length === 0 ? (
              <div className="fence-empty">
                {searchQuery ? "未找到匹配文件" : "可将文件直接拖入此分区"}
              </div>
            ) : viewMode === "grid" ? (
              <div className="items-grid">
                {activeItems.map((item) => {
                  const isDraggingSelf = draggingItemPath === item.path;
                  const isDropTarget =
                    hoverTargetItemPath === item.path && !isDraggingSelf;
                  return (
                    <div
                      key={item.path}
                      className={`desktop-item ${
                        isDropTarget ? "item-drag-over" : ""
                      } ${isDraggingSelf ? "item-dragging" : ""}`}
                      data-item-path={item.path}
                      data-item-fence-id={fence.id}
                      data-item-tab-id={activeTab?.id}
                      onMouseDown={(e) => {
                        if (e.button !== 0 || !activeTab || activeTab.mapped_path) {
                          return;
                        }
                        onStartPointerDrag(e, item, fence.id, activeTab.id);
                      }}
                      onDoubleClick={() => onOpenItem(item.path)}
                      onContextMenu={(e) => {
                        if (!activeTab) return;
                        e.preventDefault();
                        e.stopPropagation();
                        onContextMenuItem(
                          e.clientX,
                          e.clientY,
                          item,
                          fence.id,
                          activeTab
                        );
                      }}
                      title={item.path}
                    >
                      <div className="item-icon">
                        {item.icon_base64 ? (
                          <img
                            src={item.icon_base64}
                            alt={item.name}
                            draggable={false}
                          />
                        ) : item.is_dir ? (
                          <FolderIcon size={Math.round(safeIconSize * 0.9)} color="#fbbf24" />
                        ) : (
                          <FileIcon size={Math.round(safeIconSize * 0.9)} color="#94a3b8" />
                        )}
                      </div>
                      <div className="item-name">{item.name}</div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="items-list">
                {activeItems.map((item) => {
                  const isDraggingSelf = draggingItemPath === item.path;
                  const isDropTarget =
                    hoverTargetItemPath === item.path && !isDraggingSelf;
                  return (
                    <div
                      key={item.path}
                      className={`desktop-list-item ${
                        isDropTarget ? "list-item-drag-over" : ""
                      } ${isDraggingSelf ? "item-dragging" : ""}`}
                      data-item-path={item.path}
                      data-item-fence-id={fence.id}
                      data-item-tab-id={activeTab?.id}
                      onMouseDown={(e) => {
                        if (e.button !== 0 || !activeTab || activeTab.mapped_path) {
                          return;
                        }
                        onStartPointerDrag(e, item, fence.id, activeTab.id);
                      }}
                      onDoubleClick={() => onOpenItem(item.path)}
                      onContextMenu={(e) => {
                        if (!activeTab) return;
                        e.preventDefault();
                        e.stopPropagation();
                        onContextMenuItem(
                          e.clientX,
                          e.clientY,
                          item,
                          fence.id,
                          activeTab
                        );
                      }}
                      title={item.path}
                    >
                      <div className="list-item-icon">
                        {item.icon_base64 ? (
                          <img
                            src={item.icon_base64}
                            alt={item.name}
                            draggable={false}
                          />
                        ) : item.is_dir ? (
                          <FolderIcon size={16} color="#fbbf24" />
                        ) : (
                          <FileIcon size={16} color="#94a3b8" />
                        )}
                      </div>
                      <div className="list-item-name">{item.name}</div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Subtle Bottom Footer Bar */}
          <div className="fence-footer">
            <div className="fence-footer-left">
              {sizeToast !== null && (
                <span className="icon-size-toast">图标 {sizeToast}px</span>
              )}
            </div>
            <div className="fence-footer-right">
              {activeTab && !activeTab.mapped_path && (
                <button
                  className="footer-icon-btn"
                  title="按名称排序"
                  onClick={handleSortActiveTab}
                >
                  <ArrowUpDown size={13} />
                </button>
              )}
              <button
                className="footer-icon-btn"
                title={viewMode === "grid" ? "切换为列表视图" : "切换为图标网格视图"}
                onClick={() =>
                  onUpdate({
                    ...fence,
                    view_mode: viewMode === "grid" ? "list" : "grid",
                  })
                }
              >
                {viewMode === "grid" ? <List size={14} /> : <LayoutGrid size={13} />}
              </button>
            </div>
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
