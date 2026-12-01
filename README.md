# DeskBox 桌盒

<p align="center">
  <img src="src/assets/app-icon.png" width="96" height="96" alt="DeskBox Logo" />
</p>

<p align="center">
  一款基于 <strong>Rust + Tauri 2 + React</strong> 构建的轻量级桌面分区整理软件。
</p>

---

## 核心特性

- **单透明全屏覆盖 + 智能鼠标穿透**：极低内存占用，所有分区卡片运行在单一透明 WebView2 覆盖层内，空白区域自动鼠标穿透，不影响原生桌面操作；自动适配高 DPI 缩放与多显示器环境，并对越界分区自动边界兜底。
- **自由分区 & 多 Tab 标签页**：
  - 默认初始化为空，按需新建分区，默认停靠右上角区域。
  - 每个分区支持拆分多个 Tab 子标签（点击 `+` 新建、单击切换、双击重命名）。
  - 支持 **大图标网格视图** 与 **紧凑列表视图** 一键切换，内置分区内搜索、按名称排序、锁定位置与大小。
  - 支持 **按住 `Ctrl + 鼠标滚轮` 实时缩放分区图标大小**（`20px ~ 64px`），自动联动网格列宽与字号，控制中心也可通过滑块精细调节。
- **丝滑拖放体验**：
  - 支持直接从桌面或任意文件夹把文件/文件夹拖入分区，拖入后桌面原图标即时隐藏（安全收纳至本地收纳仓，绝不删文件；被占用文件夹自动降级隐藏）。
  - 支持分区内图标拖拽排序、跨 Tab / 跨分区拖拽。
  - 支持直接把分区内图标拖到空白桌面松手还原，并精准落位到你松手的桌面坐标（Windows `IFolderView`）。
- **原生系统体验**：
  - 完整接入 Windows 原生 Shell 右键菜单（`IContextMenu` / `IContextMenu2` / `IContextMenu3`），支持 7-Zip、发送到、属性、删除等全部扩展项。
  - 支持 **文件夹映射**：直接将 D/E 盘目录映射到桌面分区，不占 C 盘空间。
  - 支持 **8 方向自由缩放 + 屏幕四边与相邻分区磁吸对齐**。
- **独立控制中心、系统托盘 & 软件内更新**：
  - 支持调节分区图标大小、背景透明度（10%~100%）、开机自动启动、隐藏快捷方式小箭头、双击空白桌面一键隐藏/恢复所有图标与分区、隐藏原生桌面图标、二次确认清空重置。
  - 支持 **软件内自动检查与一键更新**：打开控制中心静默检查 GitHub Releases 最新版本，发现新版本后可查看更新说明、软件内流式下载（带实时进度条）并自动拉起安装程序完成升级。

---

## 技术栈

- **后端 / 系统层**：Rust + Tauri 2 + `windows-rs`（Win32 / Shell COM）+ `notify` + `png`
- **前端 / 界面层**：React 18 + TypeScript + Vite + `lucide-react`

---

## 本地开发与构建

### 环境要求
- Node.js >= 20
- Rust (stable)
- Windows：Visual Studio C++ Build Tools（MSVC）+ WebView2（Win10/11 自带）
- macOS：Xcode Command Line Tools

### 启动开发模式
```bash
npm install
npm run tauri dev
```

### 运行测试
```bash
# 前端类型检查与构建
npm run build

# Rust 单元测试
cd src-tauri && cargo test
```

### 打包发布
```bash
npm run tauri build
```

推送 `v*` 标签（如 `v1.0.0`）会自动触发 `.github/workflows/release.yml`，构建 Windows（`.msi` / `.exe`）与 macOS（`aarch64` / `x86_64` `.dmg`）安装包并发布到 GitHub Releases。

---

## 数据与隐私安全（重要说明）

> **⚠️ 关于关闭软件后的桌面文件位置（请放心，文件绝不会丢失）**
>
> 将桌面文件、快捷方式或文件夹拖入 DeskBox 分区后，文件**只是被安全移动到了本地收纳目录**，并没有被删除，也不会上传云端。
>
> - **收纳目录位置（Windows）**：`%APPDATA%\com.fengfengzhidao.deskbox\vault\`（例如 `C:\Users\<你的用户名>\AppData\Roaming\com.fengfengzhidao.deskbox\vault\`）
> - **配置文件位置（Windows）**：`%APPDATA%\com.fengfengzhidao.deskbox\fences_config.json`
>
> **退出或关闭 DeskBox 软件后，桌面上的分区卡片虽然暂时看不到了，但你之前收纳的所有文件和快捷方式都完好无损地保存在上述 `vault\` 目录中**：
> 1. 重新打开 DeskBox，所有分区与文件会立刻恢复显示；
> 2. 即使不打开软件，也可以直接在文件资源管理器打开 `%APPDATA%\com.fengfengzhidao.deskbox\vault\` 找到全部文件；
> 3. 如果不想继续使用或想把文件放回原桌面，随时可通过**拖出分区**、右键**「移出分区」**、**解散分区**，或在控制中心点击**「清空重置」**，一键将收纳仓里的全部文件安全还原回桌面。
