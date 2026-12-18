import type { AppConfig, FenceTab } from "../types";

type Row = Record<string, unknown>;
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
const key = (v: unknown) => typeof v === "string" ? v : (v as Row)?.id ?? (v as Row)?.fingerprint;

// Replay local changes against the latest snapshot. A remotely removed tab must
// never be resurrected by a delayed layout or appearance update.
function replay(base: unknown, local: unknown, latest: unknown): unknown {
  if (same(base, local)) return latest;
  if (same(base, latest) || same(local, latest)) return local;
  if (Array.isArray(base) && Array.isArray(local) && Array.isArray(latest)) {
    const before = new Map(base.map(v => [key(v), v]));
    const updated = new Map(local.map(v => [key(v), v]));
    const current = new Map(latest.map(v => [key(v), v]));
    const changedOrder = !same(base.map(key), local.map(key));
    const ids = new Set((changedOrder ? [...local, ...latest] : [...latest, ...local]).map(key));
    const result: unknown[] = [];
    for (const id of ids) {
      if (before.has(id) && (!updated.has(id) || !current.has(id))) continue;
      result.push(before.has(id)
        ? replay(before.get(id), updated.get(id), current.get(id))
        : current.get(id) ?? updated.get(id));
    }
    return result;
  }
  if (base && local && latest && typeof base === "object" &&
      typeof local === "object" && typeof latest === "object") {
    const result: Row = { ...latest };
    for (const [k, value] of Object.entries(local)) {
      if (k !== "revision") result[k] = replay((base as Row)[k], value, (latest as Row)[k]);
    }
    return result;
  }
  return local;
}

export function mergeConfig(base: AppConfig, local: AppConfig, latest: AppConfig): AppConfig {
  if (base === latest) return { ...local, revision: latest.revision };
  const result = replay(base, local, latest) as AppConfig;
  // Tab identity survives a change of parent. Merge the file list even
  // when one window moved the tab while another was adding files.
  const index = (config: AppConfig) => new Map(
    config.fences.flatMap(f => f.tabs.map(t => [t.id, t] as const))
  );
  const before = index(base);
  const edited = index(local);
  const current = index(latest);
  const used = new Set<string>();
  const fences = result.fences.flatMap(f => {
    const tabs: FenceTab[] = [];
    for (const tab of f.tabs) {
      const id = tab.id;
      if (used.has(id)) continue;
      if (before.has(id) && (!edited.has(id) || !current.has(id))) continue;
      used.add(id);
      tabs.push(before.has(id)
        ? replay(before.get(id), edited.get(id), current.get(id)) as FenceTab
        : tab);
    }
    if (!tabs.length) return [];
    return [{
      ...f, tabs,
      active_tab_id: tabs.some(t => t.id === f.active_tab_id) ? f.active_tab_id : tabs[0].id,
      vault_folder: tabs.find(t => !t.mapped_path)?.vault_folder ?? null,
    }];
  });
  return { ...result, fences, revision: latest.revision };
}

export function fileViewKey(config: AppConfig) {
  return JSON.stringify([config.show_shortcut_arrow, config.show_media_thumbnails,
    config.fences.flatMap(f => f.tabs.map(t => [t.id, t.mapped_path, t.item_paths]))]);
}
