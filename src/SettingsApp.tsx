import React, { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  Download,
  ExternalLink,
  FolderOpen,
  FolderPlus,
  Globe,
  LayoutGrid,
  Monitor,
  Moon,
  Plus,
  RefreshCw,
  Settings,
  Sparkles,
  Sun,
  Trash2,
  Wand2,
  Wifi,
} from "lucide-react";
import appIcon from "./assets/app-icon.png";
import {
  AppConfig,
  Fence,
  FenceTab,
  MonitorBounds,
  OrganizeRule,
  OverlayBounds,
  ThemeMode,
  UpdateInfo,
  UpdateProgress,
} from "./types";
import {
  getMatchTypeLabel,
  RULE_PRESETS,
  RulePreset,
} from "./utils/organize";
import { computeNewFencePosition } from "./utils/snap";
import { useResolvedTheme } from "./utils/systemTheme";
import { FENCE_THEMES, getSelectedThemeId } from "./utils/themes";

type NavKey = "fences" | "rules" | "settings" | "proxy";

interface ToggleSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
}

const ToggleSwitch: React.FC<ToggleSwitchProps> = ({ checked, onChange }) => (
  <label className="toggle-switch">
    <input
      type="checkbox"
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
    />
    <span className="toggle-slider" />
  </label>
);

