import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  AppWindow,
  Calculator,
  Copy,
  Eye,
  File,
  FileArchive,
  FileAudio,
  FileCode,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Folder,
  FolderOpen,
  GripHorizontal,
  LayoutGrid,
  Pin,
  RefreshCw,
  Search,
  Settings,
  X,
} from "lucide-react";
import { QuickLookItemRef, QuickLookModal } from "./components/QuickLookModal";
import {
  AppConfig,
  SearchIndexStatus,
  SearchResponse,
  SearchResultItem,
  ThemeMode,
} from "./types";
import { useResolvedTheme } from "./utils/systemTheme";

type FilterKind = "all" | "app" | "file" | "folder";

function formatFileSize(bytes: number): string {
  if (bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatModifiedDate(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function getFileIcon(item: SearchResultItem) {
  if (item.kind === "calc") {
    return <Calculator size={18} className="search-icon-calc" />;
  }
  if (item.kind === "fence") {
    return <LayoutGrid size={18} className="search-icon-fence" />;
  }
  if (item.kind === "app") {
    return <AppWindow size={18} className="search-icon-app" />;
  }
  if (item.is_dir) {
    return <Folder size={18} className="search-icon-folder" />;
  }
  const ext = item.ext.toLowerCase();
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico"].includes(ext)) {
    return <FileImage size={18} className="search-icon-image" />;
  }
  if (["mp4", "mkv", "avi", "mov", "wmv", "flv", "webm"].includes(ext)) {
    return <FileVideo size={18} className="search-icon-video" />;
  }
  if (["mp3", "wav", "flac", "aac", "ogg", "m4a"].includes(ext)) {
    return <FileAudio size={18} className="search-icon-audio" />;
  }
  if (["zip", "rar", "7z", "tar", "gz", "bz2"].includes(ext)) {
    return <FileArchive size={18} className="search-icon-archive" />;
  }
  if (["xls", "xlsx", "csv"].includes(ext)) {
    return <FileSpreadsheet size={18} className="search-icon-sheet" />;
  }
  if (
    [
      "ts",
      "tsx",
      "js",
      "jsx",
      "rs",
      "py",
      "go",
      "java",
      "c",
      "cpp",
      "h",
      "cs",
      "json",
      "toml",
      "yaml",
      "yml",
      "html",
      "css",
      "sql",
      "sh",
      "ps1",
    ].includes(ext)
  ) {
    return <FileCode size={18} className="search-icon-code" />;
  }
  if (["pdf", "doc", "docx", "txt", "md", "rtf", "ppt", "pptx"].includes(ext)) {
    return <FileText size={18} className="search-icon-doc" />;
  }
  return <File size={18} className="search-icon-default" />;
}

function highlightText(text: string, terms: string[]): React.ReactNode {
  if (!terms.length) return text;
  const escaped = terms
    .filter((t) => t.length > 0 && !t.includes("\\") && !t.includes("/"))
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!escaped.length) return text;

  const regex = new RegExp(`(${escaped.join("|")})`, "ig");
  const parts = text.split(regex);
  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <mark key={idx} className="search-highlight">
        {part}
      </mark>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    )
  );
}

