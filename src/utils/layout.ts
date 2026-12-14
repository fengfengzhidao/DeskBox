import {
  AppConfig,
  DisplayLayoutProfile,
  Fence,
  FenceLayoutEntry,
  LayoutSnapshot,
  MonitorBounds,
  OverlayBounds,
  SceneFenceState,
} from "../types";
import { clampFenceToViewport } from "./snap";

/**
 * Compute a deterministic display topology fingerprint and human-readable label
 * from connected monitors (count + sorted geometry & DPI scale).
 */
export function computeDisplayTopology(bounds: OverlayBounds): {
  fingerprint: string;
  label: string;
} {
  const monitors: MonitorBounds[] =
    bounds.monitors && bounds.monitors.length > 0
      ? [...bounds.monitors]
      : [
          {
            x: 0,
            y: 0,
            width: Math.max(800, Math.round(bounds.width)),
            height: Math.max(600, Math.round(bounds.height)),
            scale: bounds.window_scale || 1,
            is_primary: true,
          },
        ];

  monitors.sort((a, b) => {
    if (a.is_primary !== b.is_primary) return a.is_primary ? -1 : 1;
    const dx = Math.round(a.x) - Math.round(b.x);
    if (dx !== 0) return dx;
    return Math.round(a.y) - Math.round(b.y);
  });

  // Bucket sizes to nearest 8px to avoid minor taskbar pixel jitter creating duplicate profiles
  const bucket = (n: number) => Math.round(n / 8) * 8;
  const parts = monitors.map((m) => {
    const w = bucket(m.width * (bounds.window_scale || 1));
    const h = bucket(m.height * (bounds.window_scale || 1));
    const scalePct = Math.round((m.scale || 1) * 100);
    const pos = `${bucket(m.x)},${bucket(m.y)}`;
    return `${m.is_primary ? "P" : "S"}:${pos}:${w}x${h}@${scalePct}`;
  });

  const fingerprint = `${monitors.length}|${parts.join("+")}`;

  const countLabel =
    monitors.length === 1
      ? "单屏"
      : monitors.length === 2
        ? "双屏"
        : `${monitors.length} 屏`;
  const detail = monitors
    .map((m) => {
      const w = Math.round(m.width * (bounds.window_scale || 1));
      const h = Math.round(m.height * (bounds.window_scale || 1));
      const pct = Math.round((m.scale || 1) * 100);
      return `${w}×${h} ${pct}%`;
    })
    .join(" + ");

  return {
    fingerprint,
    label: `${countLabel} (${detail})`,
  };
}

export function extractFenceLayouts(fences: Fence[]): FenceLayoutEntry[] {
  return fences.map((f) => ({
    id: f.id,
    x: Math.round(f.x),
    y: Math.round(f.y),
    width: Math.round(f.width),
    height: Math.round(f.height),
    collapsed: !!f.collapsed,
  }));
}

export function upsertDisplayLayoutProfile(
  profiles: DisplayLayoutProfile[] | undefined,
  fingerprint: string,
  label: string,
  fences: Fence[]
): DisplayLayoutProfile[] {
  const list = [...(profiles ?? [])];
  const entry: DisplayLayoutProfile = {
    fingerprint,
    label,
    updated_ms: Date.now(),
    layouts: extractFenceLayouts(fences),
  };
  const idx = list.findIndex((p) => p.fingerprint === fingerprint);
  if (idx >= 0) {
    list[idx] = entry;
  } else {
    list.unshift(entry);
  }
  return list.slice(0, 12);
}

export function applyDisplayLayoutProfile(
  fences: Fence[],
  profile: DisplayLayoutProfile,
  bounds: OverlayBounds
): Fence[] {
  const byId = new Map(profile.layouts.map((l) => [l.id, l]));
  return fences.map((f) => {
    const saved = byId.get(f.id);
    if (!saved) {
      return clampFenceToViewport(
        f,
        bounds.width,
        bounds.height,
        bounds.monitors,
        bounds.window_scale
      );
    }
    const restored: Fence = {
      ...f,
      x: saved.x,
      y: saved.y,
      width: saved.width,
      height: saved.height,
      collapsed: saved.collapsed,
    };
    return clampFenceToViewport(
      restored,
      bounds.width,
      bounds.height,
      bounds.monitors,
      bounds.window_scale
    );
  });
}

