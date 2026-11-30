export interface DesktopItem {
  name: string;
  path: string;
  ext: string;
  is_dir: boolean;
  is_shortcut: boolean;
  source: string;
  icon_base64: string | null;
}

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
}

export interface OrganizeRule {
  id: string;
  name: string;
  target_tab_id: string;
  match_type: "ext" | "keyword" | "is_dir" | "is_shortcut";
  pattern: string;
  enabled: boolean;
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
}

export interface HitRect {
  x: number;
  y: number;
  width: number;
  height: number;
}
