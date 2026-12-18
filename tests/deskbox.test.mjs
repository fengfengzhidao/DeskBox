import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeConfig, fileViewKey } from "../src/utils/configMerge.ts";
import { moveTab } from "../src/utils/tabMove.ts";
import { snapFencePosition, snapFenceResize } from "../src/utils/snap.ts";
import { findMatchingRule } from "../src/utils/organize.ts";

const tab = id => ({ id, title: id, item_paths: [id + ".txt"], vault_folder: id, mapped_path: null });
const fence = (id, ...tabs) => ({
  id, x: 100, y: 100, width: 300, height: 200, tabs: tabs.map(tab),
  active_tab_id: tabs[0], vault_folder: tabs[0], collapsed: false,
});
const setup = () => ({ revision: 1, icon_size: 32, fences: [fence("one", "A", "B"), fence("two", "C")] });

test("moving a tab within a fence preserves its file list and source snapshot", () => {
  const {fences} = setup();
  const result = moveTab(fences,"one","A","one","B",true);
  assert.deepEqual(result[0].tabs.map(t => t.id),["B","A"]);
  assert.equal(result[0].tabs[1],fences[0].tabs[0]);
  assert.equal(fences[0].tabs[0].id,"A");
  assert.equal(result[0].vault_folder,"B");
});

test("detach and merge back into a different fence keep each tab exactly once", () => {
  const {fences} = setup();
  const detached = moveTab(fences,"one","A","three",null,false,fence("three"));
  assert.equal(detached[0].active_tab_id,"B");
  assert.equal(detached[0].vault_folder,"B");
  const result = moveTab(detached,"three","A","two","C");
  assert.deepEqual(result.map(f => f.id),["one","two"]);
  assert.deepEqual(result[1].tabs.map(t => t.id),["A","C"]);
  assert.equal(result[1].active_tab_id,"A");
  assert.deepEqual(result[1].tabs[0].item_paths,["A.txt"]);
});

test("dropping on a removed target never loses a tab", () => {
  const {fences} = setup();
  assert.equal(moveTab(fences,"one","A","missing"),fences);
  assert.equal(moveTab(fences,"two","C","three",null,false,fence("three")),fences);
});

test("simultaneous appearance and file edits survive in either order", () => {
  const base = setup(), local = setup(), remote = setup();
  local.fences[0].x = 250;
  local.icon_size = 48;
  remote.fences[0].tabs[0].item_paths.push("photo.jpg");
  remote.revision++;
  for (const result of [mergeConfig(base,local,remote),mergeConfig(base,remote,local)]) {
    assert.equal(result.fences[0].x,250);
    assert.equal(result.icon_size,48);
    assert.deepEqual(result.fences[0].tabs[0].item_paths,["A.txt","photo.jpg"]);
  }
  assert.equal(mergeConfig(base,local,remote).revision,2);
});

test("stale save cannot recreate a removed tab or lose another window's new tab", () => {
  const base = setup(), local = setup(), remote = setup();
  local.fences[0].tabs[0].title = "old";
  local.fences[0].tabs.push(tab("local"));
  remote.fences[0].tabs.shift();
  remote.fences[0].tabs.push(tab("remote"));
  remote.fences[0].active_tab_id = "B";
  const result = mergeConfig(base,local,remote);
  assert.deepEqual(result.fences[0].tabs.map(t=>t.id),["B","local","remote"]);
  assert.equal(result.fences[0].active_tab_id,"B");
});

test("concurrent additions and removals of file paths merge", () => {
  const base = setup(), local = setup(), remote = setup();
  local.fences[0].tabs[0].item_paths = ["local"];
  remote.fences[0].tabs[0].item_paths.push("remote");
  assert.deepEqual(mergeConfig(base,local,remote).fences[0].tabs[0].item_paths,["local","remote"]);
});

test("dragging, resizing and changing opacity do not invalidate directory listings", () => {
  const base = setup(), changed = setup();
  Object.assign(changed.fences[0],{x:260,width:400,theme:"light"});
  changed.fence_opacity=0.61;
  assert.equal(fileViewKey(changed),fileViewKey(base));
  changed.fences[0].tabs[0].mapped_path="D:/test";
  assert.notEqual(fileViewKey(changed),fileViewKey(base));
});

test("snap to screen and enforce minimum dimensions", () => {
  assert.deepEqual(snapFencePosition(10,7,300,200,1200,800,[]),{x:0,y:0});
  assert.deepEqual(snapFencePosition(895,590,300,200,1200,800,[]),{x:900,y:600});
  const rect=snapFenceResize("br",100,100,300,200,-250,-180,1200,800,[]);
  assert.equal(rect.width,220);
  assert.equal(rect.height,150);
});

test("auto-organize skips rules for unavailable tabs", () => {
  const rules = ["removed","A"].map(target_tab_id => ({enabled:true, target_tab_id,match_type:"ext",pattern:".txt,md"}));
  assert.equal(findMatchingRule({is_dir:false,ext:"TXT"},rules,new Set(["A"])),rules[1]);
});

test("moving a tab and adding a file concurrently retains the new path", () => {
  const base = setup(), local = setup(), remote = setup();
  local.fences = moveTab(local.fences, "one", "A", "two");
  remote.fences[0].tabs[0].item_paths.push("new.txt");
  remote.revision++;
  for (const result of [mergeConfig(base,local,remote),mergeConfig(base,remote,local)]) {
    const tab = result.fences[1].tabs.find(t => t.id === "A");
    assert.deepEqual(tab.item_paths,["A.txt","new.txt"]);
    assert.equal(result.fences[0].tabs.length,1);
  }
});

test("closing a tab while it is being detached cannot resurrect an empty fence", () => {
  const base = setup(), local = setup(), remote = setup();
  local.fences = moveTab(local.fences, "one", "A", "three", null, false, fence("three"));
  remote.fences[0].tabs.shift();
  remote.revision++;
  const result=mergeConfig(base,local,remote);
  assert.equal(result.fences[0].active_tab_id,"B");
  assert.deepEqual(result.fences.map(f=>f.id),["one","two"]);
});
