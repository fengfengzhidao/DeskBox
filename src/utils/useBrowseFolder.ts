import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { DesktopItem } from "../types";

// Include the trailing separator so "work" does not match "work-backup".
function pathKey(path: string) {
  return path
    .toLowerCase()
    .replace(/\\/g, "/")
    .replace(/^\/\/\?\/unc\//, "//")
    .replace(/^\/\/\?\//, "")
    .replace(/\/+$/, "") + "/";
}

export function watchBrowseFolder(folderPath: string, publish: (items: DesktopItem[]) => void) {
  const folder = pathKey(folderPath);
  let disposed = false;
  let loaded = false;
  let reading = false;
  let pending = false;

  // Keep at most one read in flight and one follow-up for changes during it.
  async function refresh() {
    if (disposed) return;
    if (reading) {
      pending = true;
      return;
    }
    reading = true;
    do {
      pending = false;
      try {
        const items = await invoke<DesktopItem[]>("get_mapped_folder_items", { folderPath });
        if (disposed) return;
        loaded = true;
        publish(items);
      } catch (err) {
        if (disposed) return;
        console.error("Failed to list folder:", err);
        if (!loaded) publish([]);
      }
    } while (pending);
    reading = false;
  }

  const unlisten = listen<string[] | null>("desktop-fs-changed", ({ payload }) => {
    // An ancestor may have been moved or renamed. Unknown changes require a full refresh.
    const affected = !payload?.length || payload.some(path => {
      const changed = pathKey(path);
      return changed.startsWith(folder) || folder.startsWith(changed);
    });
    if (affected) void refresh();
  });
  window.addEventListener("deskbox-refresh-browse", refresh);
  void refresh();
  return () => {
    disposed = true;
    window.removeEventListener("deskbox-refresh-browse", refresh);
    void unlisten.then(stop => stop());
  };
}

export function useBrowseFolder(folderPath?: string) {
  const [listing, setListing] = useState<{ path: string; items: DesktopItem[] } | null>(null);

  useEffect(() => {
    if (!folderPath) {
      setListing(null);
      return;
    }
    return watchBrowseFolder(folderPath, items => setListing({ path: folderPath, items }));
  }, [folderPath]);

  // A completed empty listing is ready too. Background reads never hide it.
  const items = listing && listing.path === folderPath ? listing.items : undefined;
  return {
    browseItems: items ?? [],
    browseLoading: Boolean(folderPath) && items === undefined,
  };
}
