import type { Fence, MonitorBounds } from "../types";

const SCREEN_SNAP_THRESHOLD = 20;
const FENCE_SNAP_THRESHOLD = 12;
const FENCE_GAP = 8;

export type ResizeDir = "t" | "b" | "l" | "r" | "tl" | "tr" | "bl" | "br";

function getEffectiveMonitors(
  viewportWidth: number,
  viewportHeight: number,
  monitors?: MonitorBounds[]
): MonitorBounds[] {
  if (monitors && monitors.length > 0) {
    return monitors;
  }
  const safeW = viewportWidth > 0 ? viewportWidth : 1280;
  const safeH = viewportHeight > 0 ? viewportHeight : 720;
  return [{ x: 0, y: 0, width: safeW, height: safeH, scale: 1, is_primary: true }];
}

/**
 * Compute visual CSS scale compensation for a point on a multi-monitor overlay:
 * WebView2 renders the entire single overlay window at `windowScale`, so on a
 * monitor with a different DPI (`monitor.scale`), we scale by `monitor.scale / windowScale`
 * to keep physical/DIP size consistent across mixed-DPI monitors.
 */
export function getMonitorScaleAtPoint(
  x: number,
  y: number,
  monitors?: MonitorBounds[],
  windowScale = 1
): number {
  if (!monitors || monitors.length === 0 || windowScale <= 0) {
    return 1;
  }
  const { monitor } = findContainingOrNearestMonitor(x, y, monitors);
  const monScale = monitor.scale > 0 ? monitor.scale : windowScale;
  const ratio = monScale / windowScale;
  return Math.abs(ratio - 1) < 0.01 ? 1 : ratio;
}

export function getFenceRenderScale(
  fence: Pick<Fence, "x" | "y" | "width" | "height" | "collapsed">,
  monitors?: MonitorBounds[],
  windowScale = 1
): number {
  const effectiveH = fence.collapsed ? 40 : fence.height;
  return getMonitorScaleAtPoint(
    fence.x + fence.width / 2,
    fence.y + effectiveH / 2,
    monitors,
    windowScale
  );
}

function findContainingOrNearestMonitor(
  cx: number,
  cy: number,
  monitors: MonitorBounds[]
): { monitor: MonitorBounds; inside: boolean } {
  for (const m of monitors) {
    if (cx >= m.x && cx <= m.x + m.width && cy >= m.y && cy <= m.y + m.height) {
      return { monitor: m, inside: true };
    }
  }
  let best = monitors[0];
  let bestDistSq = Infinity;
  for (const m of monitors) {
    const clampedX = Math.max(m.x, Math.min(m.x + m.width, cx));
    const clampedY = Math.max(m.y, Math.min(m.y + m.height, cy));
    const dx = cx - clampedX;
    const dy = cy - clampedY;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestDistSq) {
      bestDistSq = d2;
      best = m;
    }
  }
  return { monitor: best, inside: false };
}

/**
 * Compute allowed movement bounds for a fence centered on `active` monitor:
 * - If another monitor sits adjacent on a side (overlapping along the perpendicular axis),
 *   allow gliding across the seam up to the overall virtual edge.
 * - Otherwise constrain to `active` monitor's edge so fences never enter dead space or taskbars.
 */
