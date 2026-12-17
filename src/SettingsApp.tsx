import React, { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Camera,
  Check,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  FolderPlus,
  Globe,
  Grid2x2,
  HardDrive,
  Image as ImageIcon,
  Keyboard,
  Layers,
  LayoutGrid,
  Monitor,
  Moon,
  MousePointerClick,
  Palette,
  Play,
  Plus,
  Power,
  RefreshCw,
  Save,
  Search,
  Settings,
  ShieldAlert,
  Sliders,
  Sparkles,
  Sun,
  Trash2,
  Wand2,
  Wifi,
} from "lucide-react";
import appIcon from "./assets/app-icon.png";
import { MarkdownView } from "./components/MarkdownView";
import {
  AppConfig,
  DisplayLayoutProfile,
  Fence,
  FenceTab,
  LayoutSnapshot,
  MonitorBounds,
  OrganizeRule,
  OverlayBounds,
  SearchIndexRoot,
  SearchIndexStatus,
  ThemeMode,
  UpdateInfo,
  UpdateProgress,
} from "./types";
import {
  applyDisplayLayoutProfile,
  applySnapshotToConfig,
  computeDisplayTopology,
  createSnapshotFromConfig,
  upsertDisplayLayoutProfile,
} from "./utils/layout";
import {
  getMatchTypeLabel,
  RULE_PRESETS,
  RulePreset,
} from "./utils/organize";
import { computeNewFencePosition } from "./utils/snap";
import { useResolvedTheme } from "./utils/systemTheme";
import { FENCE_THEMES, getSelectedThemeId } from "./utils/themes";

type NavKey = "fences" | "rules" | "scenes" | "search" | "settings" | "proxy";

