import type { DesktopItem, Fence, OrganizeRule } from "../types";

export interface RulePreset {
  name: string;
  match_type: OrganizeRule["match_type"];
  pattern: string;
  description: string;
}

export const RULE_PRESETS: RulePreset[] = [
  {
    name: "文档资料",
    match_type: "ext",
    pattern: "doc,docx,pdf,xls,xlsx,ppt,pptx,txt,md,csv",
    description: "Office / PDF / 文本",
  },
  {
    name: "图片素材",
    match_type: "ext",
    pattern: "png,jpg,jpeg,gif,webp,svg,bmp,ico,psd",
    description: "常见图片与设计稿",
  },
  {
    name: "压缩包",
    match_type: "ext",
    pattern: "zip,rar,7z,tar,gz,bz2",
    description: "压缩归档文件",
  },
  {
    name: "影音媒体",
    match_type: "ext",
    pattern: "mp4,mkv,avi,mov,wmv,mp3,wav,flac,aac",
    description: "视频与音频文件",
  },
  {
    name: "软件快捷方式",
    match_type: "is_shortcut",
    pattern: "",
    description: ".lnk / .url 快捷方式",
  },
  {
    name: "文件夹",
    match_type: "is_dir",
    pattern: "",
    description: "桌面上的文件夹",
  },
];

function splitTokens(pattern: string): string[] {
  return pattern
    .split(/[,;，；\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function matchesOrganizeRule(
  item: DesktopItem,
  rule: OrganizeRule
): boolean {
  if (!rule.enabled) return false;

  switch (rule.match_type) {
    case "ext": {
      if (item.is_dir) return false;
      const itemExt = item.ext.toLowerCase().replace(/^\./, "");
      if (!itemExt) return false;
      const tokens = splitTokens(rule.pattern).map((t) => t.replace(/^\./, ""));
      if (tokens.length === 0) return false;
      return tokens.includes(itemExt);
    }
    case "keyword": {
      const tokens = splitTokens(rule.pattern);
      if (tokens.length === 0) return false;
      const nameLower = item.name.toLowerCase();
      return tokens.some((kw) => nameLower.includes(kw));
    }
    case "is_dir": {
      if (!item.is_dir) return false;
      const tokens = splitTokens(rule.pattern);
      if (tokens.length === 0) return true;
      const nameLower = item.name.toLowerCase();
      return tokens.some((kw) => nameLower.includes(kw));
    }
    case "is_shortcut": {
      if (!item.is_shortcut) return false;
      const tokens = splitTokens(rule.pattern);
      if (tokens.length === 0) return true;
      const nameLower = item.name.toLowerCase();
      return tokens.some((kw) => nameLower.includes(kw));
    }
    default:
      return false;
  }
}

export function buildTabLookup(
  fences: Fence[]
): Map<string, { fenceId: string; tabId: string; mappedPath: string | null }> {
  const map = new Map<
    string,
    { fenceId: string; tabId: string; mappedPath: string | null }
  >();
  for (const fence of fences) {
    for (const tab of fence.tabs) {
      map.set(tab.id, {
        fenceId: fence.id,
        tabId: tab.id,
        mappedPath: tab.mapped_path,
      });
    }
  }
  return map;
}

export function findMatchingRule(
  item: DesktopItem,
  rules: OrganizeRule[],
  validTabIds: Set<string>
): OrganizeRule | null {
  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (!validTabIds.has(rule.target_tab_id)) continue;
    if (matchesOrganizeRule(item, rule)) {
      return rule;
    }
  }
  return null;
}

export function getMatchTypeLabel(matchType: OrganizeRule["match_type"]): string {
  switch (matchType) {
    case "ext":
      return "扩展名";
    case "keyword":
      return "名称关键词";
    case "is_dir":
      return "文件夹";
    case "is_shortcut":
      return "快捷方式";
    default:
      return matchType;
  }
}