function getMovementBoundsForMonitor(
  active: MonitorBounds,
  monitors: MonitorBounds[],
  width: number,
  height: number
): { minX: number; maxX: number; minY: number; maxY: number } {
  const virtualMinX = Math.min(...monitors.map((m) => m.x));
  const virtualMaxX = Math.max(...monitors.map((m) => m.x + m.width));
  const virtualMinY = Math.min(...monitors.map((m) => m.y));
  const virtualMaxY = Math.max(...monitors.map((m) => m.y + m.height));

  const hasLeftNeighbor = monitors.some(
    (m) =>
      m !== active &&
      m.x + m.width <= active.x + 2 &&
      m.y < active.y + active.height &&
      m.y + m.height > active.y
  );
  const hasRightNeighbor = monitors.some(
    (m) =>
      m !== active &&
      m.x >= active.x + active.width - 2 &&
      m.y < active.y + active.height &&
      m.y + m.height > active.y
  );
  const hasTopNeighbor = monitors.some(
    (m) =>
      m !== active &&
      m.y + m.height <= active.y + 2 &&
      m.x < active.x + active.width &&
      m.x + m.width > active.x
  );
  const hasBottomNeighbor = monitors.some(
    (m) =>
      m !== active &&
      m.y >= active.y + active.height - 2 &&
      m.x < active.x + active.width &&
      m.x + m.width > active.x
  );

  const leftLimit = hasLeftNeighbor ? virtualMinX : active.x;
  const rightLimit = hasRightNeighbor ? virtualMaxX : active.x + active.width;
  const topLimit = hasTopNeighbor ? virtualMinY : active.y;
  const bottomLimit = hasBottomNeighbor
    ? virtualMaxY
    : active.y + active.height;

  return {
    minX: leftLimit,
    maxX: Math.max(leftLimit, rightLimit - width),
    minY: topLimit,
    maxY: Math.max(topLimit, bottomLimit - height),
  };
}

export function computeNewFencePosition(
  width: number,
  height: number,
  existingCount: number,
  viewportWidth: number,
  viewportHeight: number,
  primaryMonitor?: MonitorBounds
): { x: number; y: number } {
  const baseX = primaryMonitor ? primaryMonitor.x : 0;
  const baseY = primaryMonitor ? primaryMonitor.y : 0;
  const safeW = primaryMonitor
    ? primaryMonitor.width
    : viewportWidth > 0
      ? viewportWidth
      : 1280;
  const safeH = primaryMonitor
    ? primaryMonitor.height
    : viewportHeight > 0
      ? viewportHeight
      : 720;
  const maxX = Math.max(baseX, baseX + safeW - width);
  const maxY = Math.max(baseY, baseY + safeH - height);
  const rawX = baseX + safeW - width - 16 - (existingCount % 3) * 24;
  const rawY = baseY + 16 + (existingCount % 4) * 32;
  return {
    x: Math.round(Math.max(baseX, Math.min(maxX, rawX))),
    y: Math.round(Math.max(baseY, Math.min(maxY, rawY))),
  };
}