function formatKeyFromEvent(e: KeyboardEvent): string | null {
  const key = e.key;
  if (["Control", "Alt", "Shift", "Meta"].includes(key)) {
    return null;
  }
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  if (e.metaKey) parts.push("Win");

  let mainKey = "";
  if (e.code === "Space" || key === " ") {
    mainKey = "Space";
  } else if (/^Key[A-Z]$/.test(e.code)) {
    mainKey = e.code.slice(3);
  } else if (/^Digit[0-9]$/.test(e.code)) {
    mainKey = e.code.slice(5);
  } else if (/^F([1-9]|1[0-2])$/.test(e.code)) {
    mainKey = e.code;
  } else if (
    ["Enter", "Tab", "Backspace", "Delete", "Home", "End", "PageUp", "PageDown"].includes(
      key
    )
  ) {
    mainKey = key;
  } else if (key.startsWith("Arrow")) {
    mainKey = key.slice(5);
  } else if (key.length === 1 && /^[a-zA-Z0-9`\-=[\]\\;',./]$/.test(key)) {
    mainKey = key.toUpperCase();
  }

  if (!mainKey) return null;
  const isFnKey = /^F([1-9]|1[0-2])$/.test(mainKey);
  if (parts.length === 0 && !isFnKey) {
    return null;
  }
  parts.push(mainKey);
  return parts.join("+");
}

function formatIndexTime(ms: number): string {
  if (!ms) return "尚未索引";
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}:${ss}`;
}

interface ToggleSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  showLabel?: boolean;
}

const ToggleSwitch: React.FC<ToggleSwitchProps> = ({
  checked,
  onChange,
  showLabel = true,
}) => (
  <label className="toggle-switch-wrap">
    {showLabel && (
      <span className="toggle-state-label">{checked ? "开" : "关"}</span>
    )}
    <span className="toggle-switch">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="toggle-slider" />
    </span>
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
  const [searchIndexStatus, setSearchIndexStatus] =
    useState<SearchIndexStatus | null>(null);
  const [recordingHotkey, setRecordingHotkey] = useState(false);
  const [hotkeyError, setHotkeyError] = useState<string | null>(null);
  const [quickIndexPresets, setQuickIndexPresets] = useState<
    [string, string][]
  >([]);
  const [sceneName, setSceneName] = useState("");
  const [sceneDesc, setSceneDesc] = useState("");
  const [currentOverlayBounds, setCurrentOverlayBounds] =
    useState<OverlayBounds | null>(null);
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
    invoke<SearchIndexStatus>("get_search_index_status")
      .then((st) => setSearchIndexStatus(st))
      .catch(console.error);
    invoke<[string, string][]>("get_quick_index_presets")
      .then((list) => setQuickIndexPresets(list))
      .catch(console.error);

    const unlistenPromise = listen<AppConfig>("config-updated", (event) => {
      setConfig(event.payload);
    });

    const unlistenSearchIndex = listen<SearchIndexStatus>(
      "search-index-updated",
      (event) => {
        setSearchIndexStatus(event.payload);
      }
    );

    const unlistenNavigate = listen<string>("settings-navigate", (event) => {
      const target = event.payload as NavKey;
      if (
        ["fences", "rules", "scenes", "search", "settings", "proxy"].includes(
          target
        )
      ) {
        setActiveNav(target);
      }
    });

    invoke<OverlayBounds>("get_overlay_bounds")
      .then((b) => setCurrentOverlayBounds(b))
      .catch(() => {});
    const unlistenBounds = listen<OverlayBounds>(
      "overlay-bounds-changed",
      (event) => {
        if (event.payload) {
          setCurrentOverlayBounds(event.payload);
        }
      }
    );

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
      unlistenSearchIndex.then((u) => u());
      unlistenNavigate.then((u) => u());
      unlistenBounds.then((u) => u());
      unlistenProgress.then((u) => u());
      unlistenOrganize.then((u) => u());
    };
  }, [handleCheckUpdate, showSettingsToast]);

  const applyHotkeyChange = useCallback(
    async (enabled: boolean, shortcut: string) => {
      if (!config) return;
      setHotkeyError(null);
      try {
        await invoke("update_search_hotkey", { enabled, shortcut });
        persistConfig({
          ...config,
          search_enabled: enabled,
          search_hotkey: shortcut,
        });
        showSettingsToast(
          enabled
            ? `全局搜索快捷键已更新为 ${shortcut}`
            : "已关闭全局搜索快捷键"
        );
      } catch (err) {
        const msg = String(err);
        setHotkeyError(msg);
        showSettingsToast(msg, false);
      }
    },
    [config, persistConfig, showSettingsToast]
  );

  useEffect(() => {
    if (!recordingHotkey) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setRecordingHotkey(false);
        return;
      }
      const combo = formatKeyFromEvent(e);
      if (!combo) return;
      setRecordingHotkey(false);
      applyHotkeyChange(config?.search_enabled ?? true, combo);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [recordingHotkey, applyHotkeyChange, config?.search_enabled]);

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
    const fenceId = `fence-${Date.now()}`;
    const tabId = `tab-${Date.now()}`;
    const width = 340;
    const height = 280;
    const { x, y } = await getTopRightSpawnPos(
      width,
      height,
      config.fences.length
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
    persistConfig({ ...config, fences: [...config.fences, newFence] });
    setNewFenceTitle("");
  };

  const handleAddTabToFence = async (
    fenceId: string,
    mappedPath: string | null = null
  ) => {
    const targetFence = config.fences.find((f) => f.id === fenceId);
    if (!targetFence) return;
    const tabId = `tab-${Date.now()}`;
    const label = mappedPath
      ? mappedPath.split(/[\\/]/).filter(Boolean).pop() || mappedPath
      : `标签 ${targetFence.tabs.length + 1}`;
    const vaultFolder = mappedPath
      ? null
      : await invoke<string>("ensure_fence_vault_dir", {
          fenceId: tabId,
          fenceTitle: label,
          existingFolder: null,
        }).catch(() => null);
    const nextFences = config.fences.map((f) => {
      if (f.id !== fenceId) return f;
      const newTab: FenceTab = {
        id: tabId,
        title: label,
        mapped_path: mappedPath,
        item_paths: [],
        vault_folder: vaultFolder,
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
      showSettingsToast(String(err), false);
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

  const indexRoots: SearchIndexRoot[] = config.search_index_roots ?? [];

  const handleAddIndexRootPath = (folderPath: string, customLabel?: string) => {
    const normalized = folderPath.trim();
    if (!normalized) return;
    if (
      indexRoots.some(
        (r) => r.path.toLowerCase() === normalized.toLowerCase()
      )
    ) {
      showSettingsToast("该目录已在索引列表中", false);
      return;
    }
    const label =
      customLabel ||
      normalized.split(/[\\/]/).filter(Boolean).pop() ||
      normalized;
    const newRoot: SearchIndexRoot = {
      id: `root-${Date.now()}`,
      path: normalized,
      label,
      enabled: true,
    };
    persistConfig({
      ...config,
      search_index_roots: [...indexRoots, newRoot],
    });
    showSettingsToast(`已新建索引「${label}」，正在后台建立索引...`);
  };

  const handlePickNewIndexRoot = async () => {
    const selected = await open({
      directory: true,
      multiple: false,
      title: "选择要新建全局搜索索引的目录或磁盘",
    });
    if (typeof selected === "string" && selected.length > 0) {
      handleAddIndexRootPath(selected);
    }
  };

  const handleToggleIndexRoot = (rootId: string, enabled: boolean) => {
    const nextRoots = indexRoots.map((r) =>
      r.id === rootId ? { ...r, enabled } : r
    );
    persistConfig({ ...config, search_index_roots: nextRoots });
  };

  const handleDeleteIndexRoot = (rootId: string) => {
    const nextRoots = indexRoots.filter((r) => r.id !== rootId);
    persistConfig({ ...config, search_index_roots: nextRoots });
    showSettingsToast("已移除该索引目录");
  };

  const handleRebuildIndex = (rootId?: string) => {
    invoke("rebuild_search_index", { rootId: rootId ?? null }).catch(
      console.error
    );
    showSettingsToast(rootId ? "正在重建该目录索引..." : "正在重建全部索引...");
  };

  return (
    <div className="settings-shell">
      <aside className="settings-sidebar">
        <div className="brand">
          <img src={appIcon} alt="DeskBox" className="brand-icon" />
          <div>
            <div className="brand-title">DeskBox 桌盒</div>
            <div className="brand-sub">控制中心 v1.9.0</div>
          </div>
        </div>

        <nav className="nav-list">
          <button
            className={`nav-item ${activeNav === "fences" ? "active" : ""}`}
            onClick={() => setActiveNav("fences")}
          >
            <span className="nav-icon nav-icon-blue">
              <LayoutGrid size={16} />
            </span>
            <span className="nav-label">分区与标签管理</span>
          </button>
          <button
            className={`nav-item ${activeNav === "rules" ? "active" : ""}`}
            onClick={() => setActiveNav("rules")}
          >
            <span className="nav-icon nav-icon-purple">
              <Sparkles size={16} />
            </span>
            <span className="nav-label">自动整理规则</span>
            {config.rules.some((r) => r.enabled) && (
              <span
                className="nav-proxy-dot"
                title={`已启用 ${config.rules.filter((r) => r.enabled).length} 条规则`}
              />
            )}
          </button>
          <button
            className={`nav-item ${activeNav === "scenes" ? "active" : ""}`}
            onClick={() => setActiveNav("scenes")}
          >
            <span className="nav-icon nav-icon-indigo">
              <Camera size={16} />
            </span>
            <span className="nav-label">布局与场景</span>
            {(config.layout_snapshots?.length ?? 0) > 0 && (
              <span
                className="nav-proxy-dot"
                title={`已保存 ${config.layout_snapshots?.length} 个场景快照`}
              />
            )}
          </button>
          <button
            className={`nav-item ${activeNav === "search" ? "active" : ""}`}
            onClick={() => setActiveNav("search")}
          >
            <span className="nav-icon nav-icon-amber">
              <Search size={16} />
            </span>
            <span className="nav-label">全局文件搜索</span>
            {searchIndexStatus?.is_indexing && (
              <RefreshCw size={12} className="spin" />
            )}
          </button>
          <button
            className={`nav-item ${activeNav === "settings" ? "active" : ""}`}
            onClick={() => setActiveNav("settings")}
          >
            <span className="nav-icon nav-icon-teal">
              <Settings size={16} />
            </span>
            <span className="nav-label">桌面与隐私设置</span>
            {updateInfo?.has_update && (
              <span className="nav-update-dot" title="发现新版本" />
            )}
          </button>
          <button
            className={`nav-item ${activeNav === "proxy" ? "active" : ""}`}
            onClick={() => setActiveNav("proxy")}
          >
            <span className="nav-icon nav-icon-sky">
              <Globe size={16} />
            </span>
            <span className="nav-label">网络代理</span>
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

            <div className="setting-card-list">
              <div className="setting-card">
                <div className="setting-card-left">
                  <span className="setting-card-icon">
                    <Sparkles size={18} />
                  </span>
                  <div className="setting-info">
                    <div className="setting-title">桌面新增文件自动归类</div>
                    <div className="setting-desc">
                      开启后，新保存到桌面的文件会按下方规则顺序自动收纳至对应分区（主动拖回桌面的文件不会被拉回）
                    </div>
                  </div>
                </div>
                <ToggleSwitch
                  checked={config.auto_organize}
                  onChange={(checked) =>
                    persistConfig({ ...config, auto_organize: checked })
                  }
                />
              </div>

              <div className="setting-card">
                <div className="setting-card-left">
                  <span className="setting-card-icon">
                    <Wand2 size={18} />
                  </span>
                  <div className="setting-info">
                    <div className="setting-title">一键整理当前桌面</div>
                    <div className="setting-desc">
                      立即扫描当前桌面上的所有文件与快捷方式，按已启用的规则归入对应分区或映射文件夹
                    </div>
                  </div>
                </div>
                <button
                  className="primary-btn"
                  disabled={organizing}
                  onClick={handleTriggerOrganize}
                >
                  <Wand2 size={14} />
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
                          showLabel={false}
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

        {activeNav === "scenes" && (
          <section className="settings-section">
            <div className="section-header">
              <h2>布局快照与场景模式</h2>
              <p>
                一键保存与切换不同工作场景（如办公模式、纯净演示模式），并自动记忆不同显示器组合下的分区布局。
              </p>
            </div>

            <div className="setting-group-label">新建场景快照</div>
            <div className="setting-group-card rule-editor-card">
              <div className="scene-create-grid">
                <div className="rule-field">
                  <label>场景名称</label>
                  <input
                    type="text"
                    placeholder="例如：办公模式、演示模式"
                    value={sceneName}
                    onChange={(e) => setSceneName(e.target.value)}
                  />
                </div>
                <div className="rule-field">
                  <label>备注说明（可选）</label>
                  <input
                    type="text"
                    placeholder="记录适用场景，如：外接双屏写代码"
                    value={sceneDesc}
                    onChange={(e) => setSceneDesc(e.target.value)}
                  />
                </div>
                <div className="scene-create-action">
                  <button
                    className="primary-btn"
                    onClick={async () => {
                      const latest = await invoke<AppConfig>("load_app_config").catch(
                        () => config
                      );
                      const name =
                        sceneName.trim() ||
                        `场景 ${(latest.layout_snapshots?.length ?? 0) + 1}`;
                      const snap = createSnapshotFromConfig(
                        latest,
                        name,
                        sceneDesc
                      );
                      persistConfig({
                        ...latest,
                        layout_snapshots: [
                          snap,
                          ...(latest.layout_snapshots ?? []),
                        ],
                        active_snapshot_id: snap.id,
                      });
                      setSceneName("");
                      setSceneDesc("");
                      showSettingsToast(`已保存场景「${snap.name}」`);
                    }}
                  >
                    <Save size={14} /> 保存当前布局
                  </button>
                </div>
              </div>

              <div className="scene-preset-row">
                <span className="scene-preset-label">快捷预设：</span>
                <button
                  className="secondary-btn"
                  onClick={() => {
                    const snap = createSnapshotFromConfig(
                      config,
                      "纯净演示模式",
                      "隐藏全部桌面分区与原生桌面图标，适合投屏/录屏",
                      { fences_hidden: true, hide_native_icons: true }
                    );
                    persistConfig({
                      ...config,
                      layout_snapshots: [
                        snap,
                        ...(config.layout_snapshots ?? []),
                      ],
                    });
                    showSettingsToast("已创建「纯净演示模式」场景");
                  }}
                >
                  <Sparkles size={13} /> 生成「纯净演示模式」
                </button>
                <button
                  className="secondary-btn"
                  onClick={() => {
                    const snap = createSnapshotFromConfig(
                      config,
                      "全显工作模式",
                      "显示所有桌面分区，恢复常规办公视图",
                      { fences_hidden: false, hide_native_icons: false }
                    );
                    snap.fence_states = snap.fence_states.map((s) => ({
                      ...s,
                      hidden: false,
                      collapsed: false,
                    }));
                    persistConfig({
                      ...config,
                      layout_snapshots: [
                        snap,
                        ...(config.layout_snapshots ?? []),
                      ],
                    });
                    showSettingsToast("已创建「全显工作模式」场景");
                  }}
                >
                  <LayoutGrid size={13} /> 生成「全显工作模式」
                </button>
              </div>

              {config.fences.length > 0 && (
                <div className="scene-visibility-section">
                  <div className="scene-visibility-header">
                    <span>单分区显隐控制</span>
                    <span className="scene-visibility-hint">
                      点击切换某个分区在桌面显示或隐藏，调整后再保存为场景
                    </span>
                  </div>
                  <div className="scene-fence-chips">
                    {config.fences.map((f) => {
                      const title = f.tabs[0]?.title || "未命名分区";
                      const isHidden = Boolean(f.hidden);
                      return (
                        <button
                          key={f.id}
                          className={`scene-fence-chip ${
                            isHidden ? "hidden-fence" : ""
                          }`}
                          title={
                            isHidden
                              ? "点击在桌面显示此分区"
                              : "点击在桌面隐藏此分区"
                          }
                          onClick={() => {
                            const nextFences = config.fences.map((item) =>
                              item.id === f.id
                                ? { ...item, hidden: !item.hidden }
                                : item
                            );
                            persistConfig({ ...config, fences: nextFences });
                          }}
                        >
                          {isHidden ? <EyeOff size={13} /> : <Eye size={13} />}
                          <span>{title}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            <div className="setting-group-label">
              已保存的场景 ({config.layout_snapshots?.length ?? 0})
            </div>
            {(config.layout_snapshots ?? []).length === 0 ? (
              <div className="empty-state" style={{ padding: "36px 24px" }}>
                <Camera size={32} opacity={0.38} />
                <h3>尚未保存场景快照</h3>
                <p>
                  可在上方保存当前桌面布局，或点击快捷预设生成「纯净演示模式」，随时一键切换。
                </p>
              </div>
            ) : (
              <div className="setting-card-list">
                {(config.layout_snapshots ?? []).map((snap: LayoutSnapshot) => {
                  const isActive = config.active_snapshot_id === snap.id;
                  const hiddenCount = snap.fence_states.filter(
                    (s) => s.hidden
                  ).length;
                  return (
                    <div
                      key={snap.id}
                      className={`setting-card ${
                        isActive ? "scene-card-active" : ""
                      }`}
                    >
                      <div className="setting-card-left">
                        <span className="setting-card-icon">
                          <Camera size={18} />
                        </span>
                        <div className="setting-info">
                          <div className="setting-title">
                            {snap.name}
                            {isActive && (
                              <span className="scene-active-badge">当前</span>
                            )}
                          </div>
                          <div className="setting-desc">
                            {snap.description ? `${snap.description} · ` : ""}
                            {snap.fences_hidden
                              ? "隐藏全部分区"
                              : `记录 ${snap.fence_states.length} 个分区${
                                  hiddenCount > 0
                                    ? `（隐藏 ${hiddenCount} 个）`
                                    : ""
                                }`}
                            {snap.hide_fence_controls ? " · 纯净模式" : ""}
                            {" · "}更新于 {formatIndexTime(snap.updated_ms)}
                          </div>
                        </div>
                      </div>
                      <div className="scene-card-actions">
                        <button
                          className="primary-btn"
                          onClick={async () => {
                            const latest = await invoke<AppConfig>(
                              "load_app_config"
                            ).catch(() => config);
                            const freshSnap =
                              (latest.layout_snapshots ?? []).find(
                                (s) => s.id === snap.id
                              ) ?? snap;
                            const next = applySnapshotToConfig(
                              latest,
                              freshSnap,
                              currentOverlayBounds ?? undefined
                            );
                            invoke("toggle_native_icons", {
                              visible: !next.hide_native_icons,
                            }).catch(console.error);
                            persistConfig(next);
                            showSettingsToast(`已切换至场景「${freshSnap.name}」`);
                          }}
                        >
                          <Play size={13} /> 切换
                        </button>
                        <button
                          className="secondary-btn"
                          title="用当前桌面布局覆盖此快照"
                          onClick={async () => {
                            const latest = await invoke<AppConfig>(
                              "load_app_config"
                            ).catch(() => config);
                            const refreshed = createSnapshotFromConfig(
                              latest,
                              snap.name,
                              snap.description
                            );
                            refreshed.id = snap.id;
                            refreshed.created_ms = snap.created_ms;
                            const nextList = (
                              latest.layout_snapshots ?? []
                            ).map((s) => (s.id === snap.id ? refreshed : s));
                            persistConfig({
                              ...latest,
                              layout_snapshots: nextList,
                              active_snapshot_id: snap.id,
                            });
                            showSettingsToast(`已更新场景「${snap.name}」`);
                          }}
                        >
                          <RefreshCw size={13} /> 覆写
                        </button>
                        <button
                          className="icon-btn danger"
                          title="删除场景"
                          onClick={() => {
                            const nextList = (
                              config.layout_snapshots ?? []
                            ).filter((s) => s.id !== snap.id);
                            persistConfig({
                              ...config,
                              layout_snapshots: nextList,
                              active_snapshot_id:
                                config.active_snapshot_id === snap.id
                                  ? null
                                  : config.active_snapshot_id,
                            });
                          }}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="setting-group-label" style={{ marginTop: 22 }}>
              多显示器布局自动记忆
            </div>
            <div className="setting-card-list">
              <div className="setting-card">
                <div className="setting-card-left">
                  <span className="setting-card-icon">
                    <Monitor size={18} />
                  </span>
                  <div className="setting-info">
                    <div className="setting-title">
                      按显示器配置自动切换桌面布局
                    </div>
                    <div className="setting-desc">
                      外接或拔掉副屏、变更分辨率时，自动按屏幕拓扑恢复对应的分区位置与大小
                      {currentOverlayBounds && (
                        <>
                          {" · 当前："}
                          <strong>
                            {computeDisplayTopology(currentOverlayBounds).label}
                          </strong>
                        </>
                      )}
                    </div>
                  </div>
                </div>
                <ToggleSwitch
                  checked={config.auto_switch_display_layout ?? true}
                  onChange={(checked) =>
                    persistConfig({
                      ...config,
                      auto_switch_display_layout: checked,
                    })
                  }
                />
              </div>

              {currentOverlayBounds && (
                <div className="setting-card">
                  <div className="setting-card-left">
                    <span className="setting-card-icon">
                      <Save size={18} />
                    </span>
                    <div className="setting-info">
                      <div className="setting-title">手动记录当前屏幕布局</div>
                      <div className="setting-desc">
                        将当前所有分区的坐标与尺寸保存到「
                        {computeDisplayTopology(currentOverlayBounds).label}」档案
                      </div>
                    </div>
                  </div>
                  <button
                    className="secondary-btn"
                    onClick={() => {
                      const topo = computeDisplayTopology(currentOverlayBounds);
                      const nextProfiles = upsertDisplayLayoutProfile(
                        config.display_layouts,
                        topo.fingerprint,
                        topo.label,
                        config.fences
                      );
                      persistConfig({
                        ...config,
                        display_layouts: nextProfiles,
                      });
                      showSettingsToast(`已记录「${topo.label}」布局`);
                    }}
                  >
                    <Save size={14} /> 立即记录
                  </button>
                </div>
              )}

              {(config.display_layouts ?? []).map(
                (profile: DisplayLayoutProfile) => {
                  const isCurrent =
                    currentOverlayBounds &&
                    computeDisplayTopology(currentOverlayBounds).fingerprint ===
                      profile.fingerprint;
                  return (
                    <div
                      key={profile.fingerprint}
                      className={`setting-card ${
                        isCurrent ? "scene-card-active" : ""
                      }`}
                    >
                      <div className="setting-card-left">
                        <span className="setting-card-icon">
                          <Monitor size={18} />
                        </span>
                        <div className="setting-info">
                          <div className="setting-title">
                            {profile.label}
                            {isCurrent && (
                              <span className="scene-active-badge">
                                当前屏幕
                              </span>
                            )}
                          </div>
                          <div className="setting-desc">
                            已记忆 {profile.layouts.length} 个分区位置 · 更新于{" "}
                            {formatIndexTime(profile.updated_ms)}
                          </div>
                        </div>
                      </div>
                      <div className="scene-card-actions">
                        {currentOverlayBounds && (
                          <button
                            className="secondary-btn"
                            onClick={() => {
                              const restored = applyDisplayLayoutProfile(
                                config.fences,
                                profile,
                                currentOverlayBounds
                              );
                              persistConfig({ ...config, fences: restored });
                              showSettingsToast(
                                `已恢复「${profile.label}」布局`
                              );
                            }}
                          >
                            恢复
                          </button>
                        )}
                        <button
                          className="icon-btn danger"
                          title="删除此屏幕布局记忆"
                          onClick={() => {
                            const nextProfiles = (
                              config.display_layouts ?? []
                            ).filter(
                              (p) => p.fingerprint !== profile.fingerprint
                            );
                            persistConfig({
                              ...config,
                              display_layouts: nextProfiles,
                            });
                          }}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  );
                }
              )}
            </div>
          </section>
        )}

        {activeNav === "search" && (
          <section className="settings-section">
            <div className="section-header">
              <h2>全局文件搜索</h2>
              <p>
                内置 Everything 风格极速文件搜索引擎，支持全局快捷键随时唤起，毫秒级检索已建立索引的文件与文件夹。
              </p>
            </div>

            <div className="setting-group-label">快捷启动与快捷键</div>
            <div className="setting-card-list">
              <div className="setting-card">
                <div className="setting-card-left">
                  <span className="setting-card-icon">
                    <Search size={18} />
                  </span>
                  <div className="setting-info">
                    <div className="setting-title">启用全局快捷键唤起搜索</div>
                    <div className="setting-desc">
                      开启后，在任意界面按下快捷键即可瞬间弹出或收起全局文件搜索框
                    </div>
                  </div>
                </div>
                <ToggleSwitch
                  checked={config.search_enabled ?? true}
                  onChange={(checked) =>
                    applyHotkeyChange(
                      checked,
                      config.search_hotkey || "Alt+Space"
                    )
                  }
                />
              </div>

              <div className="setting-card">
                <div className="setting-card-left">
                  <span className="setting-card-icon">
                    <Keyboard size={18} />
                  </span>
                  <div className="setting-info">
                    <div className="setting-title">全局启动快捷键</div>
                    <div className="setting-desc">
                      {recordingHotkey
                        ? "请直接按下新的组合键（如 Alt+Space、Ctrl+Shift+F），按 Esc 取消"
                        : hotkeyError
                        ? hotkeyError
                        : "支持 Ctrl / Alt / Shift + 字母/数字/Space，或直接使用 F1-F12"}
                    </div>
                  </div>
                </div>
                <div className="hotkey-control-group">
                  <span
                    className={`hotkey-pill ${
                      recordingHotkey ? "recording" : ""
                    }`}
                  >
                    {recordingHotkey
                      ? "请按下快捷键..."
                      : config.search_hotkey || "Alt+Space"}
                  </span>
                  <button
                    className="secondary-btn"
                    onClick={() => {
                      setHotkeyError(null);
                      setRecordingHotkey((prev) => !prev);
                    }}
                  >
                    {recordingHotkey ? "取消" : "修改快捷键"}
                  </button>
                  {(config.search_hotkey || "Alt+Space") !== "Alt+Space" && (
                    <button
                      className="small-btn"
                      title="恢复默认快捷键 Alt+Space"
                      onClick={() =>
                        applyHotkeyChange(
                          config.search_enabled ?? true,
                          "Alt+Space"
                        )
                      }
                    >
                      重置
                    </button>
                  )}
                </div>
              </div>

              <div className="setting-card">
                <div className="setting-card-left">
                  <span className="setting-card-icon">
                    <HardDrive size={18} />
                  </span>
                  <div className="setting-info">
                    <div className="setting-title">
                      当前已索引{" "}
                      {(searchIndexStatus?.total_files ?? 0).toLocaleString()}{" "}
                      个文件与文件夹
                    </div>
                    <div className="setting-desc">
                      {searchIndexStatus?.is_indexing
                        ? "正在后台扫描目录并更新索引..."
                        : "索引结果会自动缓存至本地，下次启动瞬间可用"}
                    </div>
                  </div>
                </div>
                <button
                  className="primary-btn"
                  onClick={() => invoke("open_search_window").catch(console.error)}
                >
                  <Search size={14} /> 立即打开搜索框
                </button>
              </div>
            </div>

            <div className="setting-group-label">索引目录管理</div>
            <div className="index-toolbar">
              <div className="index-toolbar-actions">
                <button
                  className="primary-btn"
                  onClick={handlePickNewIndexRoot}
                >
                  <FolderPlus size={14} /> 新建索引
                </button>
                <button
                  className="secondary-btn"
                  disabled={
                    indexRoots.length === 0 || searchIndexStatus?.is_indexing
                  }
                  onClick={() => handleRebuildIndex()}
                >
                  <RefreshCw
                    size={14}
                    className={searchIndexStatus?.is_indexing ? "spin" : ""}
                  />
                  全部重建索引
                </button>
              </div>
            </div>

            {quickIndexPresets.length > 0 && (
              <div className="index-presets-row">
                <span className="rule-presets-label">快捷新建索引：</span>
                {quickIndexPresets.map(([label, path]) => {
                  const exists = indexRoots.some(
                    (r) => r.path.toLowerCase() === path.toLowerCase()
                  );
                  return (
                    <button
                      key={path}
                      className="small-btn"
                      disabled={exists}
                      title={exists ? "已添加" : `添加 ${path}`}
                      onClick={() => handleAddIndexRootPath(path, label)}
                    >
                      {exists ? `✓ ${label}` : `+ ${label}`}
                    </button>
                  );
                })}
              </div>
            )}

            {indexRoots.length === 0 ? (
              <div className="empty-state">
                <HardDrive size={34} opacity={0.45} />
                <h3>还没有配置索引目录</h3>
                <p>
                  点击上方“新建索引”选择任意文件夹或磁盘（如 D:\），即可实现毫秒级全局文件检索。
                </p>
              </div>
            ) : (
              <div className="setting-card-list">
                {indexRoots.map((root) => {
                  const stat = searchIndexStatus?.roots.find(
                    (s) => s.root_id === root.id
                  );
                  return (
                    <div key={root.id} className="index-root-card">
                      <div className="setting-card-left">
                        <span className="setting-card-icon">
                          <FolderOpen size={18} />
                        </span>
                        <div className="setting-info">
                          <div className="setting-title">{root.label}</div>
                          <div className="index-root-path">{root.path}</div>
                          <div className="index-root-meta">
                            {stat?.indexing ? (
                              <span className="badge">正在扫描索引中...</span>
                            ) : stat?.error ? (
                              <span className="badge badge-warn">
                                {stat.error}
                              </span>
                            ) : (
                              <>
                                <span className="badge">
                                  {(stat?.file_count ?? 0).toLocaleString()} 项
                                </span>
                                <span className="setting-desc">
                                  更新于 {formatIndexTime(stat?.last_indexed_ms ?? 0)}
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                      <div className="index-root-actions">
                        <button
                          className="icon-btn"
                          title="刷新重建此目录索引"
                          disabled={stat?.indexing}
                          onClick={() => handleRebuildIndex(root.id)}
                        >
                          <RefreshCw
                            size={14}
                            className={stat?.indexing ? "spin" : ""}
                          />
                        </button>
                        <ToggleSwitch
                          checked={root.enabled}
                          showLabel={false}
                          onChange={(checked) =>
                            handleToggleIndexRoot(root.id, checked)
                          }
                        />
                        <button
                          className="icon-btn danger"
                          title="移除此索引"
                          onClick={() => handleDeleteIndexRoot(root.id)}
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
            <div className="setting-card-list">
              <div className="setting-card">
                <div className="setting-card-left">
                  <span className="setting-card-icon">
                    <Power size={18} />
                  </span>
                  <div className="setting-info">
                    <div className="setting-title">开机自动启动</div>
                    <div className="setting-desc">
                      登录 Windows 时自动在后台启动桌面分区整理（当前用户启动项）
                    </div>
                  </div>
                </div>
                <ToggleSwitch
                  checked={Boolean(config.auto_start)}
                  onChange={handleToggleAutoStart}
                />
              </div>

              <div className="setting-card">
                <div className="setting-card-left">
                  <span className="setting-card-icon">
                    <ExternalLink size={18} />
                  </span>
                  <div className="setting-info">
                    <div className="setting-title">显示快捷方式小箭头</div>
                    <div className="setting-desc">
                      关闭后，分区内的软件快捷方式图标将去除左下角小箭头
                    </div>
                  </div>
                </div>
                <ToggleSwitch
                  checked={config.show_shortcut_arrow ?? true}
                  onChange={(checked) =>
                    persistConfig({ ...config, show_shortcut_arrow: checked })
                  }
                />
              </div>

              <div className="setting-card">
                <div className="setting-card-left">
                  <span className="setting-card-icon">
                    <ImageIcon size={18} />
                  </span>
                  <div className="setting-info">
                    <div className="setting-title">
                      图片与视频显示真实缩略图
                    </div>
                    <div className="setting-desc">
                      开启后，分区内的图片（PNG/JPG/WEBP 等）与视频文件将直接渲染真实内容预览缩略图
                    </div>
                  </div>
                </div>
                <ToggleSwitch
                  checked={config.show_media_thumbnails ?? true}
                  onChange={(checked) =>
                    persistConfig({ ...config, show_media_thumbnails: checked })
                  }
                />
              </div>

              <div className="setting-card">
                <div className="setting-card-left">
                  <span className="setting-card-icon">
                    <MousePointerClick size={18} />
                  </span>
                  <div className="setting-info">
                    <div className="setting-title">双击隐藏桌面图标及桌面分区</div>
                    <div className="setting-desc">
                      双击桌面空白处一键隐藏或恢复所有桌面图标与分区卡片
                    </div>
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
            <div className="setting-card-list">
              <div className="setting-card">
                <div className="setting-card-left">
                  <span className="setting-card-icon">
                    <Palette size={18} />
                  </span>
                  <div className="setting-info">
                    <div className="setting-title">外观主题</div>
                    <div className="setting-desc">
                      控制设置中心及未单独配色的桌面分区，默认跟随系统浅色 / 深色模式自动切换
                    </div>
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

              <div className="setting-card">
                <div className="setting-card-left">
                  <span className="setting-card-icon">
                    <Grid2x2 size={18} />
                  </span>
                  <div className="setting-info">
                    <div className="setting-title">默认分区图标大小</div>
                    <div className="setting-desc">
                      调节未单独设置分区的默认图标尺寸（在任意分区内按住 Ctrl + 鼠标滚轮可单独缩放该分区图标）
                    </div>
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

              <div className="setting-card">
                <div className="setting-card-left">
                  <span className="setting-card-icon">
                    <Sliders size={18} />
                  </span>
                  <div className="setting-info">
                    <div className="setting-title">分区背景透明度</div>
                    <div className="setting-desc">
                      实时调节所有桌面分区的磨砂背景不透明度
                    </div>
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

              <div className="setting-card">
                <div className="setting-card-left">
                  <span className="setting-card-icon">
                    <LayoutGrid size={18} />
                  </span>
                  <div className="setting-info">
                    <div className="setting-title">隐藏分区控制按钮（纯净模式）</div>
                    <div className="setting-desc">
                      隐藏分区左上角折叠/锁定按钮、右上角工具栏及右下角排序与视图切换按钮，让桌面更简洁
                    </div>
                  </div>
                </div>
                <ToggleSwitch
                  checked={Boolean(config.hide_fence_controls)}
                  onChange={(checked) =>
                    persistConfig({ ...config, hide_fence_controls: checked })
                  }
                />
              </div>

              <div className="setting-card">
                <div className="setting-card-left">
                  <span className="setting-card-icon">
                    <EyeOff size={18} />
                  </span>
                  <div className="setting-info">
                    <div className="setting-title">隐藏所有桌面分区（隐私模式）</div>
                    <div className="setting-desc">
                      临时隐藏桌面上的所有分区卡片，随时可在此恢复
                    </div>
                  </div>
                </div>
                <ToggleSwitch
                  checked={config.fences_hidden}
                  onChange={(checked) =>
                    persistConfig({ ...config, fences_hidden: checked })
                  }
                />
              </div>

              <div className="setting-card">
                <div className="setting-card-left">
                  <span className="setting-card-icon">
                    <Monitor size={18} />
                  </span>
                  <div className="setting-info">
                    <div className="setting-title">隐藏 Windows 原生桌面图标</div>
                    <div className="setting-desc">
                      隐藏系统默认桌面图标，由分区卡片接管展示（退出时自动恢复）
                    </div>
                  </div>
                </div>
                <ToggleSwitch
                  checked={config.hide_native_icons}
                  onChange={handleToggleNativeIcons}
                />
              </div>

              <div className="setting-card">
                <div className="setting-card-left">
                  <span className="setting-card-icon">
                    <Layers size={18} />
                  </span>
                  <div className="setting-info">
                    <div className="setting-title">分区窗口始终贴合桌面底层</div>
                    <div className="setting-desc">
                      分区仅显示在桌面壁纸层，不会遮挡其他正在使用的软件窗口
                    </div>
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
                <div className="setting-card-left">
                  <span className="setting-card-icon">
                    <RefreshCw size={18} />
                  </span>
                  <div className="setting-info">
                    <div className="setting-title">
                      当前版本 v{updateInfo?.current_version ?? "1.9.0"}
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
                  <MarkdownView
                    className="update-notes-content"
                    content={updateInfo.release_notes || "暂无详细更新说明。"}
                    onOpenLink={(url) =>
                      invoke("open_item", { path: url }).catch(console.error)
                    }
                  />
                </div>
              )}
            </div>

            <div className="setting-group-label">数据管理</div>
            <div className="setting-card-list">
              <div className="setting-card">
                <div className="setting-card-left">
                  <span className="setting-card-icon">
                    <FolderOpen size={18} />
                  </span>
                  <div className="setting-info">
                    <div className="setting-title">桌面备份图标目录（本地收纳仓）</div>
                    <div className="setting-desc">
                      打开本地 vault 收纳目录，随时查看拖入分区后安全备份的全部桌面图标与文件
                    </div>
                  </div>
                </div>
                <button
                  className="secondary-btn"
                  onClick={() => invoke("open_vault_dir").catch(console.error)}
                >
                  <FolderOpen size={14} /> 打开备份目录
                </button>
              </div>

              <div className="setting-card danger-card">
                <div className="setting-card-left">
                  <span className="setting-card-icon danger-icon">
                    <ShieldAlert size={18} />
                  </span>
                  <div className="setting-info">
                    <div className="setting-title">清空所有分区</div>
                    <div className="setting-desc">
                      恢复为空白初始状态，并将已收纳的桌面文件全部安全还原回桌面
                    </div>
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
                <div className="setting-card-left">
                  <span className="setting-card-icon">
                    <Globe size={18} />
                  </span>
                  <div className="setting-info">
                    <div className="setting-title">启用网络代理</div>
                    <div className="setting-desc">
                      开启后，软件内检查更新和下载安装包将通过下方代理服务器连接 GitHub
                    </div>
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