export const SettingsApp: React.FC = () => {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [activeNav, setActiveNav] = useState<NavKey>("fences");
  const [newFenceTitle, setNewFenceTitle] = useState("");
  const [showClearConfirm, setShowClearConfirm] = useState(false);

  const [ruleName, setRuleName] = useState("");
  const [ruleMatchType, setRuleMatchType] =
    useState<OrganizeRule["match_type"]>("ext");
  const [rulePattern, setRulePattern] = useState("");
  const [ruleTargetTabId, setRuleTargetTabId] = useState("");
  const [organizing, setOrganizing] = useState(false);

  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [downloadingUpdate, setDownloadingUpdate] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgress | null>(
    null
  );
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [proxyUrlDraft, setProxyUrlDraft] = useState("");
  const [testingProxy, setTestingProxy] = useState(false);
  const [proxyTestResult, setProxyTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [savingProxy, setSavingProxy] = useState(false);
  const [proxyJustSaved, setProxyJustSaved] = useState(false);
  const [settingsToast, setSettingsToast] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const toastTimerRef = React.useRef<number | null>(null);
  const savedBtnTimerRef = React.useRef<number | null>(null);

  const showSettingsToast = useCallback((message: string, ok = true) => {
    setSettingsToast({ ok, message });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setSettingsToast(null);
    }, 2200);
  }, []);

  const themeMode: ThemeMode = config?.theme_mode ?? "system";
  const resolvedTheme = useResolvedTheme(themeMode);

  useEffect(() => {
    document.body.classList.toggle("settings-light", resolvedTheme === "light");
    return () => {
      document.body.classList.remove("settings-light");
    };
  }, [resolvedTheme]);

  const persistConfig = useCallback((next: AppConfig) => {
    setConfig(next);
    invoke("save_app_config", { config: next }).catch(console.error);
  }, []);

  const handleCheckUpdate = useCallback(async (silent = false) => {
    setCheckingUpdate(true);
    if (!silent) {
      setUpdateError(null);
    }
    try {
      const info = await invoke<UpdateInfo>("check_for_updates");
      setUpdateInfo(info);
      setUpdateError(null);
    } catch (err) {
      if (!silent) {
        setUpdateError(String(err));
      }
    } finally {
      setCheckingUpdate(false);
    }
  }, []);

  const handleDownloadAndInstall = useCallback(async () => {
    if (!updateInfo?.download_url || !updateInfo.asset_name) return;
    setDownloadingUpdate(true);
    setUpdateError(null);
    setUpdateProgress({ downloaded: 0, total: updateInfo.asset_size ?? 0, percent: 0 });
    try {
      await invoke("download_and_install_update", {
        downloadUrl: updateInfo.download_url,
        assetName: updateInfo.asset_name,
      });
    } catch (err) {
      setUpdateError(String(err));
      setDownloadingUpdate(false);
    }
  }, [updateInfo]);

  useEffect(() => {
    document.body.classList.add("settings-mode");
    invoke<AppConfig>("load_app_config").then((cfg) => {
      setConfig(cfg);
      setProxyUrlDraft(cfg.proxy_url ?? "");
    });

    const unlistenPromise = listen<AppConfig>("config-updated", (event) => {
      setConfig(event.payload);
    });

    const unlistenProgress = listen<UpdateProgress>(
      "update-download-progress",
      (event) => {
        setUpdateProgress(event.payload);
      }
    );

    const unlistenOrganize = listen<number>("organize-completed", (event) => {
      setOrganizing(false);
      const count = event.payload ?? 0;
      if (count > 0) {
        showSettingsToast(`已自动整理 ${count} 个桌面项目`);
      } else {
        showSettingsToast("当前桌面没有匹配规则的项目", true);
      }
    });

    // Silent update check on open
    handleCheckUpdate(true);

    return () => {
      document.body.classList.remove("settings-mode");
      unlistenPromise.then((u) => u());
      unlistenProgress.then((u) => u());
      unlistenOrganize.then((u) => u());
    };
  }, [handleCheckUpdate, showSettingsToast]);

  if (!config) {
    return <div className="settings-loading">正在加载配置...</div>;
  }

  const getTopRightSpawnPos = async (
    width: number,
    height: number,
    existingCount: number
  ) => {
    let viewportW = window.screen.availWidth || 1280;
    let viewportH = window.screen.availHeight || 720;
    let primaryMonitor: MonitorBounds | undefined;
    try {
      const bounds = await invoke<OverlayBounds>("get_overlay_bounds");
      if (bounds.width > 0 && bounds.height > 0) {
        viewportW = bounds.width;
        viewportH = bounds.height;
      }
      if (bounds.monitors && bounds.monitors.length > 0) {
        primaryMonitor =
          bounds.monitors.find((m) => m.is_primary) ?? bounds.monitors[0];
      }
    } catch {
      // fallback to screen avail dimensions
    }
    return computeNewFencePosition(
      width,
      height,
      existingCount,
      viewportW,
      viewportH,
      primaryMonitor
    );
  };

  const handleCreateFence = async () => {
    const idx = config.fences.length + 1;
    const title = newFenceTitle.trim() || `分区 ${idx}`;
    const tabId = `tab-${Date.now()}`;
    const width = 340;
    const height = 280;
    const { x, y } = await getTopRightSpawnPos(
      width,
      height,
      config.fences.length
    );
    const newFence: Fence = {
      id: `fence-${Date.now()}`,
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
        },
      ],
      active_tab_id: tabId,
      view_mode: "grid",
      locked: false,
    };
    persistConfig({ ...config, fences: [...config.fences, newFence] });
    setNewFenceTitle("");
  };

  const handleAddTabToFence = (fenceId: string, mappedPath: string | null = null) => {
    const nextFences = config.fences.map((f) => {
      if (f.id !== fenceId) return f;
      const tabId = `tab-${Date.now()}`;
      const label = mappedPath
        ? mappedPath.split(/[\\/]/).filter(Boolean).pop() || mappedPath
        : `标签 ${f.tabs.length + 1}`;
      const newTab: FenceTab = {
        id: tabId,
        title: label,
        mapped_path: mappedPath,
        item_paths: [],
      };
      return {
        ...f,
        tabs: [...f.tabs, newTab],
        active_tab_id: tabId,
      };
    });
    persistConfig({ ...config, fences: nextFences });
  };

  const handleMapFolderAsFence = async (targetFenceId?: string) => {
    const selected = await open({
      directory: true,
      multiple: false,
      title: "选择要映射到桌面的文件夹（如 D:\\ 或 E:\\ 目录）",
    });
    if (typeof selected === "string" && selected.length > 0) {
      if (targetFenceId) {
        handleAddTabToFence(targetFenceId, selected);
        return;
      }
      const folderName =
        selected.split(/[\\/]/).filter(Boolean).pop() || selected;
      const tabId = `tab-${Date.now()}`;
      const width = 340;
      const height = 280;
      const { x, y } = await getTopRightSpawnPos(
        width,
        height,
        config.fences.length
      );
      const newFence: Fence = {
        id: `fence-map-${Date.now()}`,
        x,
        y,
        width,
        height,
        collapsed: false,
        color: "rgba(10, 14, 22, 0.72)",
        tabs: [
          {
            id: tabId,
            title: folderName,
            mapped_path: selected,
            item_paths: [],
          },
        ],
        active_tab_id: tabId,
        view_mode: "list",
        locked: false,
      };
      persistConfig({ ...config, fences: [...config.fences, newFence] });
    }
  };

  const restorePathsToDesktop = async (paths: string[]) => {
    for (const p of paths) {
      try {
        await invoke("restore_to_desktop", { path: p });
      } catch {
        // ignore non-vault paths
      }
    }
  };

  const handleDeleteFence = async (fenceId: string) => {
    const target = config.fences.find((f) => f.id === fenceId);
    if (target) {
      const paths = target.tabs
        .filter((t) => !t.mapped_path)
        .flatMap((t) => t.item_paths);
      await restorePathsToDesktop(paths);
    }
    persistConfig({
      ...config,
      fences: config.fences.filter((f) => f.id !== fenceId),
    });
  };

  const handleDeleteTab = async (fenceId: string, tabId: string) => {
    const targetFence = config.fences.find((f) => f.id === fenceId);
    const targetTab = targetFence?.tabs.find((t) => t.id === tabId);
    if (targetTab && !targetTab.mapped_path) {
      await restorePathsToDesktop(targetTab.item_paths);
    }
    const nextFences = config.fences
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
    persistConfig({ ...config, fences: nextFences });
  };

  const handleToggleAutoStart = async (enabled: boolean) => {
    try {
      await invoke("set_auto_start", { enabled });
      persistConfig({ ...config, auto_start: enabled });
    } catch (err) {
      console.error("Failed to set auto start:", err);
    }
  };

  const handleToggleNativeIcons = (hide: boolean) => {
    invoke("toggle_native_icons", { visible: !hide }).catch(console.error);
    persistConfig({ ...config, hide_native_icons: hide });
  };

  const handleUpdateFenceTheme = (fenceId: string, themeId: string) => {
    persistConfig({
      ...config,
      fences: config.fences.map((f) =>
        f.id === fenceId ? { ...f, theme: themeId } : f
      ),
    });
  };

  const handleResetFenceIconSize = (fenceId: string) => {
    persistConfig({
      ...config,
      fences: config.fences.map((f) =>
        f.id === fenceId ? { ...f, icon_size: null } : f
      ),
    });
  };

  const handleSaveProxy = async (
    nextUrl = proxyUrlDraft.trim(),
    nextEnabled = Boolean(config.proxy_enabled)
  ) => {
    setSavingProxy(true);
    try {
      const nextCfg: AppConfig = {
        ...config,
        proxy_enabled: nextEnabled,
        proxy_url: nextUrl,
      };
      await invoke("save_app_config", { config: nextCfg });
      setConfig(nextCfg);
      setProxyJustSaved(true);
      if (savedBtnTimerRef.current !== null) {
        window.clearTimeout(savedBtnTimerRef.current);
      }
      savedBtnTimerRef.current = window.setTimeout(() => {
        setProxyJustSaved(false);
      }, 1800);
      showSettingsToast(
        nextEnabled && nextUrl
          ? `代理配置已保存（${nextUrl}）`
          : "代理配置已保存",
        true
      );
    } catch (err) {
      showSettingsToast(`保存代理配置失败：${String(err)}`, false);
    } finally {
      setSavingProxy(false);
    }
  };

  const handleClearAllFences = async () => {
    setShowClearConfirm(false);
    try {
      await invoke("restore_all_vault_files");
    } catch {
      const allPaths = config.fences.flatMap((f) =>
        f.tabs.filter((t) => !t.mapped_path).flatMap((t) => t.item_paths)
      );
      await restorePathsToDesktop(allPaths);
    }
    persistConfig({ ...config, fences: [], rules: [] });
  };

  const allTabOptions = config.fences.flatMap((fence, fIdx) =>
    fence.tabs.map((tab) => ({
      id: tab.id,
      label: `分区 #${fIdx + 1} / ${tab.title}${tab.mapped_path ? " (映射)" : ""}`,
    }))
  );
  const effectiveTargetTabId =
    allTabOptions.some((t) => t.id === ruleTargetTabId)
      ? ruleTargetTabId
      : allTabOptions[0]?.id ?? "";

  const handleAddRule = () => {
    if (!effectiveTargetTabId) {
      showSettingsToast("请先在「分区与标签管理」中创建至少一个分区", false);
      return;
    }
    const needsPattern =
      ruleMatchType === "ext" || ruleMatchType === "keyword";
    const trimmedPattern = rulePattern.trim();
    if (needsPattern && !trimmedPattern) {
      showSettingsToast(
        ruleMatchType === "ext"
          ? "请输入至少一个扩展名（如 pdf,docx）"
          : "请输入名称关键词",
        false
      );
      return;
    }
    const defaultName =
      ruleName.trim() ||
      (trimmedPattern
        ? `${getMatchTypeLabel(ruleMatchType)}: ${trimmedPattern}`
        : getMatchTypeLabel(ruleMatchType));

    const nextRule: OrganizeRule = {
      id: `rule-${Date.now()}`,
      name: defaultName,
      target_tab_id: effectiveTargetTabId,
      match_type: ruleMatchType,
      pattern: trimmedPattern,
      enabled: true,
    };
    persistConfig({ ...config, rules: [...config.rules, nextRule] });
    setRuleName("");
    setRulePattern("");
    showSettingsToast(`已添加规则「${defaultName}」`);
  };

  const handleAddPresetRule = (preset: RulePreset) => {
    if (!effectiveTargetTabId) {
      showSettingsToast("请先创建至少一个目标分区", false);
      return;
    }
    const nextRule: OrganizeRule = {
      id: `rule-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      name: preset.name,
      target_tab_id: effectiveTargetTabId,
      match_type: preset.match_type,
      pattern: preset.pattern,
      enabled: true,
    };
    persistConfig({ ...config, rules: [...config.rules, nextRule] });
    showSettingsToast(`已添加预设规则「${preset.name}」`);
  };

  const handleToggleRule = (ruleId: string, enabled: boolean) => {
    const nextRules = config.rules.map((r) =>
      r.id === ruleId ? { ...r, enabled } : r
    );
    persistConfig({ ...config, rules: nextRules });
  };

  const handleDeleteRule = (ruleId: string) => {
    persistConfig({
      ...config,
      rules: config.rules.filter((r) => r.id !== ruleId),
    });
  };

  const handleChangeRuleTarget = (ruleId: string, targetTabId: string) => {
    const nextRules = config.rules.map((r) =>
      r.id === ruleId ? { ...r, target_tab_id: targetTabId } : r
    );
    persistConfig({ ...config, rules: nextRules });
  };

  const handleMoveRule = (index: number, delta: -1 | 1) => {
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= config.rules.length) return;
    const nextRules = [...config.rules];
    const [moved] = nextRules.splice(index, 1);
    nextRules.splice(targetIdx, 0, moved);
    persistConfig({ ...config, rules: nextRules });
  };

  const handleTriggerOrganize = async () => {
    if (config.rules.filter((r) => r.enabled).length === 0) {
      showSettingsToast("请先添加并启用至少一条整理规则", false);
      return;
    }
    setOrganizing(true);
    try {
      await invoke("trigger_one_click_organize");
    } catch (err) {
      setOrganizing(false);
      showSettingsToast(`触发整理失败：${String(err)}`, false);
    }
  };

  return (
    <div className="settings-shell">
      <aside className="settings-sidebar">
        <div className="brand">
          <img src={appIcon} alt="DeskBox" className="brand-icon" />
          <div>
            <div className="brand-title">DeskBox 桌盒</div>
            <div className="brand-sub">控制中心 v1.5.0</div>
          </div>
        </div>

        <nav className="nav-list">
          <button
            className={`nav-item ${activeNav === "fences" ? "active" : ""}`}
            onClick={() => setActiveNav("fences")}
          >
            <LayoutGrid size={16} /> 分区与标签管理
          </button>
          <button
            className={`nav-item ${activeNav === "rules" ? "active" : ""}`}
            onClick={() => setActiveNav("rules")}
          >
            <Sparkles size={16} />
            <span>自动整理规则</span>
            {config.rules.some((r) => r.enabled) && (
              <span
                className="nav-proxy-dot"
                title={`已启用 ${config.rules.filter((r) => r.enabled).length} 条规则`}
              />
            )}
          </button>
          <button
            className={`nav-item ${activeNav === "settings" ? "active" : ""}`}
            onClick={() => setActiveNav("settings")}
          >
            <Settings size={16} />
            <span>桌面与隐私设置</span>
            {updateInfo?.has_update && (
              <span className="nav-update-dot" title="发现新版本" />
            )}
          </button>
          <button
            className={`nav-item ${activeNav === "proxy" ? "active" : ""}`}
            onClick={() => setActiveNav("proxy")}
          >
            <Globe size={16} />
            <span>网络代理</span>
            {config.proxy_enabled && (
              <span className="nav-proxy-dot" title="已启用代理" />
            )}
          </button>
        </nav>

        <div className="sidebar-footer">
          <p className="hint-text">
            关闭本窗口会最小化到右下角托盘，桌面分区继续在后台运行。
          </p>
        </div>
      </aside>

      <main className="settings-content">
        {activeNav === "fences" && (
          <section className="settings-section">
            <div className="section-header">
              <h2>分区与子标签管理</h2>
              <p>按需添加桌面分区或映射文件夹，支持直接拖入文件与多 Tab 切换。</p>
            </div>

            <div className="quick-bar">
              <input
                type="text"
                placeholder="输入新分区名称（如：常用软件、工作文档）"
                value={newFenceTitle}
                onChange={(e) => setNewFenceTitle(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleCreateFence()}
              />
              <button className="primary-btn" onClick={handleCreateFence}>
                <Plus size={15} /> 新建桌面分区
              </button>
              <button
                className="secondary-btn"
                onClick={() => handleMapFolderAsFence()}
              >
                <FolderPlus size={15} /> 映射本地文件夹
              </button>
            </div>

            {config.fences.length === 0 ? (
              <div className="empty-state">
                <LayoutGrid size={36} opacity={0.4} />
                <h3>当前还没有桌面分区</h3>
                <p>点击上方“新建桌面分区”或“映射本地文件夹”开始自由定制你的桌面。</p>
              </div>
            ) : (
              <div className="fence-manage-list">
                {config.fences.map((fence, idx) => {
                  const selectedThemeId = getSelectedThemeId(fence.theme);
                  return (
                  <div key={fence.id} className="fence-manage-card">
                    <div className="fence-manage-top">
                      <div className="fence-manage-title">
                        <strong>分区 #{idx + 1}</strong>
                        <span className="badge">{fence.tabs.length} 个标签页</span>
                        {fence.icon_size != null && (
                          <button
                            className="badge badge-clickable"
                            title="点击恢复跟随全局默认图标大小"
                            onClick={() => handleResetFenceIconSize(fence.id)}
                          >
                            独立图标 {fence.icon_size}px ×
                          </button>
                        )}
                      </div>
                      <div className="fence-manage-btns">
                        <button
                          className="small-btn"
                          onClick={() => handleAddTabToFence(fence.id, null)}
                        >
                          + 桌面子标签
                        </button>
                        <button
                          className="small-btn"
                          onClick={() => handleMapFolderAsFence(fence.id)}
                        >
                          + 映射子标签
                        </button>
                        <button
                          className="icon-btn danger"
                          title="解散此分区"
                          onClick={() => handleDeleteFence(fence.id)}
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    </div>

                    <div className="tab-chips">
                      {fence.tabs.map((tab) => (
                        <div key={tab.id} className="tab-chip">
                          <span>
                            {tab.title}
                            {tab.mapped_path ? " (映射)" : ` (${tab.item_paths.length})`}
                          </span>
                          <button
                            title="移除该标签"
                            onClick={() => handleDeleteTab(fence.id, tab.id)}
                          >
                            ×
                          </button>
                        </div>
                      ))}
                    </div>

                    <div className="fence-theme-row">
                      <span className="fence-theme-label">主题配色：</span>
                      <div className="fence-theme-swatches">
                        {FENCE_THEMES.map((t) => {
                          const isSelected = t.id === selectedThemeId;
                          return (
                            <button
                              key={t.id}
                              className={`theme-swatch small ${
                                isSelected ? "active" : ""
                              } ${t.isLight ? "light-swatch" : ""} ${
                                t.id === "auto" ? "auto-swatch" : ""
                              }`}
                              style={{ background: t.swatch }}
                              title={t.name}
                              onClick={() => handleUpdateFenceTheme(fence.id, t.id)}
                            >
                              {isSelected && <Check size={10} strokeWidth={3} />}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {activeNav === "rules" && (
          <section className="settings-section">
            <div className="section-header">
              <h2>自动整理规则</h2>
              <p>
                按文件扩展名、关键词、快捷方式或文件夹类型，自动将桌面新增文件归入指定分区或映射目录。
              </p>
            </div>

            <div className="setting-group-card">
              <div className="setting-row">
                <div className="setting-info">
                  <strong>桌面新增文件自动归类</strong>
                  <p>
                    开启后，新保存到桌面的文件会按下方规则顺序自动收纳至对应分区（主动拖回桌面的文件不会被拉回）。
                  </p>
                </div>
                <ToggleSwitch
                  checked={config.auto_organize}
                  onChange={(checked) =>
                    persistConfig({ ...config, auto_organize: checked })
                  }
                />
              </div>

              <div className="setting-row">
                <div className="setting-info">
                  <strong>一键整理当前桌面</strong>
                  <p>
                    立即扫描当前桌面上的所有文件与快捷方式，按已启用的规则归入对应分区或映射文件夹。
                  </p>
                </div>
                <button
                  className="primary-btn"
                  disabled={organizing}
                  onClick={handleTriggerOrganize}
                >
                  <Wand2 size={15} />
                  {organizing ? "正在整理..." : "一键整理桌面"}
                </button>
              </div>
            </div>

            <div className="setting-group-label">新建归类规则</div>
            <div className="setting-group-card rule-editor-card">
              {allTabOptions.length === 0 ? (
                <div className="rule-empty-warn">
                  <AlertTriangle size={16} />
                  <span>
                    请先在「分区与标签管理」中新建至少一个桌面分区或映射文件夹，再配置归类规则。
                  </span>
                </div>
              ) : (
                <>
                  <div className="rule-form-grid">
                    <div className="rule-field">
                      <label>规则名称</label>
                      <input
                        type="text"
                        placeholder="如：办公文档（留空自动命名）"
                        value={ruleName}
                        onChange={(e) => setRuleName(e.target.value)}
                      />
                    </div>
                    <div className="rule-field">
                      <label>匹配方式</label>
                      <select
                        value={ruleMatchType}
                        onChange={(e) =>
                          setRuleMatchType(
                            e.target.value as OrganizeRule["match_type"]
                          )
                        }
                      >
                        <option value="ext">按文件扩展名</option>
                        <option value="keyword">按文件名关键词</option>
                        <option value="is_shortcut">快捷方式 (.lnk / .url)</option>
                        <option value="is_dir">文件夹</option>
                      </select>
                    </div>
                    <div className="rule-field">
                      <label>
                        {ruleMatchType === "ext"
                          ? "扩展名（逗号分隔）"
                          : ruleMatchType === "keyword"
                          ? "关键词（逗号分隔）"
                          : "名称过滤（可选）"}
                      </label>
                      <input
                        type="text"
                        placeholder={
                          ruleMatchType === "ext"
                            ? "例如：pdf,docx,xlsx"
                            : ruleMatchType === "keyword"
                            ? "例如：截图,周报,合同"
                            : "留空匹配全部，或填关键词过滤"
                        }
                        value={rulePattern}
                        onChange={(e) => setRulePattern(e.target.value)}
                        onKeyDown={(e) => e.key === "Enter" && handleAddRule()}
                      />
                    </div>
                    <div className="rule-field">
                      <label>归入目标分区 / 标签</label>
                      <select
                        value={effectiveTargetTabId}
                        onChange={(e) => setRuleTargetTabId(e.target.value)}
                      >
                        {allTabOptions.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="rule-form-actions">
                    <div className="rule-presets">
                      <span className="rule-presets-label">快捷预设：</span>
                      {RULE_PRESETS.map((preset) => (
                        <button
                          key={preset.name}
                          className="small-btn"
                          title={preset.description}
                          onClick={() => handleAddPresetRule(preset)}
                        >
                          + {preset.name}
                        </button>
                      ))}
                    </div>
                    <button className="primary-btn" onClick={handleAddRule}>
                      <Plus size={15} /> 添加规则
                    </button>
                  </div>
                </>
              )}
            </div>

            <div className="setting-group-label">
              已配置规则（按从上到下优先匹配，共 {config.rules.length} 条）
            </div>
            {config.rules.length === 0 ? (
              <div className="empty-state">
                <Sparkles size={36} opacity={0.4} />
                <h3>还没有自动整理规则</h3>
                <p>在上方填写条件或点击快捷预设，即可让桌面文件自动归位。</p>
              </div>
            ) : (
              <div className="rule-list">
                {config.rules.map((rule, idx) => {
                  const targetValid = allTabOptions.some(
                    (opt) => opt.id === rule.target_tab_id
                  );
                  return (
                    <div
                      key={rule.id}
                      className={`rule-item-card ${
                        rule.enabled ? "" : "rule-disabled"
                      }`}
                    >
                      <div className="rule-item-main">
                        <div className="rule-item-head">
                          <strong>{rule.name}</strong>
                          <span className="badge">
                            {getMatchTypeLabel(rule.match_type)}
                          </span>
                          {rule.pattern && (
                            <code className="rule-pattern-code">
                              {rule.pattern}
                            </code>
                          )}
                          {!targetValid && (
                            <span className="badge badge-warn">
                              目标标签已删除
                            </span>
                          )}
                        </div>
                        <div className="rule-item-target">
                          <span>归入：</span>
                          <select
                            className="rule-target-select"
                            value={targetValid ? rule.target_tab_id : ""}
                            onChange={(e) =>
                              handleChangeRuleTarget(rule.id, e.target.value)
                            }
                          >
                            {!targetValid && (
                              <option value="" disabled>
                                请重新选择目标标签...
                              </option>
                            )}
                            {allTabOptions.map((opt) => (
                              <option key={opt.id} value={opt.id}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                      <div className="rule-item-actions">
                        <button
                          className="icon-btn"
                          title="上移优先级"
                          disabled={idx === 0}
                          onClick={() => handleMoveRule(idx, -1)}
                        >
                          <ArrowUp size={14} />
                        </button>
                        <button
                          className="icon-btn"
                          title="下移优先级"
                          disabled={idx === config.rules.length - 1}
                          onClick={() => handleMoveRule(idx, 1)}
                        >
                          <ArrowDown size={14} />
                        </button>
                        <ToggleSwitch
                          checked={rule.enabled}
                          onChange={(checked) =>
                            handleToggleRule(rule.id, checked)
                          }
                        />
                        <button
                          className="icon-btn danger"
                          title="删除规则"
                          onClick={() => handleDeleteRule(rule.id)}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {activeNav === "settings" && (
          <section className="settings-section">
            <div className="section-header">
              <h2>桌面与隐私设置</h2>
              <p>控制开机启动、快捷方式箭头、双击隐藏、透明度与窗口层级。</p>
            </div>

            <div className="setting-group-label">通用设置</div>
            <div className="setting-group-card">
              <div className="setting-row">
                <div className="setting-info">
                  <div className="setting-title">开机自动启动</div>
                  <div className="setting-desc">
                    登录 Windows 时自动在后台启动桌面分区整理（当前用户启动项）
                  </div>
                </div>
                <ToggleSwitch
                  checked={Boolean(config.auto_start)}
                  onChange={handleToggleAutoStart}
                />
              </div>

              <div className="setting-row">
                <div className="setting-info">
                  <div className="setting-title">显示快捷方式小箭头</div>
                  <div className="setting-desc">
                    关闭后，分区内的软件快捷方式图标将去除左下角小箭头
                  </div>
                </div>
                <ToggleSwitch
                  checked={config.show_shortcut_arrow ?? true}
                  onChange={(checked) =>
                    persistConfig({ ...config, show_shortcut_arrow: checked })
                  }
                />
              </div>

              <div className="setting-row">
                <div className="setting-info">
                  <div className="setting-title">双击隐藏桌面图标及桌面分区</div>
                  <div className="setting-desc">
                    双击桌面空白处一键隐藏或恢复所有桌面图标与分区卡片
                  </div>
                </div>
                <ToggleSwitch
                  checked={config.double_click_hide_desktop ?? true}
                  onChange={(checked) =>
                    persistConfig({ ...config, double_click_hide_desktop: checked })
                  }
                />
              </div>
            </div>

            <div className="setting-group-label">外观与显示</div>
            <div className="setting-group-card">
              <div className="setting-row">
                <div className="setting-info">
                  <div className="setting-title">外观主题</div>
                  <div className="setting-desc">
                    控制设置中心及未单独配色的桌面分区，默认跟随系统浅色 / 深色模式自动切换
                  </div>
                </div>
                <div className="theme-mode-segmented">
                  {(
                    [
                      { id: "system", label: "跟随系统", icon: Monitor },
                      { id: "light", label: "浅色", icon: Sun },
                      { id: "dark", label: "深色", icon: Moon },
                    ] as const
                  ).map(({ id, label, icon: Icon }) => (
                    <button
                      key={id}
                      className={`theme-mode-btn ${
                        themeMode === id ? "active" : ""
                      }`}
                      onClick={() =>
                        persistConfig({ ...config, theme_mode: id })
                      }
                    >
                      <Icon size={13} />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="setting-row">
                <div className="setting-info">
                  <div className="setting-title">默认分区图标大小</div>
                  <div className="setting-desc">
                    调节未单独设置分区的默认图标尺寸（在任意分区内按住 Ctrl + 鼠标滚轮可单独缩放该分区图标）
                  </div>
                </div>
                <div className="opacity-control">
                  <input
                    type="range"
                    min={20}
                    max={64}
                    step={2}
                    value={config.icon_size ?? 36}
                    onChange={(e) =>
                      persistConfig({
                        ...config,
                        icon_size: Number(e.target.value),
                      })
                    }
                  />
                  <span className="opacity-value">
                    {config.icon_size ?? 36}px
                  </span>
                </div>
              </div>

              <div className="setting-row">
                <div className="setting-info">
                  <div className="setting-title">分区背景透明度</div>
                  <div className="setting-desc">
                    实时调节所有桌面分区的磨砂背景不透明度
                  </div>
                </div>
                <div className="opacity-control">
                  <input
                    type="range"
                    min={10}
                    max={100}
                    step={1}
                    value={Math.round((config.fence_opacity ?? 0.72) * 100)}
                    onChange={(e) =>
                      persistConfig({
                        ...config,
                        fence_opacity: Number(e.target.value) / 100,
                      })
                    }
                  />
                  <span className="opacity-value">
                    {Math.round((config.fence_opacity ?? 0.72) * 100)}%
                  </span>
                </div>
              </div>

              <div className="setting-row">
                <div className="setting-info">
                  <div className="setting-title">隐藏分区控制按钮（纯净模式）</div>
                  <div className="setting-desc">
                    隐藏分区左上角折叠/锁定按钮、右上角工具栏及右下角排序与视图切换按钮，让桌面更简洁
                  </div>
                </div>
                <ToggleSwitch
                  checked={Boolean(config.hide_fence_controls)}
                  onChange={(checked) =>
                    persistConfig({ ...config, hide_fence_controls: checked })
                  }
                />
              </div>

              <div className="setting-row">
                <div className="setting-info">
                  <div className="setting-title">隐藏所有桌面分区（隐私模式）</div>
                  <div className="setting-desc">
                    临时隐藏桌面上的所有分区卡片，随时可在此恢复
                  </div>
                </div>
                <ToggleSwitch
                  checked={config.fences_hidden}
                  onChange={(checked) =>
                    persistConfig({ ...config, fences_hidden: checked })
                  }
                />
              </div>

              <div className="setting-row">
                <div className="setting-info">
                  <div className="setting-title">隐藏 Windows 原生桌面图标</div>
                  <div className="setting-desc">
                    隐藏系统默认桌面图标，由分区卡片接管展示（退出时自动恢复）
                  </div>
                </div>
                <ToggleSwitch
                  checked={config.hide_native_icons}
                  onChange={handleToggleNativeIcons}
                />
              </div>

              <div className="setting-row">
                <div className="setting-info">
                  <div className="setting-title">分区窗口始终贴合桌面底层</div>
                  <div className="setting-desc">
                    分区仅显示在桌面壁纸层，不会遮挡其他正在使用的软件窗口
                  </div>
                </div>
                <ToggleSwitch
                  checked={config.always_on_bottom}
                  onChange={(checked) =>
                    persistConfig({ ...config, always_on_bottom: checked })
                  }
                />
              </div>
            </div>

            <div className="setting-group-label">软件更新</div>
            <div className="setting-group-card">
              <div className="setting-row">
                <div className="setting-info">
                  <div className="setting-title">
                    当前版本 v{updateInfo?.current_version ?? "1.3.8"}
                    {updateInfo?.has_update && (
                      <span className="update-new-badge">
                        新版本 v{updateInfo.latest_version}
                      </span>
                    )}
                  </div>
                  <div className="setting-desc">
                    {checkingUpdate
                      ? "正在从 GitHub Releases 检查最新版本..."
                      : updateError
                      ? updateError
                      : updateInfo?.has_update
                      ? `发现新版本 ${updateInfo.release_name}，点击立即更新将下载并静默覆盖升级后自动重启`
                      : updateInfo
                      ? `已是最新版本（v${updateInfo.latest_version}）`
                      : "点击右侧按钮检查 GitHub Releases 最新版本"}
                  </div>
                </div>
                <div className="update-actions">
                  <button
                    className="secondary-btn"
                    disabled={checkingUpdate || downloadingUpdate}
                    onClick={() => handleCheckUpdate(false)}
                  >
                    <RefreshCw
                      size={14}
                      className={checkingUpdate ? "spin" : ""}
                    />
                    {checkingUpdate ? "检查中..." : "检查更新"}
                  </button>
                  {updateInfo?.has_update && updateInfo.download_url && (
                    <button
                      className="primary-btn"
                      disabled={downloadingUpdate}
                      onClick={handleDownloadAndInstall}
                    >
                      <Download size={14} />
                      {downloadingUpdate ? "下载中..." : "立即更新"}
                    </button>
                  )}
                </div>
              </div>

              {downloadingUpdate && updateProgress && (
                <div className="update-progress-wrap">
                  <div className="update-progress-bar">
                    <div
                      className="update-progress-fill"
                      style={{
                        width: `${Math.max(2, Math.min(100, updateProgress.percent))}%`,
                      }}
                    />
                  </div>
                  <div className="update-progress-text">
                    <span>
                      正在下载 {updateInfo?.asset_name ?? "安装包"}...
                    </span>
                    <span>
                      {Math.round(updateProgress.percent)}%
                      {updateProgress.total > 0
                        ? ` (${(updateProgress.downloaded / 1048576).toFixed(1)} / ${(updateProgress.total / 1048576).toFixed(1)} MB)`
                        : ""}
                    </span>
                  </div>
                </div>
              )}

              {updateInfo?.has_update && (
                <div className="update-notes-box">
                  <div className="update-notes-header">
                    <span>更新说明</span>
                    <button
                      className="link-btn"
                      onClick={() =>
                        invoke("open_item", { path: updateInfo.release_url }).catch(
                          console.error
                        )
                      }
                    >
                      <ExternalLink size={12} /> 前往 GitHub 查看
                    </button>
                  </div>
                  <pre className="update-notes-content">
                    {updateInfo.release_notes || "暂无详细更新说明。"}
                  </pre>
                </div>
              )}
            </div>

            <div className="setting-group-label">数据管理</div>
            <div className="setting-group-card">
              <div className="setting-row">
                <div className="setting-info">
                  <div className="setting-title">桌面备份图标目录（本地收纳仓）</div>
                  <div className="setting-desc">
                    打开本地 vault 收纳目录，随时查看拖入分区后安全备份的全部桌面图标与文件
                  </div>
                </div>
                <button
                  className="secondary-btn"
                  onClick={() => invoke("open_vault_dir").catch(console.error)}
                >
                  <FolderOpen size={14} /> 打开备份目录
                </button>
              </div>
            </div>

            <div className="setting-group-card danger-card" style={{ marginTop: 12 }}>
              <div className="setting-row">
                <div className="setting-info">
                  <div className="setting-title">清空所有分区</div>
                  <div className="setting-desc">
                    恢复为空白初始状态，并将已收纳的桌面文件全部安全还原回桌面
                  </div>
                </div>
                <button
                  className="danger-btn"
                  onClick={() => setShowClearConfirm(true)}
                >
                  清空重置
                </button>
              </div>
            </div>
          </section>
        )}

        {activeNav === "proxy" && (
          <section className="settings-section">
            <div className="section-header">
              <h2>网络代理设置</h2>
              <p>
                配置 HTTP / HTTPS / SOCKS5 代理，用于加速从 GitHub Releases 检查更新与下载安装包。
              </p>
            </div>

            <div className="setting-group-label">代理配置</div>
            <div className="setting-group-card">
              <div className="setting-row">
                <div className="setting-info">
                  <div className="setting-title">启用网络代理</div>
                  <div className="setting-desc">
                    开启后，软件内检查更新和下载安装包将通过下方代理服务器连接 GitHub
                  </div>
                </div>
                <ToggleSwitch
                  checked={Boolean(config.proxy_enabled)}
                  onChange={(checked) => {
                    setProxyTestResult(null);
                    persistConfig({
                      ...config,
                      proxy_enabled: checked,
                      proxy_url: proxyUrlDraft.trim(),
                    });
                  }}
                />
              </div>

              <div className="proxy-form-block">
                <label className="proxy-field-label" htmlFor="proxy-url-input">
                  代理服务器地址
                </label>
                <div className="proxy-input-row">
                  <input
                    id="proxy-url-input"
                    type="text"
                    className="proxy-input"
                    placeholder="例如：http://127.0.0.1:7897 或 socks5://127.0.0.1:7897"
                    value={proxyUrlDraft}
                    onChange={(e) => {
                      setProxyUrlDraft(e.target.value);
                      setProxyJustSaved(false);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        handleSaveProxy();
                      }
                    }}
                  />
                  <button
                    className={`primary-btn ${proxyJustSaved ? "btn-saved" : ""}`}
                    disabled={savingProxy}
                    onClick={() => handleSaveProxy()}
                  >
                    {proxyJustSaved ? (
                      <>
                        <Check size={14} /> 已保存
                      </>
                    ) : savingProxy ? (
                      "保存中..."
                    ) : (
                      "保存"
                    )}
                  </button>
                </div>

                <div className="proxy-presets">
                  <span className="proxy-presets-label">常用本地代理：</span>
                  {[
                    { label: "Clash Verge (7897)", url: "http://127.0.0.1:7897" },
                    { label: "Clash (7890)", url: "http://127.0.0.1:7890" },
                    { label: "v2rayN (10809)", url: "http://127.0.0.1:10809" },
                    { label: "SOCKS5 (7897)", url: "socks5://127.0.0.1:7897" },
                  ].map((preset) => (
                    <button
                      key={preset.label}
                      className="small-btn"
                      onClick={() => {
                        setProxyUrlDraft(preset.url);
                        setProxyTestResult(null);
                        handleSaveProxy(preset.url, true);
                      }}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>

                <div className="proxy-actions-row">
                  <button
                    className="secondary-btn"
                    disabled={testingProxy}
                    onClick={async () => {
                      setTestingProxy(true);
                      setProxyTestResult(null);
                      const trimmed = proxyUrlDraft.trim();
                      persistConfig({ ...config, proxy_url: trimmed });
                      try {
                        const msg = await invoke<string>("test_network_proxy", {
                          proxyEnabled: Boolean(config.proxy_enabled),
                          proxyUrl: trimmed,
                        });
                        setProxyTestResult({ ok: true, message: msg });
                      } catch (err) {
                        setProxyTestResult({ ok: false, message: String(err) });
                      } finally {
                        setTestingProxy(false);
                      }
                    }}
                  >
                    <Wifi size={14} />
                    {testingProxy ? "正在测试 GitHub 连接..." : "测试 GitHub 连接"}
                  </button>
                </div>

                {proxyTestResult && (
                  <div
                    className={`proxy-test-banner ${
                      proxyTestResult.ok ? "ok" : "err"
                    }`}
                  >
                    {proxyTestResult.message}
                  </div>
                )}
              </div>
            </div>
          </section>
        )}
      </main>

      {settingsToast && (
        <div
          className={`settings-toast ${settingsToast.ok ? "ok" : "err"}`}
        >
          {settingsToast.ok && <Check size={14} />}
          <span>{settingsToast.message}</span>
        </div>
      )}

      {showClearConfirm && (
        <div
          className="confirm-backdrop"
          onClick={() => setShowClearConfirm(false)}
        >
          <div className="confirm-modal" onClick={(e) => e.stopPropagation()}>
            <div className="confirm-header">
              <div className="confirm-icon">
                <AlertTriangle size={20} />
              </div>
              <div>
                <h3>确认清空所有分区？</h3>
                <p>
                  此操作将解散所有桌面分区与子标签，并将已收纳的桌面文件全部安全还原回桌面（不会删除任何磁盘文件）。
                </p>
              </div>
            </div>
            <div className="confirm-actions">
              <button
                className="secondary-btn"
                onClick={() => setShowClearConfirm(false)}
              >
                取消
              </button>
              <button className="danger-btn solid" onClick={handleClearAllFences}>
                确认清空并还原
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
