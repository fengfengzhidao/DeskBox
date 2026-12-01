import type { Fence } from "../types";

const SCREEN_SNAP_THRESHOLD = 20;
const FENCE_SNAP_THRESHOLD = 12;
const FENCE_GAP = 8;

export type ResizeDir = "t" | "b" | "l" | "r" | "tl" | "tr" | "bl" | "br";

export function computeNewFencePosition(
  width: number,
  height: number,
  existingCount: number,
  viewportWidth: number,
  viewportHeight: number
): { x: number; y: number } {
  const safeW = viewportWidth > 0 ? viewportWidth : 1280;
  const safeH = viewportHeight > 0 ? viewportHeight : 720;
  const maxX = Math.max(0, safeW - width);
  const maxY = Math.max(0, safeH - height);
  const rawX = safeW - width - 16 - (existingCount % 3) * 24;
  const rawY = 16 + (existingCount % 4) * 32;
  return {
    x: Math.round(Math.max(0, Math.min(maxX, rawX))),
    y: Math.round(Math.max(0, Math.min(maxY, rawY))),
  };
}

export function clampFenceToViewport(
  fence: Fence,
  viewportWidth: number,
  viewportHeight: number
): Fence {
  if (viewportWidth <= 0 || viewportHeight <= 0) {
    return fence;
  }
  const effectiveH = fence.collapsed ? 40 : fence.height;
  const maxX = Math.max(0, viewportWidth - fence.width);
  const maxY = Math.max(0, viewportHeight - effectiveH);
  const clampedX = Math.round(Math.max(0, Math.min(maxX, fence.x)));
  const clampedY = Math.round(Math.max(0, Math.min(maxY, fence.y)));

  if (clampedX === fence.x && clampedY === fence.y) {
    return fence;
  }
  return {
    ...fence,
    x: clampedX,
    y: clampedY,
  };
}

export function snapFencePosition(
  rawX: number,
  rawY: number,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number,
  otherFences: Fence[]
): { x: number; y: number } {
  const maxX = Math.max(0, viewportWidth - width);
  const maxY = Math.max(0, viewportHeight - height);

  let x = Math.max(0, Math.min(maxX, rawX));
  let y = Math.max(0, Math.min(maxY, rawY));

  // Snap to left / right screen edges
  if (Math.abs(x - 0) <= SCREEN_SNAP_THRESHOLD) {
    x = 0;
  } else if (Math.abs(x - maxX) <= SCREEN_SNAP_THRESHOLD) {
    x = maxX;
  }

  // Snap to top / bottom screen edges
  if (Math.abs(y - 0) <= SCREEN_SNAP_THRESHOLD) {
    y = 0;
  } else if (Math.abs(y - maxY) <= SCREEN_SNAP_THRESHOLD) {
    y = maxY;
  }

  // Snap to neighboring fences (align edges or dock with clean gap)
  for (const other of otherFences) {
    const ow = other.width;
    const oh = other.collapsed ? 40 : other.height;

    const xCandidates = [
      other.x,
      other.x + ow - width,
      other.x + ow + FENCE_GAP,
      other.x - width - FENCE_GAP,
    ];
    for (const cx of xCandidates) {
      if (Math.abs(x - cx) <= FENCE_SNAP_THRESHOLD) {
        x = Math.max(0, Math.min(maxX, cx));
        break;
      }
    }

    const yCandidates = [
      other.y,
      other.y + oh - height,
      other.y + oh + FENCE_GAP,
      other.y - height - FENCE_GAP,
    ];
    for (const cy of yCandidates) {
      if (Math.abs(y - cy) <= FENCE_SNAP_THRESHOLD) {
        y = Math.max(0, Math.min(maxY, cy));
        break;
      }
    }
  }

  return { x: Math.round(x), y: Math.round(y) };
}

export function snapFenceResize(
  dir: ResizeDir,
  startX: number,
  startY: number,
  startW: number,
  startH: number,
  dx: number,
  dy: number,
  viewportWidth: number,
  viewportHeight: number,
  otherFences: Fence[],
  minW = 220,
  minH = 150
): { x: number; y: number; width: number; height: number } {
  let left = startX;
  let top = startY;
  let right = startX + startW;
  let bottom = startY + startH;

  const moveLeft = dir === "l" || dir === "tl" || dir === "bl";
  const moveRight = dir === "r" || dir === "tr" || dir === "br";
  const moveTop = dir === "t" || dir === "tl" || dir === "tr";
  const moveBottom = dir === "b" || dir === "bl" || dir === "br";

  if (moveLeft) {
    left = Math.max(0, Math.min(right - minW, startX + dx));
    if (Math.abs(left - 0) <= SCREEN_SNAP_THRESHOLD) {
      left = 0;
    } else {
      for (const other of otherFences) {
        const ow = other.width;
        const candidates = [other.x, other.x + ow + FENCE_GAP];
        for (const c of candidates) {
          if (Math.abs(left - c) <= FENCE_SNAP_THRESHOLD && right - c >= minW) {
            left = Math.max(0, c);
            break;
          }
        }
      }
    }
  }

  if (moveRight) {
    right = Math.min(viewportWidth, Math.max(left + minW, startX + startW + dx));
    if (Math.abs(right - viewportWidth) <= SCREEN_SNAP_THRESHOLD) {
      right = viewportWidth;
    } else {
      for (const other of otherFences) {
        const ow = other.width;
        const candidates = [other.x + ow, other.x - FENCE_GAP];
        for (const c of candidates) {
          if (Math.abs(right - c) <= FENCE_SNAP_THRESHOLD && c - left >= minW) {
            right = Math.min(viewportWidth, c);
            break;
          }
        }
      }
    }
  }

  if (moveTop) {
    top = Math.max(0, Math.min(bottom - minH, startY + dy));
    if (Math.abs(top - 0) <= SCREEN_SNAP_THRESHOLD) {
      top = 0;
    } else {
      for (const other of otherFences) {
        const oh = other.collapsed ? 40 : other.height;
        const candidates = [other.y, other.y + oh + FENCE_GAP];
        for (const c of candidates) {
          if (Math.abs(top - c) <= FENCE_SNAP_THRESHOLD && bottom - c >= minH) {
            top = Math.max(0, c);
            break;
          }
        }
      }
    }
  }

  if (moveBottom) {
    bottom = Math.min(viewportHeight, Math.max(top + minH, startY + startH + dy));
    if (Math.abs(bottom - viewportHeight) <= SCREEN_SNAP_THRESHOLD) {
      bottom = viewportHeight;
    } else {
      for (const other of otherFences) {
        const oh = other.collapsed ? 40 : other.height;
        const candidates = [other.y + oh, other.y - FENCE_GAP];
        for (const c of candidates) {
          if (Math.abs(bottom - c) <= FENCE_SNAP_THRESHOLD && c - top >= minH) {
            bottom = Math.min(viewportHeight, c);
            break;
          }
        }
      }
    }
  }

  return {
    x: Math.round(left),
    y: Math.round(top),
    width: Math.round(Math.max(minW, right - left)),
    height: Math.round(Math.max(minH, bottom - top)),
  };
}
