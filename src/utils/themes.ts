import { ResolvedTheme } from "./systemTheme";

export interface FenceTheme {
  id: string;
  name: string;
  /** RGB triplet used with dynamic fence_opacity */
  rgb: [number, number, number];
  /** CSS background preview for swatch (solid color or gradient) */
  swatch: string;
  /** Accent color for active borders, focus, selection */
  accent: string;
  /** Subtle glass border color matching the theme hue */
  border: string;
  /** Minimum opacity floor so light/tinted glass remains legible & refined */
  minOpacity: number;
  /** Light theme switches text/icons/controls to dark high-contrast palette */
  isLight: boolean;
}

const DARK_AUTO_THEME: FenceTheme = {
  id: "obsidian",
  name: "曜石黑",
  rgb: [10, 14, 22],
  swatch: "#161d2b",
  accent: "#60a5fa",
  border: "rgba(255, 255, 255, 0.09)",
  minOpacity: 0.08,
  isLight: false,
};

const LIGHT_AUTO_THEME: FenceTheme = {
  id: "auto-light",
  name: "跟随系统（浅色透明）",
  rgb: [248, 250, 252],
  swatch: "#eef2f8",
  accent: "#2563eb",
  border: "rgba(15, 23, 42, 0.14)",
  minOpacity: 0.08,
  isLight: true,
};

const FROSTED_LIGHT_THEME: FenceTheme = {
  id: "frosted-light",
  name: "云雾浅白",
  rgb: [244, 247, 252],
  swatch: "#eef2f8",
  accent: "#2563eb",
  border: "rgba(255, 255, 255, 0.72)",
  minOpacity: 0.58,
  isLight: true,
};

export const FENCE_THEMES: FenceTheme[] = [
  {
    id: "auto",
    name: "跟随系统（默认）",
    rgb: [10, 14, 22],
    swatch: "linear-gradient(135deg, #161d2b 50%, #f1f5f9 50%)",
    accent: "#3b82f6",
    border: "rgba(255, 255, 255, 0.12)",
    minOpacity: 0.08,
    isLight: false,
  },
  DARK_AUTO_THEME,
  {
    id: "midnight",
    name: "极夜深蓝",
    rgb: [18, 34, 62],
    swatch: "#1e3a6d",
    accent: "#38bdf8",
    border: "rgba(96, 165, 250, 0.24)",
    minOpacity: 0.22,
    isLight: false,
  },
  {
    id: "morandi-blue",
    name: "莫兰迪雾蓝",
    rgb: [58, 79, 102],
    swatch: "#4b6684",
    accent: "#93c5fd",
    border: "rgba(186, 230, 253, 0.24)",
    minOpacity: 0.32,
    isLight: false,
  },
  {
    id: "morandi-sage",
    name: "莫兰迪鼠尾草",
    rgb: [52, 74, 64],
    swatch: "#466356",
    accent: "#6ee7b7",
    border: "rgba(167, 243, 208, 0.22)",
    minOpacity: 0.32,
    isLight: false,
  },
  {
    id: "morandi-rose",
    name: "莫兰迪烟粉",
    rgb: [94, 64, 76],
    swatch: "#7c5565",
    accent: "#f9a8d4",
    border: "rgba(251, 207, 232, 0.24)",
    minOpacity: 0.32,
    isLight: false,
  },
  {
    id: "morandi-oat",
    name: "莫兰迪燕麦",
    rgb: [238, 231, 220],
    swatch: "#e7decb",
    accent: "#8c6d53",
    border: "rgba(255, 250, 242, 0.65)",
    minOpacity: 0.58,
    isLight: true,
  },
  FROSTED_LIGHT_THEME,
];

export function getSelectedThemeId(themeId?: string | null): string {
  if (!themeId || themeId === "auto") return "auto";
  return FENCE_THEMES.some((t) => t.id === themeId) ? themeId : "auto";
}

export function resolveFenceTheme(
  themeId: string | null | undefined,
  systemTheme: ResolvedTheme
): FenceTheme {
  const selectedId = getSelectedThemeId(themeId);
  if (selectedId === "auto") {
    return systemTheme === "light" ? LIGHT_AUTO_THEME : DARK_AUTO_THEME;
  }
  return (
    FENCE_THEMES.find((t) => t.id === selectedId) ??
    (systemTheme === "light" ? LIGHT_AUTO_THEME : DARK_AUTO_THEME)
  );
}

/**
 * Compute effective background alpha so tinted/light glass themes remain
 * crisp and readable even when global opacity is set very low (e.g. 10%).
 */
export function computeThemeAlpha(theme: FenceTheme, globalOpacity: number): number {
  const clamped = Math.max(0.05, Math.min(1, globalOpacity));
  return theme.minOpacity + clamped * (1 - theme.minOpacity) * 0.92;
}