export function createSnapshotFromConfig(
  config: AppConfig,
  name: string,
  description: string,
  overrides?: Partial<
    Pick<
      LayoutSnapshot,
      | "fences_hidden"
      | "hide_native_icons"
      | "fence_opacity"
      | "theme_mode"
      | "hide_fence_controls"
      | "icon_size"
    >
  >
): LayoutSnapshot {
  const now = Date.now();
  const fence_states: SceneFenceState[] = config.fences.map((f) => ({
    id: f.id,
    x: Math.round(f.x),
    y: Math.round(f.y),
    width: Math.round(f.width),
    height: Math.round(f.height),
    collapsed: !!f.collapsed,
    hidden: !!f.hidden,
    locked: !!f.locked,
    view_mode: f.view_mode ?? "grid",
    icon_size: f.icon_size ?? null,
    theme: f.theme ?? null,
    active_tab_id: f.active_tab_id,
  }));
  return {
    id: `scene-${now}-${Math.random().toString(36).slice(2, 6)}`,
    name: name.trim() || "未命名场景",
    description: description.trim(),
    created_ms: now,
    updated_ms: now,
    fences_hidden: overrides?.fences_hidden ?? config.fences_hidden,
    hide_native_icons: overrides?.hide_native_icons ?? config.hide_native_icons,
    fence_opacity: overrides?.fence_opacity ?? config.fence_opacity,
    theme_mode: overrides?.theme_mode ?? (config.theme_mode ?? "system"),
    hide_fence_controls:
      overrides?.hide_fence_controls ?? Boolean(config.hide_fence_controls),
    icon_size: overrides?.icon_size ?? (config.icon_size ?? 36),
    fence_states,
  };
}

export function applySnapshotToConfig(
  config: AppConfig,
  snapshot: LayoutSnapshot,
  bounds?: OverlayBounds
): AppConfig {
  const stateMap = new Map(snapshot.fence_states.map((s) => [s.id, s]));
  const nextFences = config.fences.map((f) => {
    const st = stateMap.get(f.id);
    if (!st) {
      return { ...f, hidden: false };
    }
    const validTabId =
      st.active_tab_id && f.tabs.some((t) => t.id === st.active_tab_id)
        ? st.active_tab_id
        : f.active_tab_id;
    const updated: Fence = {
      ...f,
      x: st.x,
      y: st.y,
      width: st.width,
      height: st.height,
      collapsed: st.collapsed,
      hidden: st.hidden,
      locked:
        st.locked !== undefined && st.locked !== null ? st.locked : f.locked,
      view_mode: st.view_mode ?? f.view_mode,
      icon_size: st.icon_size !== undefined ? st.icon_size : f.icon_size,
      theme: st.theme !== undefined ? st.theme : f.theme,
      active_tab_id: validTabId,
    };
    if (bounds) {
      return clampFenceToViewport(
        updated,
        bounds.width,
        bounds.height,
        bounds.monitors,
        bounds.window_scale
      );
    }
    return updated;
  });

  return {
    ...config,
    fences: nextFences,
    fences_hidden: snapshot.fences_hidden,
    hide_native_icons: snapshot.hide_native_icons,
    fence_opacity: snapshot.fence_opacity,
    theme_mode: snapshot.theme_mode,
    hide_fence_controls:
      snapshot.hide_fence_controls !== undefined &&
      snapshot.hide_fence_controls !== null
        ? snapshot.hide_fence_controls
        : config.hide_fence_controls,
    icon_size:
      snapshot.icon_size !== undefined && snapshot.icon_size !== null
        ? snapshot.icon_size
        : config.icon_size,
    active_snapshot_id: snapshot.id,
  };
}
