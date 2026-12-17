use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FenceTab {
    pub id: String,
    pub title: String,
    pub mapped_path: Option<String>,
    pub item_paths: Vec<String>,
    #[serde(default)]
    pub vault_folder: Option<String>,
}

fn default_view_mode() -> String {
    "grid".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Fence {
    pub id: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub collapsed: bool,
    pub color: String,
    pub tabs: Vec<FenceTab>,
    pub active_tab_id: String,
    #[serde(default = "default_view_mode")]
    pub view_mode: String,
    #[serde(default)]
    pub locked: bool,
    #[serde(default)]
    pub icon_size: Option<u32>,
    #[serde(default)]
    pub theme: Option<String>,
    #[serde(default)]
    pub sort_by: Option<String>,
    #[serde(default)]
    pub sort_order: Option<String>,
    #[serde(default)]
    pub sort_dirs_first: Option<bool>,
    #[serde(default)]
    pub auto_sort: bool,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default)]
    pub vault_folder: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FenceLayoutEntry {
    pub id: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub collapsed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DisplayLayoutProfile {
    pub fingerprint: String,
    pub label: String,
    #[serde(default)]
    pub updated_ms: u64,
    #[serde(default)]
    pub layouts: Vec<FenceLayoutEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SceneFenceState {
    pub id: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub collapsed: bool,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default)]
    pub locked: Option<bool>,
    #[serde(default)]
    pub view_mode: Option<String>,
    #[serde(default)]
    pub icon_size: Option<u32>,
    #[serde(default)]
    pub theme: Option<String>,
    #[serde(default)]
    pub active_tab_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LayoutSnapshot {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub created_ms: u64,
    #[serde(default)]
    pub updated_ms: u64,
    #[serde(default)]
    pub fences_hidden: bool,
    #[serde(default)]
    pub hide_native_icons: bool,
    #[serde(default = "default_opacity")]
    pub fence_opacity: f64,
    #[serde(default = "default_theme_mode")]
    pub theme_mode: String,
    #[serde(default)]
    pub hide_fence_controls: Option<bool>,
    #[serde(default)]
    pub icon_size: Option<u32>,
    #[serde(default)]
    pub fence_states: Vec<SceneFenceState>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrganizeRule {
    pub id: String,
    pub name: String,
    pub target_tab_id: String,
    /// "ext" | "keyword" | "is_dir" | "is_shortcut"
    pub match_type: String,
    pub pattern: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchIndexRoot {
    pub id: String,
    pub path: String,
    pub label: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_opacity() -> f64 {
    0.72
}

fn default_true() -> bool {
    true
}

fn default_icon_size() -> u32 {
    36
}

fn default_theme_mode() -> String {
    "system".to_string()
}

fn default_search_hotkey() -> String {
    "Alt+Space".to_string()
}

pub fn default_search_index_roots() -> Vec<SearchIndexRoot> {
    let mut roots = Vec::new();
    if let Some(desktop) = dirs::desktop_dir() {
        roots.push(SearchIndexRoot {
            id: "root-desktop".to_string(),
            path: desktop.to_string_lossy().to_string(),
            label: "桌面".to_string(),
            enabled: true,
        });
    }
    if let Some(docs) = dirs::document_dir() {
        roots.push(SearchIndexRoot {
            id: "root-documents".to_string(),
            path: docs.to_string_lossy().to_string(),
            label: "文档".to_string(),
            enabled: true,
        });
    }
    if let Some(downloads) = dirs::download_dir() {
        roots.push(SearchIndexRoot {
            id: "root-downloads".to_string(),
            path: downloads.to_string_lossy().to_string(),
            label: "下载".to_string(),
            enabled: true,
        });
    }
    roots
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    pub schema_version: u32,
    pub fences: Vec<Fence>,
    pub rules: Vec<OrganizeRule>,
    pub auto_organize: bool,
    pub fences_hidden: bool,
    pub hide_native_icons: bool,
    pub always_on_bottom: bool,
    #[serde(default = "default_opacity")]
    pub fence_opacity: f64,
    #[serde(default)]
    pub auto_start: bool,
    #[serde(default = "default_true")]
    pub show_shortcut_arrow: bool,
    #[serde(default = "default_true")]
    pub double_click_hide_desktop: bool,
    #[serde(default = "default_icon_size")]
    pub icon_size: u32,
    #[serde(default)]
    pub hide_fence_controls: bool,
    #[serde(default = "default_theme_mode")]
    pub theme_mode: String,
    #[serde(default)]
    pub proxy_enabled: bool,
    #[serde(default)]
    pub proxy_url: String,
    #[serde(default = "default_true")]
    pub search_enabled: bool,
    #[serde(default = "default_search_hotkey")]
    pub search_hotkey: String,
    #[serde(default = "default_search_index_roots")]
    pub search_index_roots: Vec<SearchIndexRoot>,
    #[serde(default = "default_true")]
    pub show_media_thumbnails: bool,
    #[serde(default = "default_true")]
    pub auto_switch_display_layout: bool,
    #[serde(default)]
    pub display_layouts: Vec<DisplayLayoutProfile>,
    #[serde(default)]
    pub layout_snapshots: Vec<LayoutSnapshot>,
    #[serde(default)]
    pub active_snapshot_id: Option<String>,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            schema_version: 2,
            fences: vec![],
            rules: vec![],
            auto_organize: true,
            fences_hidden: false,
            hide_native_icons: false,
            always_on_bottom: true,
            fence_opacity: default_opacity(),
            auto_start: false,
            show_shortcut_arrow: true,
            double_click_hide_desktop: true,
            icon_size: default_icon_size(),
            hide_fence_controls: false,
            theme_mode: default_theme_mode(),
            proxy_enabled: false,
            proxy_url: String::new(),
            search_enabled: true,
            search_hotkey: default_search_hotkey(),
            search_index_roots: default_search_index_roots(),
            show_media_thumbnails: true,
            auto_switch_display_layout: true,
            display_layouts: vec![],
            layout_snapshots: vec![],
            active_snapshot_id: None,
        }
    }
}

fn config_path(app: &AppHandle) -> PathBuf {
    let dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."));
    let _ = fs::create_dir_all(&dir);
    dir.join("fences_config.json")
}

pub fn load_config(app: &AppHandle) -> AppConfig {
    let path = config_path(app);
    if let Ok(content) = fs::read_to_string(&path) {
        if let Ok(cfg) = serde_json::from_str::<AppConfig>(&content) {
            if cfg.schema_version == 2 {
                return cfg;
            }
        }
    }
    let default_cfg = AppConfig::default();
    let _ = save_config(app, &default_cfg);
    default_cfg
}

pub fn save_config(app: &AppHandle, config: &AppConfig) -> Result<(), String> {
    let path = config_path(app);
    let json = serde_json::to_string_pretty(config).map_err(|e| e.to_string())?;
    fs::write(path, json).map_err(|e| e.to_string())
}
