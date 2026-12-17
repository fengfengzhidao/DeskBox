import React, { useCallback, useEffect, useMemo, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  File as FileIcon,
  Folder as FolderIcon,
  FolderOpen,
  Maximize2,
  Minimize2,
  Music,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { FilePreviewData, MonitorBounds } from "../types";
import { ResolvedTheme } from "../utils/systemTheme";

export interface QuickLookItemRef {
  name: string;
  path: string;
}

interface QuickLookModalProps {
  items: QuickLookItemRef[];
  currentIndex: number;
  onChangeIndex: (index: number) => void;
  onClose: () => void;
  systemTheme: ResolvedTheme;
  /** Optional viewport offset when rendered inside multi-monitor desktop overlay */
  overlayStyle?: React.CSSProperties;
  /** Optional monitor bounds for centering inside the desktop overlay */
  monitors?: MonitorBounds[];
  originX?: number;
  originY?: number;
  /** Rendered inside the dedicated always-on-top quicklook window */
  standaloneWindow?: boolean;
}

function formatSize(bytes: number): string {
  if (bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024)
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDate(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${y}-${m}-${day} ${hh}:${mm}`;
}

export const QuickLookModal: React.FC<QuickLookModalProps> = ({
  items,
  currentIndex,
  onChangeIndex,
  onClose,
  systemTheme,
  overlayStyle,
  standaloneWindow = false,
}) => {
  const current = items[currentIndex] ?? null;
  const [data, setData] = useState<FilePreviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [videoError, setVideoError] = useState(false);
  const [copied, setCopied] = useState(false);

  const canPrev = currentIndex > 0;
  const canNext = currentIndex < items.length - 1;

  useEffect(() => {
    if (!current) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setIsPanning(false);
    setVideoError(false);

    invoke<FilePreviewData>("read_file_preview", { path: current.path })
      .then((res) => {
        if (!cancelled) {
          setData(res);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(String(err));
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [current?.path]);

  const handleOpen = useCallback(() => {
    if (!current) return;
    invoke("open_item", { path: current.path }).catch(console.error);
  }, [current]);

  const handleReveal = useCallback(() => {
    if (!current) return;
    invoke("reveal_in_explorer", { path: current.path }).catch(console.error);
  }, [current]);

  const handleCopyPath = useCallback(async () => {
    if (!current) return;
    let ok = false;
    try {
      await navigator.clipboard.writeText(current.path);
      ok = true;
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = current.path;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand("copy");
        document.body.removeChild(ta);
      } catch {
        ok = false;
      }
    }
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    }
  }, [current]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.code === "Space") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
        if (canPrev) {
          e.preventDefault();
          e.stopPropagation();
          onChangeIndex(currentIndex - 1);
        }
        return;
      }
      if (e.key === "ArrowRight" || e.key === "ArrowDown") {
        if (canNext) {
          e.preventDefault();
          e.stopPropagation();
          onChangeIndex(currentIndex + 1);
        }
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        handleOpen();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [canNext, canPrev, currentIndex, handleOpen, onChangeIndex, onClose]);

  const assetUrl = useMemo(() => {
    if (!current) return "";
    try {
      return convertFileSrc(current.path);
    } catch {
      return "";
    }
  }, [current?.path]);

  if (!current) return null;

  const isLight = systemTheme === "light";

  return (
    <div
      className={`${
        standaloneWindow ? "quicklook-standalone-shell" : "quicklook-backdrop"
      } ${isLight ? "quicklook-light" : ""}`}
      style={standaloneWindow ? undefined : overlayStyle}
      onMouseDown={(e) => {
        if (!standaloneWindow && e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className={`quicklook-dialog ${
          standaloneWindow ? "quicklook-dialog-standalone" : ""
        }`}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div
          className="quicklook-header"
          onMouseDown={(e) => {
            if (!standaloneWindow || e.button !== 0) return;
            if ((e.target as HTMLElement).closest("button")) return;
            getCurrentWindow().startDragging().catch(console.error);
          }}
        >
          <div className="quicklook-title-wrap">
            <div className="quicklook-title" title={current.path}>
              {data?.name ?? current.name}
            </div>
            <div className="quicklook-meta">
              {data && !data.dir_total_count && data.kind !== "dir" && (
                <span>{formatSize(data.size)}</span>
              )}
              {data?.kind === "dir" && data.dir_total_count !== undefined && (
                <span>共 {data.dir_total_count} 项</span>
              )}
              {data?.ext && <span>{data.ext.toUpperCase()}</span>}
              {data?.modified_ms ? <span>{formatDate(data.modified_ms)}</span> : null}
              {items.length > 1 && (
                <span>
                  {currentIndex + 1} / {items.length}
                </span>
              )}
            </div>
          </div>

          <div className="quicklook-actions">
            {data?.kind === "image" && (
              <>
                <button
                  className="quicklook-btn"
                  title="缩小"
                  onClick={() =>
                    setZoom((z) => {
                      const next = Math.max(0.25, +(z - 0.25).toFixed(2));
                      if (next <= 1) setPan({ x: 0, y: 0 });
                      return next;
                    })
                  }
                >
                  <ZoomOut size={15} />
                </button>
                <button
                  className="quicklook-btn"
                  title="重置缩放"
                  onClick={() => {
                    setZoom((z) => (z === 1 ? 1.5 : 1));
                    setPan({ x: 0, y: 0 });
                  }}
                >
                  {zoom === 1 ? <Maximize2 size={14} /> : <Minimize2 size={14} />}
                </button>
                <button
                  className="quicklook-btn"
                  title="放大"
                  onClick={() => setZoom((z) => Math.min(6, +(z + 0.25).toFixed(2)))}
                >
                  <ZoomIn size={15} />
                </button>
              </>
            )}
            <button
              className="quicklook-btn"
              title="使用默认程序打开 (Enter)"
              onClick={handleOpen}
            >
              <ExternalLink size={15} />
              <span>打开</span>
            </button>
            <button
              className="quicklook-btn"
              title="在资源管理器中定位"
              onClick={handleReveal}
            >
              <FolderOpen size={15} />
            </button>
            <button
              className={`quicklook-btn ${copied ? "copied" : ""}`}
              title={copied ? "已复制路径" : "复制路径"}
              onClick={handleCopyPath}
            >
              {copied ? (
                <>
                  <Check size={15} />
                  <span>已复制</span>
                </>
              ) : (
                <Copy size={15} />
              )}
            </button>
            <button
              className="quicklook-btn close"
              title="关闭 (Space / Esc)"
              onClick={onClose}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="quicklook-body">
          {items.length > 1 && (
            <>
              <button
                className="quicklook-nav prev"
                disabled={!canPrev}
                onClick={() => canPrev && onChangeIndex(currentIndex - 1)}
                title="上一个 (←)"
              >
                <ChevronLeft size={20} />
              </button>
              <button
                className="quicklook-nav next"
                disabled={!canNext}
                onClick={() => canNext && onChangeIndex(currentIndex + 1)}
                title="下一个 (→)"
              >
                <ChevronRight size={20} />
              </button>
            </>
          )}

          {loading ? (
            <div className="quicklook-state">正在加载预览...</div>
          ) : error || !data ? (
            <div className="quicklook-state error">{error || "无法预览此文件"}</div>
          ) : data.kind === "image" ? (
            <div
              className={`quicklook-image-stage ${
                zoom > 1 ? "is-pannable" : ""
              } ${isPanning ? "is-panning" : ""}`}
              onWheel={(e) => {
                e.preventDefault();
                const delta = e.deltaY < 0 ? 0.2 : -0.2;
                setZoom((z) => {
                  const next = Math.min(6, Math.max(0.25, +(z + delta).toFixed(2)));
                  if (next <= 1) setPan({ x: 0, y: 0 });
                  return next;
                });
              }}
              onMouseDown={(e) => {
                if (e.button !== 0 || zoom <= 1) return;
                e.preventDefault();
                const startX = e.clientX;
                const startY = e.clientY;
                const originX = pan.x;
                const originY = pan.y;
                setIsPanning(true);

                const onMove = (ev: MouseEvent) => {
                  setPan({
                    x: originX + (ev.clientX - startX),
                    y: originY + (ev.clientY - startY),
                  });
                };
                const onUp = () => {
                  setIsPanning(false);
                  window.removeEventListener("mousemove", onMove);
                  window.removeEventListener("mouseup", onUp);
                };
                window.addEventListener("mousemove", onMove);
                window.addEventListener("mouseup", onUp);
              }}
              onDoubleClick={() => {
                if (zoom > 1) {
                  setZoom(1);
                  setPan({ x: 0, y: 0 });
                } else {
                  setZoom(2);
                  setPan({ x: 0, y: 0 });
                }
              }}
            >
              <img
                src={assetUrl}
                alt={data.name}
                style={{
                  transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
                  transition: isPanning ? "none" : undefined,
                }}
                draggable={false}
              />
            </div>
          ) : data.kind === "video" ? (
            <div className="quicklook-media-stage">
              {!videoError ? (
                <video
                  key={data.path}
                  src={assetUrl}
                  poster={data.thumbnail_base64 ?? undefined}
                  controls
                  autoPlay
                  className="quicklook-video"
                  onError={() => setVideoError(true)}
                />
              ) : (
                <div className="quicklook-fallback">
                  {data.thumbnail_base64 && (
                    <img
                      src={data.thumbnail_base64}
                      alt={data.name}
                      className="quicklook-fallback-thumb"
                    />
                  )}
                  <div className="quicklook-fallback-title">
                    当前视频编码暂不支持内置播放
                  </div>
                  <button className="primary-btn" onClick={handleOpen}>
                    使用系统播放器打开
                  </button>
                </div>
              )}
            </div>
          ) : data.kind === "audio" ? (
            <div className="quicklook-audio-stage">
              <div className="quicklook-audio-icon">
                <Music size={42} />
              </div>
              <div className="quicklook-audio-name">{data.name}</div>
              <audio key={data.path} src={assetUrl} controls autoPlay />
            </div>
          ) : data.kind === "pdf" ? (
            <iframe
              key={data.path}
              src={assetUrl}
              title={data.name}
              className="quicklook-pdf-frame"
            />
          ) : data.kind === "text" ? (
            <div className="quicklook-text-stage">
              {data.text_truncated && (
                <div className="quicklook-truncated-banner">
                  文件较大，仅预览前 160 KB 内容（约 {data.line_count} 行）
                </div>
              )}
              <pre className="quicklook-code">{data.text_content ?? ""}</pre>
            </div>
          ) : data.kind === "dir" ? (
            <div className="quicklook-dir-stage">
              {data.dir_entries && data.dir_entries.length > 0 ? (
                <div className="quicklook-dir-list">
                  {data.dir_entries.map((entry) => (
                    <div key={entry.name} className="quicklook-dir-row">
                      <span className="quicklook-dir-icon">
                        {entry.is_dir ? (
                          <FolderIcon size={15} />
                        ) : (
                          <FileIcon size={15} />
                        )}
                      </span>
                      <span className="quicklook-dir-name">{entry.name}</span>
                      {!entry.is_dir && (
                        <span className="quicklook-dir-size">
                          {formatSize(entry.size)}
                        </span>
                      )}
                    </div>
                  ))}
                  {data.dir_total_count &&
                    data.dir_total_count > data.dir_entries.length && (
                      <div className="quicklook-dir-more">
                        其余 {data.dir_total_count - data.dir_entries.length} 项未展开，按 Enter 打开文件夹查看
                      </div>
                    )}
                </div>
              ) : (
                <div className="quicklook-state">空文件夹</div>
              )}
            </div>
          ) : (
            <div className="quicklook-fallback">
              {data.thumbnail_base64 ? (
                <img
                  src={data.thumbnail_base64}
                  alt={data.name}
                  className="quicklook-fallback-thumb"
                />
              ) : (
                <FileIcon size={56} opacity={0.5} />
              )}
              <div className="quicklook-fallback-title">{data.name}</div>
              <div className="quicklook-fallback-sub">
                {formatSize(data.size)} · 暂不支持内置预览此文件类型
              </div>
              <button className="primary-btn" onClick={handleOpen}>
                使用默认程序打开
              </button>
            </div>
          )}
        </div>

        <div className="quicklook-footer">
          <span>Space / Esc 关闭</span>
          <span>·</span>
          <span>← / → 切换文件</span>
          <span>·</span>
          <span>Enter 默认程序打开</span>
        </div>
      </div>
    </div>
  );
};
