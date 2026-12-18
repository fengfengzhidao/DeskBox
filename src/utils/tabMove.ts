import type { Fence } from "../types";

// Detaching passes a new empty destination. Moving the last tab removes the
// original fence, but a stale drop target must not remove anything.
export function moveTab(
  fences: Fence[], sourceId: string, tabId: string, targetId: string,
  anchor?: string | null, after = false, detached?: Fence
): Fence[] {
  const source = fences.find(f => f.id === sourceId);
  const tab = source?.tabs.find(t => t.id === tabId);
  const target = fences.find(f => f.id === targetId);
  if (!source || !tab || (!target && !detached)) return fences;
  if (detached && (target || detached.id !== targetId || source.tabs.length <= 1)) return fences;
  if (anchor === tabId || (target && target !== source && target.tabs.some(t => t.id === tabId))) return fences;

  const result: Fence[] = [];
  for (const fence of detached ? [...fences, detached] : fences) {
    if (fence.id !== sourceId && fence.id !== targetId) {
      result.push(fence);
      continue;
    }
    const tabs = fence.tabs.filter(t => t.id !== tabId);
    const receiving = fence.id === targetId;
    if (receiving) {
      const index = tabs.findIndex(t => t.id === anchor);
      tabs.splice(index < 0 ? tabs.length : index + Number(after), 0, tab);
    }
    if (!tabs.length) continue;
    result.push({
      ...fence, tabs,
      active_tab_id: receiving ? tab.id : fence.active_tab_id === tab.id ? tabs[0].id : fence.active_tab_id,
      collapsed: receiving ? false : fence.collapsed,
      vault_folder: tabs.find(t => !t.mapped_path)?.vault_folder ?? null,
    });
  }
  return result;
}
