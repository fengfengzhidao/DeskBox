export interface DesktopItem {
  name: string;
  path: string;
  ext: string;
  is_dir: boolean;
  is_shortcut: boolean;
  source: string;
  icon_base64: string | null;
  size: number;
  modified_ms: number;
}

export type SortBy = "manual" | "name" | "modified" | "size" | "type";
export type SortOrder = "asc" | "desc";

export interface FenceTab {
  id: string;
  title: string;
  mapped_path: string | null;
  item_paths: string[];
}

export interface Fence {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  collapsed: boolean;
  color: string;
  tabs: FenceTab[];
  active_tab_id: string;
  view_mode?: "grid" | "list";
  locked?: boolean;
  icon_size?: number | null;
  theme?: string | null;
  sort_by?: SortBy | null;
  sort_order?: SortOrder | null;
  sort_dirs_first?: boolean | null;
  auto_sort?: boolean;
}

export interface OrganizeRule {
  id: string;
  name: string;
  target_tab_id: string;
  match_type: "ext" | "keyword" | "is_dir" | "is_shortcut";
  pattern: string;
  enabled: boolean;
}

export type ThemeMode = "system" | "light" | "dark";

export interface SearchIndexRoot {
  id: string;
  path: string;
  label: string;
  enabled: boolean;
}

export interface RootIndexStats {
  root_id: string;
  path: string;
  file_count: number;
  indexing: boolean;
  last_indexed_ms: number;
  error: string | null;
}

export interface SearchIndexStatus {
  total_files: number;
  is_indexing: boolean;
  roots: RootIndexStats[];
}

export interface SearchResultItem {
  name: string;
  path: string;
  parent_dir: string;
  ext: string;
  is_dir: boolean;
  size: number;
  modified_ms: number;
}

export interface SearchResponse {
  items: SearchResultItem[];
  total_matches: number;
  total_indexed: number;
  elapsed_ms: number;
}

export interface AppConfig {
  schema_version: number;
  fences: Fence[];
  rules: OrganizeRule[];
  auto_organize: boolean;
  fences_hidden: boolean;
  hide_native_icons: boolean;
  always_on_bottom: boolean;
  fence_opacity: number;
  auto_start?: boolean;
  show_shortcut_arrow?: boolean;
  double_click_hide_desktop?: boolean;
  icon_size?: number;
  hide_fence_controls?: boolean;
  theme_mode?: ThemeMode;
  proxy_enabled?: boolean;
  proxy_url?: string;
  search_enabled?: boolean;
  search_hotkey?: string;
  search_index_roots?: SearchIndexRoot[];
}

export interface HitRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MonitorBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
  is_primary: boolean;
}

export interface OverlayBounds {
  origin_x: number;
  origin_y: number;
  width: number;
  height: number;
  window_scale: number;
  monitors: MonitorBounds[];
}

export interface UpdateInfo {
  current_version: string;
  latest_version: string;
  has_update: boolean;
  release_name: string;
  release_notes: string;
  release_url: string;
  download_url: string | null;
  asset_name: string | null;
  asset_size: number | null;
}

export interface UpdateProgress {
  downloaded: number;
  total: number;
  percent: number;
}

export interface FileMoveProgress {
  name: string;
  copied_bytes: number;
  total_bytes: number;
  percent: number;
  done: boolean;
}
