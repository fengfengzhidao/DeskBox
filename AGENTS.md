# AGENTS.md — DeskBox 项目协作规范

本文档面向参与 **DeskBox** 开发的 AI Agent 与开发者，记录架构约定、版本管理规范与构建验证流程。

---

## 1. 版本号规范（强制执行）

本项目采用 **三位语义化版本号**（`MAJOR.MINOR.PATCH`，当前基准版本 `v1.0.0`）：

- **修复 Bug / 小优化**：最后一位（PATCH）+1，例如 `1.0.0` → `1.0.1`。
- **新增较大功能 / 重大需求**：中间一位（MINOR）+1，最后一位归 0，例如 `1.0.3` → `1.1.0`。
- **不兼容大版本重构**：第一位（MAJOR）+1，后两位归 0。

### 同步更新位置（每次发版必须全部保持一致）
1. `package.json` → `"version"`
2. `src-tauri/Cargo.toml` → `version`
3. `src-tauri/tauri.conf.json` → `"version"`
4. `src/SettingsApp.tsx` → 控制中心侧边栏显示版本号（`控制中心 vX.Y.Z`）
5. `README.md` → 同步补充当前版本的新增特性与重要变更说明

### Git 提交与发版标签规范（强制执行）
- **Commit 提交信息**：统一使用**中文**（遵循 `feat:` / `fix:` / `docs:` / `ci:` 等前缀 + 中文描述）。
- **发版 Tag**：必须使用**附注标签（`git tag -a vX.Y.Z`）**，填写详细的中文版本更新说明（供 GitHub Tags / Releases 及软件内更新器展示）。

---

## 2. 项目架构概览

DeskBox 采用 **双窗口 + 单透明桌面覆盖层** 架构：

- **`main` 窗口（[src/App.tsx](src/App.tsx)）**：
  - 透明无边框、覆盖主屏工作区（`SPI_GETWORKAREA`），默认贴合桌面底层（`HWND_BOTTOM`）。
  - 通过 Rust 侧 35ms 光标轮询（[src-tauri/src/desktop_layer.rs](src-tauri/src/desktop_layer.rs)）配合前端上报的 `HitRect` 实现空白处鼠标穿透。
  - **关键注意**：由于 Tauri 2 在 WebView2 上启用 `dragDropEnabled`（用于 `onDragDropEvent` 接收外部文件拖入）会拦截 HTML5 `draggable`，分区内部图标排序/跨分区拖拽统一采用 **Pointer 鼠标事件（`mousedown/mousemove/mouseup`）** 实现。
- **`settings` 窗口（[src/SettingsApp.tsx](src/SettingsApp.tsx)）**：
  - 通过 `index.html?mode=settings` 加载，作为独立控制中心；点击关闭按钮时隐藏至右下角系统托盘而非退出进程。
  - 双窗口之间通过 `save_app_config` 触发全局 `config-updated` 事件实时同步状态。

### Rust 模块职责（`src-tauri/src/`）
- `desktop_layer.rs`：窗口置底挂载、鼠标穿透命中检测、`SysListView32` 原生图标显隐、`WH_MOUSE_LL` 空白桌面双击隐藏监听。
- `fs_ops.rs`：桌面与映射目录枚举、透明 32 位 RGBA PNG 图标提取（支持 `IShellLinkW` 去除快捷方式小箭头）、`vault/` 安全收纳与还原、`SHChangeNotify` 即时刷新、`IFolderView::SelectAndPositionItems` 拖出精准落位、回收站安全删除、开机自启注册表写入。
- `shell_menu.rs`：独立 STA 线程承载 Windows 原生 `IContextMenu` / `IContextMenu2` / `IContextMenu3` 右键菜单。
- `rules.rs`：`AppConfig` / `Fence` / `FenceTab` 持久化模型（所有新增字段必须加 `#[serde(default)]` 保持配置向后兼容）。
- `lib.rs`：Tauri Command 注册、托盘图标与菜单管理（`TrayIcon` 必须通过 `app.manage(tray)` 保持存活）。

---

## 3. 跨平台与安全准则

1. **条件编译**：所有 Win32 / COM 代码必须严格包裹在 `#[cfg(windows)]` 内，确保 GitHub Actions 的 `macos-latest` 构建能顺利编译通过（特别注意不要在非 Windows 代码中调用 `window.hwnd()`）。
2. **文件安全**：收纳仓（`vault/`）移动文件时必须使用独立 `slot-<timestamp>` 子目录避免重名覆盖；严禁在解散/清空分区时丢弃收纳仓文件，必须还原回桌面。
3. **并发防重入**：向桌面移动/还原文件会立即触发 `notify` 的 `desktop-fs-changed` 事件，拖放与还原期间必须加 `isDroppingRef` 锁，避免异步刷新覆盖最新配置。

---

## 4. 每次修改后的必做验证

```bash
# 1. TypeScript 类型检查 + Vite 构建
npm run build

# 2. Rust 编译检查与单元测试
cd src-tauri && cargo test
```

修改 `src/utils/snap.ts` 等纯逻辑模块时，应补充或运行对应的单元测试后再交付。
