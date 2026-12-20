import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { emit } from "@tauri-apps/api/event";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { watchBrowseFolder } from "../src/utils/useBrowseFolder.ts";

function setup(t) {
  globalThis.window = Object.assign(new EventTarget(), { crypto: globalThis.crypto });
  const reads = [];
  const listings = [];
  mockIPC((command, { folderPath }) => {
    assert.equal(command, "get_mapped_folder_items");
    const read = Promise.withResolvers();
    reads.push({ folderPath, ...read });
    return read.promise;
  }, { shouldMockEvents: true });

  let stop;
  const watch = path => {
    stop?.();
    stop = watchBrowseFolder(path, items => listings.push(items));
  };
  t.after(async () => {
    stop?.();
    await settle();
    clearMocks();
    delete globalThis.window;
  });
  return { reads, listings, watch };
}

test("recording elsewhere skips the open folder and repeated writes keep its listing visible", async t => {
  const { reads, listings, watch } = setup(t);
  watch("D:\\Work\\");
  const first = [{ name: "notes.txt" }];
  reads[0].resolve(first);
  await settle();
  await emit("desktop-fs-changed", ["D:/work-backup/recording.mp4", "C:/Desktop/foo"]);
  assert.equal(reads.length, 1);

  for (let n = 0; n < 20; n++) {
    await emit("desktop-fs-changed", ["\\\\?\\D:\\work\\recording.mp4"]);
  }
  assert.equal(reads.length, 2);
  assert.deepEqual(listings, [first]);
  reads[1].resolve(first);
  await settle();
  assert.equal(reads.length, 3);
  const latest = [...first, { name: "recording.mp4" }];
  reads[2].resolve(latest);
  await settle();
  assert.deepEqual(listings, [first, first, latest]);
  assert.equal(reads.length, 3);
});

test("leaving a folder discards late results and cancels its queued read", async t => {
  const { reads, listings, watch } = setup(t);
  watch("/old");
  await emit("desktop-fs-changed", ["/old/video.mp4"]);
  watch("/new");
  reads[1].resolve([]);
  await settle();
  reads[0].resolve([{ name: "old.txt" }]);
  await settle();
  assert.deepEqual(listings, [[]]);
  assert.deepEqual(reads.map(r => r.folderPath), ["/old", "/new"]);
  window.dispatchEvent(new Event("deskbox-refresh-browse"));
  assert.equal(reads[2].folderPath, "/new");
  reads[2].resolve([{ name: "new.txt" }]);
  await settle();
  assert.deepEqual(listings, [[], [{ name: "new.txt" }]]);
});

test("rescan, ancestor rename and retry preserve the last good listing on IPC failure", async t => {
  const { reads, listings, watch } = setup(t);
  const log = t.mock.method(console, "error", () => {});
  watch("/Users/demo/Documents");
  const first = [{ name: "a.txt" }];
  reads[0].resolve(first);
  await settle();
  await emit("desktop-fs-changed", null);
  reads[1].reject(new Error("temporary failure"));
  await settle();
  assert.equal(log.mock.callCount(), 1);
  assert.deepEqual(listings, [first]);
  await emit("desktop-fs-changed", ["/Users/demo", "/Users/renamed"]);
  reads[2].resolve([]);
  await settle();
  assert.deepEqual(listings, [first, []]);
});