export function clampFenceToViewport(
  fence: Fence,
  viewportWidth: number,
  viewportHeight: number,
  monitors?: MonitorBounds[],
  windowScale = 1
): Fence {
  if (
    (!monitors || monitors.length === 0) &&
    (viewportWidth <= 0 || viewportHeight <= 0)
  ) {
    return fence;
  }
  const effectiveH = fence.collapsed ? 40 : fence.height;
  const list = getEffectiveMonitors(viewportWidth, viewportHeight, monitors);
  const cx = fence.x + fence.width / 2;
  const cy = fence.y + effectiveH / 2;
  const { monitor, inside } = findContainingOrNearestMonitor(cx, cy, list);
  const scale = getMonitorScaleAtPoint(cx, cy, monitors, windowScale);
  const visualW = fence.width * scale;
  const visualH = effectiveH * scale;

  let clampedX: number;
  let clampedY: number;
  if (!inside) {
    // Fence center is outside all monitors (e.g. secondary monitor unplugged):
    // bring it cleanly inside the nearest monitor without overwriting saved config.
    const maxX = Math.max(monitor.x, monitor.x + monitor.width - visualW);
    const maxY = Math.max(monitor.y, monitor.y + monitor.height - visualH);
    clampedX = Math.round(Math.max(monitor.x, Math.min(maxX, fence.x)));
    clampedY = Math.round(Math.max(monitor.y, Math.min(maxY, fence.y)));
  } else {
    const bounds = getMovementBoundsForMonitor(monitor, list, visualW, visualH);
    clampedX = Math.round(Math.max(bounds.minX, Math.min(bounds.maxX, fence.x)));
    clampedY = Math.round(Math.max(bounds.minY, Math.min(bounds.maxY, fence.y)));
  }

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
  otherFences: Fence[],
  monitors?: MonitorBounds[],
  windowScale = 1
): { x: number; y: number } {
  const list = getEffectiveMonitors(viewportWidth, viewportHeight, monitors);
  const { monitor } = findContainingOrNearestMonitor(
    rawX + width / 2,
    rawY + height / 2,
    list
  );
  const scale = getMonitorScaleAtPoint(
    rawX + width / 2,
    rawY + height / 2,
    monitors,
    windowScale
  );
  const visualW = width * scale;
  const visualH = height * scale;
  const bounds = getMovementBoundsForMonitor(monitor, list, visualW, visualH);

  let x = Math.max(bounds.minX, Math.min(bounds.maxX, rawX));
  let y = Math.max(bounds.minY, Math.min(bounds.maxY, rawY));

  const monLeft = monitor.x;
  const monRightSnap = Math.max(monitor.x, monitor.x + monitor.width - visualW);
  const monTop = monitor.y;
  const monBottomSnap = Math.max(monitor.y, monitor.y + monitor.height - visualH);

  // Snap to active monitor's left / right edges
  if (Math.abs(x - monLeft) <= SCREEN_SNAP_THRESHOLD) {
    x = monLeft;
  } else if (Math.abs(x - monRightSnap) <= SCREEN_SNAP_THRESHOLD) {
    x = monRightSnap;
  }

  // Snap to active monitor's top / bottom edges
  if (Math.abs(y - monTop) <= SCREEN_SNAP_THRESHOLD) {
    y = monTop;
  } else if (Math.abs(y - monBottomSnap) <= SCREEN_SNAP_THRESHOLD) {
    y = monBottomSnap;
  }

  // Snap to neighboring fences (align edges or dock with clean gap)
  for (const other of otherFences) {
    const otherScale = getFenceRenderScale(other, monitors, windowScale);
    const ow = other.width * otherScale;
    const oh = (other.collapsed ? 40 : other.height) * otherScale;
    const gap = FENCE_GAP * scale;

    const xCandidates = [
      other.x,
      other.x + ow - visualW,
      other.x + ow + gap,
      other.x - visualW - gap,
    ];
    for (const cx of xCandidates) {
      if (Math.abs(x - cx) <= FENCE_SNAP_THRESHOLD) {
        x = Math.max(bounds.minX, Math.min(bounds.maxX, cx));
        break;
      }
    }

    const yCandidates = [
      other.y,
      other.y + oh - visualH,
      other.y + oh + gap,
      other.y - visualH - gap,
    ];
    for (const cy of yCandidates) {
      if (Math.abs(y - cy) <= FENCE_SNAP_THRESHOLD) {
        y = Math.max(bounds.minY, Math.min(bounds.maxY, cy));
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
  minH = 150,
  monitors?: MonitorBounds[],
  windowScale = 1
): { x: number; y: number; width: number; height: number } {
  const list = getEffectiveMonitors(viewportWidth, viewportHeight, monitors);
  const { monitor } = findContainingOrNearestMonitor(
    startX + startW / 2,
    startY + startH / 2,
    list
  );
  const scale = getMonitorScaleAtPoint(
    startX + startW / 2,
    startY + startH / 2,
    monitors,
    windowScale
  );
  const startVisualW = startW * scale;
  const startVisualH = startH * scale;
  const minVisualW = minW * scale;
  const minVisualH = minH * scale;
  const gap = FENCE_GAP * scale;

  const virtualMinX = Math.min(...list.map((m) => m.x));
  const virtualMaxX = Math.max(...list.map((m) => m.x + m.width));
  const virtualMinY = Math.min(...list.map((m) => m.y));
  const virtualMaxY = Math.max(...list.map((m) => m.y + m.height));

  let left = startX;
  let top = startY;
  let right = startX + startVisualW;
  let bottom = startY + startVisualH;

  const moveLeft = dir === "l" || dir === "tl" || dir === "bl";
  const moveRight = dir === "r" || dir === "tr" || dir === "br";
  const moveTop = dir === "t" || dir === "tl" || dir === "tr";
  const moveBottom = dir === "b" || dir === "bl" || dir === "br";

  if (moveLeft) {
    left = Math.max(virtualMinX, Math.min(right - minVisualW, startX + dx));
    if (
      Math.abs(left - monitor.x) <= SCREEN_SNAP_THRESHOLD &&
      right - monitor.x >= minVisualW
    ) {
      left = monitor.x;
    } else if (
      Math.abs(left - virtualMinX) <= SCREEN_SNAP_THRESHOLD &&
      right - virtualMinX >= minVisualW
    ) {
      left = virtualMinX;
    } else {
      for (const other of otherFences) {
        const otherScale = getFenceRenderScale(other, monitors, windowScale);
        const ow = other.width * otherScale;
        const candidates = [other.x, other.x + ow + gap];
        for (const c of candidates) {
          if (Math.abs(left - c) <= FENCE_SNAP_THRESHOLD && right - c >= minVisualW) {
            left = Math.max(virtualMinX, c);
            break;
          }
        }
      }
    }
  }

  if (moveRight) {
    right = Math.min(
      virtualMaxX,
      Math.max(left + minVisualW, startX + startVisualW + dx)
    );
    const monRight = monitor.x + monitor.width;
    if (
      Math.abs(right - monRight) <= SCREEN_SNAP_THRESHOLD &&
      monRight - left >= minVisualW
    ) {
      right = monRight;
    } else if (
      Math.abs(right - virtualMaxX) <= SCREEN_SNAP_THRESHOLD &&
      virtualMaxX - left >= minVisualW
    ) {
      right = virtualMaxX;
    } else {
      for (const other of otherFences) {
        const otherScale = getFenceRenderScale(other, monitors, windowScale);
        const ow = other.width * otherScale;
        const candidates = [other.x + ow, other.x - gap];
        for (const c of candidates) {
          if (Math.abs(right - c) <= FENCE_SNAP_THRESHOLD && c - left >= minVisualW) {
            right = Math.min(virtualMaxX, c);
            break;
          }
        }
      }
    }
  }

  if (moveTop) {
    top = Math.max(virtualMinY, Math.min(bottom - minVisualH, startY + dy));
    if (
      Math.abs(top - monitor.y) <= SCREEN_SNAP_THRESHOLD &&
      bottom - monitor.y >= minVisualH
    ) {
      top = monitor.y;
    } else if (
      Math.abs(top - virtualMinY) <= SCREEN_SNAP_THRESHOLD &&
      bottom - virtualMinY >= minVisualH
    ) {
      top = virtualMinY;
    } else {
      for (const other of otherFences) {
        const otherScale = getFenceRenderScale(other, monitors, windowScale);
        const oh = (other.collapsed ? 40 : other.height) * otherScale;
        const candidates = [other.y, other.y + oh + gap];
        for (const c of candidates) {
          if (Math.abs(top - c) <= FENCE_SNAP_THRESHOLD && bottom - c >= minVisualH) {
            top = Math.max(virtualMinY, c);
            break;
          }
        }
      }
    }
  }

  if (moveBottom) {
    bottom = Math.min(
      virtualMaxY,
      Math.max(top + minVisualH, startY + startVisualH + dy)
    );
    const monBottom = monitor.y + monitor.height;
    if (
      Math.abs(bottom - monBottom) <= SCREEN_SNAP_THRESHOLD &&
      monBottom - top >= minVisualH
    ) {
      bottom = monBottom;
    } else if (
      Math.abs(bottom - virtualMaxY) <= SCREEN_SNAP_THRESHOLD &&
      virtualMaxY - top >= minVisualH
    ) {
      bottom = virtualMaxY;
    } else {
      for (const other of otherFences) {
        const otherScale = getFenceRenderScale(other, monitors, windowScale);
        const oh = (other.collapsed ? 40 : other.height) * otherScale;
        const candidates = [other.y + oh, other.y - gap];
        for (const c of candidates) {
          if (Math.abs(bottom - c) <= FENCE_SNAP_THRESHOLD && c - top >= minVisualH) {
            bottom = Math.min(virtualMaxY, c);
            break;
          }
        }
      }
    }
  }

  return {
    x: Math.round(left),
    y: Math.round(top),
    width: Math.round(Math.max(minW, (right - left) / scale)),
    height: Math.round(Math.max(minH, (bottom - top) / scale)),
  };
}
