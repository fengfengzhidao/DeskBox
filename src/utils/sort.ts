import type { DesktopItem, SortBy, SortOrder } from "../types";

export const SORT_OPTIONS: { value: Exclude<SortBy, "manual">; label: string }[] = [
  { value: "name", label: "名称" },
  { value: "modified", label: "修改时间" },
  { value: "size", label: "文件大小" },
  { value: "type", label: "文件类型" },
];

export function sortDesktopItems(
  items: DesktopItem[],
  sortBy: SortBy,
  sortOrder: SortOrder,
  dirsFirst: boolean
): DesktopItem[] {
  if (sortBy === "manual" || items.length <= 1) {
    return items;
  }
  const dir = sortOrder === "desc" ? -1 : 1;

  return [...items].sort((a, b) => {
    if (dirsFirst && a.is_dir !== b.is_dir) {
      return a.is_dir ? -1 : 1;
    }

    let cmp = 0;
    switch (sortBy) {
      case "name":
        cmp = a.name.localeCompare(b.name, "zh-CN", {
          numeric: true,
          sensitivity: "base",
        });
        break;
      case "modified":
        cmp = (a.modified_ms || 0) - (b.modified_ms || 0);
        break;
      case "size":
        cmp = (a.size || 0) - (b.size || 0);
        break;
      case "type": {
        const ea = (a.ext || "").toLowerCase();
        const eb = (b.ext || "").toLowerCase();
        cmp = ea.localeCompare(eb, "en");
        break;
      }
    }

    if (cmp !== 0) {
      return cmp * dir;
    }
    return (
      a.name.localeCompare(b.name, "zh-CN", {
        numeric: true,
        sensitivity: "base",
      }) * dir
    );
  });
}

export function getSortLabel(sortBy: SortBy, sortOrder: SortOrder): string {
  const found = SORT_OPTIONS.find((o) => o.value === sortBy);
  if (!found) return "手动排序";
  return `按${found.label}${sortOrder === "asc" ? "升序" : "降序"}`;
}