export const SearchApp: React.FC = () => {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [query, setQuery] = useState("");
  const [settledQuery, setSettledQuery] = useState("");
  const [filterKind, setFilterKind] = useState<FilterKind>("all");
  const [response, setResponse] = useState<SearchResponse>({
    items: [],
    total_matches: 0,
    total_indexed: 0,
    elapsed_ms: 0,
  });
  const [indexStatus, setIndexStatus] = useState<SearchIndexStatus | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const [pinned, setPinned] = useState(false);
  const [quickLook, setQuickLook] = useState<{
    items: QuickLookItemRef[];
    index: number;
  } | null>(null);
  const [fallbackMenu, setFallbackMenu] = useState<{
    x: number;
    y: number;
    item: SearchResultItem;
  } | null>(null);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const searchSeqRef = useRef(0);
  const dragStartRef = useRef<{
    x: number;
    y: number;
    item: SearchResultItem;
    started: boolean;
  } | null>(null);

  const themeMode: ThemeMode = config?.theme_mode ?? "system";
  const resolvedTheme = useResolvedTheme(themeMode);

  const runSearch = useCallback(async (q: string, kind: FilterKind) => {
    const seq = ++searchSeqRef.current;
    const trimmed = q.trim();
    if (!trimmed) {
      setSettledQuery("");
      setResponse((prev) => ({
        items: [],
        total_matches: 0,
        total_indexed: indexStatus?.total_files ?? prev.total_indexed,
        elapsed_ms: 0,
      }));
      setSelectedIndex(0);
      return;
    }
    try {
      const res = await invoke<SearchResponse>("search_files", {
        query: trimmed,
        filterKind: kind,
        limit: 80,
      });
      if (seq === searchSeqRef.current) {
        setSettledQuery(trimmed);
        setResponse(res);
        setSelectedIndex(0);
      }
    } catch (err) {
      console.error("Search failed:", err);
    }
  }, [indexStatus?.total_files]);

  useEffect(() => {
    document.body.classList.add("search-mode");
    invoke<AppConfig>("load_app_config")
      .then((cfg) => setConfig(cfg))
      .catch(console.error);
    invoke<SearchIndexStatus>("get_search_index_status")
      .then((st) => setIndexStatus(st))
      .catch(console.error);

    const unlistenCfg = listen<AppConfig>("config-updated", (event) => {
      setConfig(event.payload);
    });
    const unlistenIndex = listen<SearchIndexStatus>(
      "search-index-updated",
      (event) => {
        setIndexStatus(event.payload);
      }
    );
    const focusInput = (selectAll: boolean) => {
      window.focus();
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        if (selectAll) {
          inputRef.current?.select();
        }
      });
      window.setTimeout(() => {
        inputRef.current?.focus();
        if (selectAll) {
          inputRef.current?.select();
        }
      }, 60);
    };

    const unlistenOpened = listen("search-window-opened", () => {
      setFallbackMenu(null);
      invoke<SearchIndexStatus>("get_search_index_status")
        .then((st) => setIndexStatus(st))
        .catch(console.error);
      focusInput(true);
    });

    const onWindowFocus = () => {
      if (document.activeElement !== inputRef.current) {
        focusInput(false);
      }
    };
    const onGlobalClick = () => setFallbackMenu(null);

    window.addEventListener("focus", onWindowFocus);
    window.addEventListener("click", onGlobalClick);

    return () => {
      document.body.classList.remove("search-mode");
      window.removeEventListener("focus", onWindowFocus);
      window.removeEventListener("click", onGlobalClick);
      unlistenCfg.then((u) => u());
      unlistenIndex.then((u) => u());
      unlistenOpened.then((u) => u());
    };
  }, []);

  useEffect(() => {
    if (!query.trim()) {
      runSearch("", filterKind);
      return;
    }
    const timer = window.setTimeout(() => {
      runSearch(query, filterKind);
    }, 60);
    return () => window.clearTimeout(timer);
  }, [query, filterKind, indexStatus?.total_files, runSearch]);

  useEffect(() => {
    const activeEl = listRef.current?.querySelector<HTMLElement>(
      `[data-result-idx="${selectedIndex}"]`
    );
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);

  const highlightTerms = useMemo(() => {
    return settledQuery
      .split(/\s+/)
      .filter(
        (t) =>
          t.length > 0 &&
          !t.toLowerCase().startsWith("ext:") &&
          t.toLowerCase() !== "folder:" &&
          t.toLowerCase() !== "dir:" &&
          t.toLowerCase() !== "file:"
      );
  }, [settledQuery]);

  const handleCopyPath = useCallback(async (path: string) => {
    try {
      await navigator.clipboard.writeText(path);
      setCopiedPath(path);
      window.setTimeout(() => setCopiedPath(null), 1500);
    } catch {
      // ignore clipboard errors
    }
  }, []);

  const handleOpenItem = useCallback(
    async (item: SearchResultItem) => {
      try {
        if (item.kind === "calc") {
          await handleCopyPath(item.path);
          return;
        }
        if (item.kind === "fence" && item.fence_id) {
          await invoke("focus_fence_in_overlay", {
            fenceId: item.fence_id,
            tabId: item.tab_id ?? null,
          });
          if (!pinned) {
            await invoke("hide_search_window");
          }
          return;
        }
        await invoke("open_item", { path: item.path });
      } catch (err) {
        console.error("Failed to open item:", err);
      }
    },
    [handleCopyPath, pinned]
  );

  const handleOpenQuickLook = useCallback(
    (item: SearchResultItem) => {
      if (item.kind === "calc" || item.kind === "fence") return;
      const previewable = response.items.filter(
        (it) => it.kind !== "calc" && it.kind !== "fence"
      );
      const idx = previewable.findIndex((it) => it.path === item.path);
      if (idx < 0) return;
      setQuickLook({
        items: previewable.map((it) => ({ name: it.name, path: it.path })),
        index: idx,
      });
    },
    [response.items]
  );

  const handleRowMouseDown = useCallback(
    (e: React.MouseEvent, item: SearchResultItem) => {
      if (e.button !== 0) return;
      if (item.kind === "calc" || item.kind === "fence") return;
      const target = e.target as HTMLElement;
      if (target.closest("button")) return;
      dragStartRef.current = {
        x: e.clientX,
        y: e.clientY,
        item,
        started: false,
      };
    },
    []
  );

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const ds = dragStartRef.current;
      if (!ds || ds.started) return;
      const dist = Math.hypot(e.clientX - ds.x, e.clientY - ds.y);
      if (dist >= 7) {
        ds.started = true;
        const pathToDrag = ds.item.path;
        dragStartRef.current = null;
        invoke("start_native_file_drag", { paths: [pathToDrag] }).catch(
          console.error
        );
      }
    };
    const onUp = () => {
      dragStartRef.current = null;
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, []);

  const handleRevealItem = useCallback(async (item: SearchResultItem) => {
    try {
      await invoke("reveal_in_explorer", { path: item.path });
    } catch (err) {
      console.error("Failed to reveal item:", err);
    }
  }, []);

  const handleStartDrag = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest("button, input, a")) return;
    e.preventDefault();
    invoke("start_search_window_drag").catch(console.error);
  }, []);

  const handleTogglePin = useCallback(async () => {
    const next = !pinned;
    setPinned(next);
    try {
      await invoke("set_search_always_on_top", { alwaysOnTop: next });
    } catch (err) {
      console.error("Failed to toggle pin:", err);
    }
  }, [pinned]);

  const handleRowContextMenu = useCallback(
    async (e: React.MouseEvent, item: SearchResultItem, idx: number) => {
      e.preventDefault();
      e.stopPropagation();
      setSelectedIndex(idx);
      setFallbackMenu(null);
      if (item.kind === "calc" || item.kind === "fence") {
        return;
      }
      try {
        await invoke<string>("show_native_context_menu", {
          path: item.path,
          allowEject: false,
          windowLabel: "search",
        });
      } catch {
        // Fallback menu for non-Windows or if native shell menu fails
        const menuW = 190;
        const menuH = 148;
        const x = Math.min(e.clientX, window.innerWidth - menuW - 8);
        const y = Math.min(e.clientY, window.innerHeight - menuH - 8);
        setFallbackMenu({ x: Math.max(8, x), y: Math.max(8, y), item });
      }
    },
    []
  );

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (quickLook) return;
    if (e.key === "Escape") {
      e.preventDefault();
      if (query.length > 0) {
        setQuery("");
      } else {
        invoke("hide_search_window").catch(console.error);
      }
      return;
    }
    if ((e.altKey && e.key.toLowerCase() === "p") || (e.ctrlKey && e.code === "Space")) {
      const target = response.items[selectedIndex];
      if (target && target.kind !== "calc" && target.kind !== "fence") {
        e.preventDefault();
        handleOpenQuickLook(target);
      }
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (response.items.length > 0) {
        setSelectedIndex((prev) => (prev + 1) % response.items.length);
      }
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (response.items.length > 0) {
        setSelectedIndex(
          (prev) => (prev - 1 + response.items.length) % response.items.length
        );
      }
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const target = response.items[selectedIndex];
      if (!target) return;
      if (e.ctrlKey || e.metaKey) {
        if (target.kind !== "calc" && target.kind !== "fence") {
          handleRevealItem(target);
        }
      } else {
        handleOpenItem(target);
      }
    }
  };

  const totalIndexed = Math.max(
    indexStatus?.total_files ?? 0,
    response.total_indexed
  );

  return (
    <div
      className={`search-shell ${resolvedTheme === "light" ? "search-light" : ""}`}
      onKeyDown={handleKeyDown}
      onContextMenu={(e) => {
        const target = e.target as HTMLElement;
        if (!target.closest("input, textarea")) {
          e.preventDefault();
        }
      }}
    >
      <div
        className="search-titlebar"
        onMouseDown={handleStartDrag}
        title="按住此处拖动窗口"
      >
        <div className="search-titlebar-left">
          <GripHorizontal size={14} className="search-drag-grip" />
          <span>DeskBox 全局搜索 & 启动器</span>
        </div>
        <div className="search-titlebar-actions">
          <button
            className={`search-titlebar-btn ${pinned ? "active" : ""}`}
            title={pinned ? "已置顶（点击取消置顶）" : "置顶窗口"}
            onClick={handleTogglePin}
          >
            <Pin size={13} />
          </button>
          <button
            className="search-titlebar-btn"
            title="索引与快捷键设置"
            onClick={() => {
              invoke("open_settings_tab", { tab: "search" }).catch(console.error);
            }}
          >
            <Settings size={13} />
          </button>
          <button
            className="search-titlebar-btn close"
            title="关闭 (Esc)"
            onClick={() => invoke("hide_search_window").catch(console.error)}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="search-input-bar" onMouseDown={handleStartDrag}>
        <Search size={19} className="search-bar-icon" />
        <input
          ref={inputRef}
          autoFocus
          type="text"
          className="search-bar-input"
          placeholder="搜索文件、应用、分区，或输入拼音首字母 / 算式 (如 128*3.5)..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {query && (
          <button
            className="search-clear-icon-btn"
            title="清空"
            onClick={() => {
              setQuery("");
              inputRef.current?.focus();
            }}
          >
            <X size={15} />
          </button>
        )}
        <div className="search-filter-pills">
          {(
            [
              { id: "all", label: "全部" },
              { id: "app", label: "应用" },
              { id: "file", label: "文件" },
              { id: "folder", label: "文件夹" },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              className={`search-filter-pill ${
                filterKind === f.id ? "active" : ""
              }`}
              onClick={() => {
                setFilterKind(f.id);
                inputRef.current?.focus();
              }}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      <div className="search-results-list" ref={listRef}>
        {response.items.length > 0 ? (
          response.items.map((item, idx) => {
            const isActive = idx === selectedIndex;
            const isSpecial = item.kind === "calc" || item.kind === "fence";
            return (
              <div
                key={`${item.kind ?? "file"}-${item.path}`}
                data-result-idx={idx}
                className={`search-result-row ${isActive ? "active" : ""} ${
                  item.kind === "calc" ? "search-row-calc" : ""
                }`}
                onClick={() => setSelectedIndex(idx)}
                onMouseDown={(e) => handleRowMouseDown(e, item)}
                onDoubleClick={() => handleOpenItem(item)}
                onContextMenu={(e) => handleRowContextMenu(e, item, idx)}
              >
                <div className="search-result-icon">{getFileIcon(item)}</div>
                <div className="search-result-main">
                  <div className="search-result-name">
                    {item.kind === "calc" ? (
                      <span className="search-calc-value">{item.name}</span>
                    ) : (
                      highlightText(item.name, highlightTerms)
                    )}
                    {item.kind === "app" && (
                      <span className="search-kind-badge app">应用</span>
                    )}
                    {item.kind === "fence" && (
                      <span className="search-kind-badge fence">分区</span>
                    )}
                    {item.kind === "calc" && (
                      <span className="search-kind-badge calc">
                        {copiedPath === item.path ? "已复制" : "计算器"}
                      </span>
                    )}
                  </div>
                  <div className="search-result-path" title={item.path}>
                    {item.subtitle || item.parent_dir}
                  </div>
                </div>
                <div className="search-result-meta">
                  {!isSpecial && !item.is_dir && item.size > 0 && (
                    <span>{formatFileSize(item.size)}</span>
                  )}
                  {!isSpecial && item.modified_ms > 0 && (
                    <span>{formatModifiedDate(item.modified_ms)}</span>
                  )}
                </div>
                <div
                  className="search-result-actions"
                  onClick={(e) => e.stopPropagation()}
                >
                  {!isSpecial && (
                    <button
                      className="search-row-action-btn"
                      title="快速预览 (Ctrl+Space / Alt+P)"
                      onClick={() => handleOpenQuickLook(item)}
                    >
                      <Eye size={14} />
                    </button>
                  )}
                  {!isSpecial && (
                    <button
                      className="search-row-action-btn"
                      title="打开所在文件夹 (Ctrl+Enter)"
                      onClick={() => handleRevealItem(item)}
                    >
                      <FolderOpen size={14} />
                    </button>
                  )}
                  <button
                    className="search-row-action-btn"
                    title={
                      copiedPath === item.path
                        ? "已复制"
                        : item.kind === "calc"
                          ? "复制计算结果"
                          : "复制完整路径"
                    }
                    onClick={() => handleCopyPath(item.path)}
                  >
                    <Copy size={14} />
                  </button>
                </div>
              </div>
            );
          })
        ) : totalIndexed === 0 && !indexStatus?.is_indexing ? (
          <div className="search-empty-box">
            <Search size={28} opacity={0.45} />
            <div className="search-empty-title">暂无已索引的文件</div>
            <div className="search-empty-desc">
              请前往「控制中心 → 全局文件搜索」新建索引目录
            </div>
            <button
              className="primary-btn"
              style={{ marginTop: 12 }}
              onClick={() => {
                invoke("hide_search_window").catch(console.error);
                invoke("open_settings_tab", { tab: "search" }).catch(
                  console.error
                );
              }}
            >
              前往配置索引
            </button>
          </div>
        ) : query.trim().length === 0 ? (
          <div className="search-empty-box">
            <Search size={28} opacity={0.32} />
            <div className="search-empty-title">输入关键词、拼音首字母或数学算式</div>
            <div className="search-empty-desc">
              支持搜文件/应用/桌面分区、拼音首字母（如 wx / xmwd）、ext:pdf、直接拖拽文件到外部软件、Ctrl+Space 快速预览
            </div>
          </div>
        ) : (
          <div className="search-empty-box">
            <Search size={26} opacity={0.4} />
            <div className="search-empty-title">未找到匹配项</div>
            <div className="search-empty-desc">
              尝试更短的关键词，或使用 ext:pdf / folder: 语法筛选
            </div>
          </div>
        )}
      </div>

      <div className="search-footer">
        <div className="search-footer-left">
          {indexStatus?.is_indexing ? (
            <span className="search-indexing-badge">
              <RefreshCw size={12} className="spin" /> 正在更新索引...（已扫描{" "}
              {totalIndexed.toLocaleString()} 项
              {query.trim()
                ? ` · 匹配 ${response.total_matches.toLocaleString()}`
                : ""}
              ）
            </span>
          ) : query.trim() ? (
            <span>
              匹配 {response.total_matches.toLocaleString()} / 已索引{" "}
              {totalIndexed.toLocaleString()} 项 · {response.elapsed_ms} ms
            </span>
          ) : (
            <span>
              已索引 {totalIndexed.toLocaleString()} 项 · 输入关键词即刻检索
            </span>
          )}
        </div>
        <div className="search-footer-right">
          <span>Enter 打开</span>
          <span>·</span>
          <span>Ctrl+Space 预览</span>
          <span>·</span>
          <span>拖动可拖出</span>
          <span>·</span>
          <span>Esc 关闭</span>
        </div>
      </div>

      {quickLook && (
        <QuickLookModal
          items={quickLook.items}
          currentIndex={quickLook.index}
          onChangeIndex={(idx) =>
            setQuickLook((prev) => (prev ? { ...prev, index: idx } : null))
          }
          onClose={() => {
            setQuickLook(null);
            inputRef.current?.focus();
          }}
          systemTheme={resolvedTheme}
        />
      )}

      {fallbackMenu && (
        <div
          className={`item-context-menu ${
            resolvedTheme === "light" ? "search-context-light" : ""
          }`}
          style={{ left: fallbackMenu.x, top: fallbackMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            onClick={() => {
              handleOpenItem(fallbackMenu.item);
              setFallbackMenu(null);
            }}
          >
            打开
          </button>
          <button
            onClick={() => {
              handleRevealItem(fallbackMenu.item);
              setFallbackMenu(null);
            }}
          >
            打开所在文件夹
          </button>
          <button
            onClick={() => {
              handleCopyPath(fallbackMenu.item.path);
              setFallbackMenu(null);
            }}
          >
            复制完整路径
          </button>
        </div>
      )}
    </div>
  );
};
