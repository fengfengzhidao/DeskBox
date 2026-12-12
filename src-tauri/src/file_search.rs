use crate::rules::SearchIndexRoot;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IndexedEntry {
    pub root_id: String,
    pub name: String,
    #[serde(skip)]
    pub name_lower: String,
    pub path: String,
    #[serde(skip)]
    pub path_lower: String,
    pub is_dir: bool,
    pub ext: String,
    pub size: u64,
    pub modified_ms: u64,
}

impl IndexedEntry {
    fn hydrate_lower(&mut self) {
        self.name_lower = self.name.to_lowercase();
        self.path_lower = self.path.to_lowercase();
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct RootIndexStats {
    pub root_id: String,
    pub path: String,
    pub file_count: usize,
    pub indexing: bool,
    pub last_indexed_ms: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchIndexStatus {
    pub total_files: usize,
    pub is_indexing: bool,
    pub roots: Vec<RootIndexStats>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchResultItem {
    pub name: String,
    pub path: String,
    pub parent_dir: String,
    pub ext: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchResponse {
    pub items: Vec<SearchResultItem>,
    pub total_matches: usize,
    pub total_indexed: usize,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct PersistedIndex {
    version: u32,
    stats: HashMap<String, RootIndexStats>,
    entries: Vec<IndexedEntry>,
}

#[derive(Clone, Default)]
pub struct SearchEngineState {
    entries_by_root: Arc<RwLock<HashMap<String, Vec<IndexedEntry>>>>,
    stats: Arc<RwLock<HashMap<String, RootIndexStats>>>,
    indexing_roots: Arc<Mutex<HashSet<String>>>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn index_cache_path(app: &AppHandle) -> PathBuf {
    let dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."));
    let _ = fs::create_dir_all(&dir);
    dir.join("search_index_cache.json")
}

fn should_skip_dir_name(name_lower: &str) -> bool {
    matches!(
        name_lower,
        "$recycle.bin"
            | "system volume information"
            | "$windows.~bt"
            | "$windows.~ws"
            | "config.msi"
            | "recovery"
            | "msocache"
            | "perflogs"
            | ".git"
    )
}

fn extract_ext(name: &str, is_dir: bool) -> String {
    if is_dir {
        return String::new();
    }
    match name.rfind('.') {
        Some(pos) if pos > 0 && pos + 1 < name.len() => name[pos + 1..].to_lowercase(),
        _ => String::new(),
    }
}

/// Streaming batch flusher so users can search files while indexing is still in progress
struct StreamCollector<'a> {
    root_id: &'a str,
    root_path: &'a str,
    state: &'a SearchEngineState,
    app: &'a AppHandle,
    batch: Vec<IndexedEntry>,
    total_scanned: usize,
    last_emit: Instant,
}

impl<'a> StreamCollector<'a> {
    fn new(
        root_id: &'a str,
        root_path: &'a str,
        state: &'a SearchEngineState,
        app: &'a AppHandle,
    ) -> Self {
        Self {
            root_id,
            root_path,
            state,
            app,
            batch: Vec::with_capacity(4096),
            total_scanned: 0,
            last_emit: Instant::now(),
        }
    }

    fn push(&mut self, entry: IndexedEntry) {
        self.batch.push(entry);
        self.total_scanned += 1;
        if self.batch.len() >= 4000 || self.last_emit.elapsed().as_millis() >= 600 {
            self.flush();
        }
    }

    fn flush(&mut self) {
        if !self.batch.is_empty() {
            if let Ok(mut guard) = self.state.entries_by_root.write() {
                guard
                    .entry(self.root_id.to_string())
                    .or_default()
                    .append(&mut self.batch);
            }
        }
        if let Ok(mut stats_guard) = self.state.stats.write() {
            stats_guard.insert(
                self.root_id.to_string(),
                RootIndexStats {
                    root_id: self.root_id.to_string(),
                    path: self.root_path.to_string(),
                    file_count: self.total_scanned,
                    indexing: true,
                    last_indexed_ms: now_ms(),
                    error: None,
                },
            );
        }
        self.last_emit = Instant::now();
        self.state.emit_status(self.app);
    }
}

#[cfg(windows)]
mod win_scan {
    use super::*;
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::FILETIME;
    use windows::Win32::Storage::FileSystem::{
        FindClose, FindFirstFileExW, FindNextFileW, FindExInfoBasic, FindExSearchNameMatch,
        FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT, FIND_FIRST_EX_LARGE_FETCH,
        WIN32_FIND_DATAW,
    };

    fn filetime_to_unix_ms(ft: FILETIME) -> u64 {
        let ticks = ((ft.dwHighDateTime as u64) << 32) | (ft.dwLowDateTime as u64);
        // Windows FILETIME epoch is 1601-01-01; Unix epoch is 1970-01-01 (11644473600s)
        const EPOCH_DIFF_100NS: u64 = 116_444_736_000_000_000;
        if ticks > EPOCH_DIFF_100NS {
            (ticks - EPOCH_DIFF_100NS) / 10_000
        } else {
            0
        }
    }

    fn utf16_null(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    fn join_win_path(dir: &str, name: &str) -> String {
        if dir.ends_with('\\') || dir.ends_with('/') {
            format!("{}{}", dir, name)
        } else {
            format!("{}\\{}", dir, name)
        }
    }

    pub fn scan_fast(dir: &str, collector: &mut StreamCollector<'_>, depth: usize) {
        if depth > 48 {
            return;
        }
        let pattern = if dir.ends_with('\\') || dir.ends_with('/') {
            format!("{}*", dir)
        } else {
            format!("{}\\*", dir)
        };
        let wide_pattern = utf16_null(&pattern);
        let mut find_data = WIN32_FIND_DATAW::default();

        let handle = unsafe {
            FindFirstFileExW(
                PCWSTR(wide_pattern.as_ptr()),
                FindExInfoBasic,
                &mut find_data as *mut _ as *mut _,
                FindExSearchNameMatch,
                None,
                FIND_FIRST_EX_LARGE_FETCH,
            )
        };

        let Ok(handle) = handle else {
            return;
        };

        let mut subdirs: Vec<String> = Vec::new();

        loop {
            let name_len = find_data
                .cFileName
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(find_data.cFileName.len());
            let name = String::from_utf16_lossy(&find_data.cFileName[..name_len]);

            if name != "." && name != ".." && !name.is_empty() {
                let attrs = find_data.dwFileAttributes;
                let is_dir = (attrs & FILE_ATTRIBUTE_DIRECTORY.0) != 0;
                let is_reparse = (attrs & FILE_ATTRIBUTE_REPARSE_POINT.0) != 0;
                let name_lower = name.to_lowercase();

                if !(is_dir && should_skip_dir_name(&name_lower)) {
                    let full_path = join_win_path(dir, &name);
                    let path_lower = full_path.to_lowercase();
                    let ext = extract_ext(&name, is_dir);
                    let size = if is_dir {
                        0
                    } else {
                        ((find_data.nFileSizeHigh as u64) << 32) | (find_data.nFileSizeLow as u64)
                    };
                    let modified_ms = filetime_to_unix_ms(find_data.ftLastWriteTime);

                    collector.push(IndexedEntry {
                        root_id: collector.root_id.to_string(),
                        name,
                        name_lower,
                        path: full_path.clone(),
                        path_lower,
                        is_dir,
                        ext,
                        size,
                        modified_ms,
                    });

                    // Avoid following directory junctions/symlinks (reparse points) into cycles
                    if is_dir && !is_reparse {
                        subdirs.push(full_path);
                    }
                }
            }

            let has_next = unsafe { FindNextFileW(handle, &mut find_data).is_ok() };
            if !has_next {
                break;
            }
        }

        unsafe {
            let _ = FindClose(handle);
        }

        for sub in subdirs {
            scan_fast(&sub, collector, depth + 1);
        }
    }
}

#[cfg(not(windows))]
fn scan_portable(dir: &Path, collector: &mut StreamCollector<'_>, depth: usize) {
    if depth > 48 {
        return;
    }
    let read_dir = match fs::read_dir(dir) {
        Ok(rd) => rd,
        Err(_) => return,
    };

    for entry_res in read_dir {
        let entry = match entry_res {
            Ok(e) => e,
            Err(_) => continue,
        };
        let path = entry.path();
        let file_name = entry.file_name().to_string_lossy().to_string();
        if file_name.is_empty() {
            continue;
        }
        let name_lower = file_name.to_lowercase();

        let meta = match fs::symlink_metadata(&path) {
            Ok(m) => m,
            Err(_) => continue,
        };
        if meta.file_type().is_symlink() {
            continue;
        }

        let is_dir = meta.is_dir();
        if is_dir && should_skip_dir_name(&name_lower) {
            continue;
        }

        let path_str = path.to_string_lossy().to_string();
        let path_lower = path_str.to_lowercase();
        let ext = extract_ext(&file_name, is_dir);
        let size = if is_dir { 0 } else { meta.len() };
        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);

        collector.push(IndexedEntry {
            root_id: collector.root_id.to_string(),
            name: file_name,
            name_lower,
            path: path_str,
            path_lower,
            is_dir,
            ext,
            size,
            modified_ms,
        });

        if is_dir {
            scan_portable(&path, collector, depth + 1);
        }
    }
}

impl SearchEngineState {
    pub fn load_cache_and_sync(&self, app: AppHandle, roots: Vec<SearchIndexRoot>) {
        let state = self.clone();
        std::thread::spawn(move || {
            let cache_file = index_cache_path(&app);
            let mut loaded_roots: HashSet<String> = HashSet::new();

            if let Ok(content) = fs::read_to_string(&cache_file) {
                if let Ok(mut persisted) = serde_json::from_str::<PersistedIndex>(&content) {
                    if persisted.version == 1 {
                        let valid_root_ids: HashSet<String> =
                            roots.iter().map(|r| r.id.clone()).collect();
                        let mut grouped: HashMap<String, Vec<IndexedEntry>> = HashMap::new();
                        for mut item in persisted.entries.drain(..) {
                            if valid_root_ids.contains(&item.root_id) {
                                item.hydrate_lower();
                                grouped.entry(item.root_id.clone()).or_default().push(item);
                            }
                        }
                        if let Ok(mut guard) = state.entries_by_root.write() {
                            for (rid, list) in grouped {
                                loaded_roots.insert(rid.clone());
                                guard.insert(rid, list);
                            }
                        }
                        if let Ok(mut stats_guard) = state.stats.write() {
                            for (rid, mut st) in persisted.stats {
                                if valid_root_ids.contains(&rid) {
                                    st.indexing = false;
                                    stats_guard.insert(rid, st);
                                }
                            }
                        }
                    }
                }
            }

            let mut missing_roots = Vec::new();
            for root in &roots {
                if !loaded_roots.contains(&root.id) && root.enabled {
                    missing_roots.push(root.clone());
                } else if let Ok(mut stats_guard) = state.stats.write() {
                    stats_guard.entry(root.id.clone()).or_insert_with(|| RootIndexStats {
                        root_id: root.id.clone(),
                        path: root.path.clone(),
                        file_count: 0,
                        indexing: false,
                        last_indexed_ms: 0,
                        error: None,
                    });
                }
            }

            state.emit_status(&app);

            for root in missing_roots {
                state.rebuild_root_async(app.clone(), root);
            }
        });
    }

    pub fn sync_roots_with_config(&self, app: &AppHandle, roots: &[SearchIndexRoot]) {
        let valid_ids: HashSet<String> = roots.iter().map(|r| r.id.clone()).collect();
        let mut removed_any = false;

        if let Ok(mut entries_guard) = self.entries_by_root.write() {
            let old_len = entries_guard.len();
            entries_guard.retain(|k, _| valid_ids.contains(k));
            if entries_guard.len() != old_len {
                removed_any = true;
            }
        }
        if let Ok(mut stats_guard) = self.stats.write() {
            stats_guard.retain(|k, _| valid_ids.contains(k));
        }

        for root in roots {
            if !root.enabled {
                continue;
            }
            let has_entries = self
                .entries_by_root
                .read()
                .map(|g| g.contains_key(&root.id))
                .unwrap_or(false);
            let has_stats = self
                .stats
                .read()
                .map(|g| g.get(&root.id).map(|s| s.last_indexed_ms > 0).unwrap_or(false))
                .unwrap_or(false);
            if !has_entries && !has_stats {
                self.rebuild_root_async(app.clone(), root.clone());
            }
        }

        if removed_any {
            self.save_cache_async(app.clone());
        }
        self.emit_status(app);
    }

    pub fn rebuild_root_async(&self, app: AppHandle, root: SearchIndexRoot) {
        {
            let mut active = match self.indexing_roots.lock() {
                Ok(g) => g,
                Err(_) => return,
            };
            if !active.insert(root.id.clone()) {
                return;
            }
        }

        // Clear previous entries for this root so streaming appends are fresh and duplicate-free
        if let Ok(mut guard) = self.entries_by_root.write() {
            guard.insert(root.id.clone(), Vec::with_capacity(4096));
        }

        if let Ok(mut stats_guard) = self.stats.write() {
            stats_guard.insert(
                root.id.clone(),
                RootIndexStats {
                    root_id: root.id.clone(),
                    path: root.path.clone(),
                    file_count: 0,
                    indexing: true,
                    last_indexed_ms: 0,
                    error: None,
                },
            );
        }
        self.emit_status(&app);

        let state = self.clone();
        std::thread::spawn(move || {
            let target_path = PathBuf::from(&root.path);
            let mut collector = StreamCollector::new(&root.id, &root.path, &state, &app);
            let error_msg = if !target_path.exists() {
                Some("目录不存在或无法访问".to_string())
            } else {
                #[cfg(windows)]
                {
                    win_scan::scan_fast(&root.path, &mut collector, 0);
                }
                #[cfg(not(windows))]
                {
                    scan_portable(&target_path, &mut collector, 0);
                }
                collector.flush();
                None
            };

            let count = collector.total_scanned;

            if let Ok(mut stats_guard) = state.stats.write() {
                stats_guard.insert(
                    root.id.clone(),
                    RootIndexStats {
                        root_id: root.id.clone(),
                        path: root.path.clone(),
                        file_count: count,
                        indexing: false,
                        last_indexed_ms: now_ms(),
                        error: error_msg,
                    },
                );
            }

            if let Ok(mut active) = state.indexing_roots.lock() {
                active.remove(&root.id);
            }

            state.emit_status(&app);
            state.save_cache_async(app);
        });
    }

    pub fn rebuild_all_async(&self, app: AppHandle, roots: Vec<SearchIndexRoot>) {
        for root in roots {
            if root.enabled {
                self.rebuild_root_async(app.clone(), root);
            }
        }
    }

    pub fn get_status(&self) -> SearchIndexStatus {
        let total_files = self
            .entries_by_root
            .read()
            .map(|g| g.values().map(|v| v.len()).sum())
            .unwrap_or(0);
        let is_indexing = self
            .indexing_roots
            .lock()
            .map(|g| !g.is_empty())
            .unwrap_or(false);
        let mut roots: Vec<RootIndexStats> = self
            .stats
            .read()
            .map(|g| g.values().cloned().collect())
            .unwrap_or_default();
        roots.sort_by(|a, b| a.root_id.cmp(&b.root_id));
        SearchIndexStatus {
            total_files,
            is_indexing,
            roots,
        }
    }

    fn emit_status(&self, app: &AppHandle) {
        let status = self.get_status();
        let _ = app.emit("search-index-updated", &status);
    }

    fn save_cache_async(&self, app: AppHandle) {
        let state = self.clone();
        std::thread::spawn(move || {
            let entries: Vec<IndexedEntry> = state
                .entries_by_root
                .read()
                .map(|g| g.values().flat_map(|v| v.iter().cloned()).collect())
                .unwrap_or_default();
            let stats = state
                .stats
                .read()
                .map(|g| g.clone())
                .unwrap_or_default();
            let persisted = PersistedIndex {
                version: 1,
                stats,
                entries,
            };
            let path = index_cache_path(&app);
            if let Ok(json) = serde_json::to_string(&persisted) {
                let _ = fs::write(path, json);
            }
        });
    }

    pub fn search(
        &self,
        query: &str,
        enabled_root_ids: &HashSet<String>,
        filter_kind: &str, // "all" | "file" | "folder"
        limit: usize,
    ) -> SearchResponse {
        let start = Instant::now();
        let guard = match self.entries_by_root.read() {
            Ok(g) => g,
            Err(_) => {
                return SearchResponse {
                    items: vec![],
                    total_matches: 0,
                    total_indexed: 0,
                    elapsed_ms: 0,
                }
            }
        };

        let mut total_indexed = 0usize;
        for (rid, list) in guard.iter() {
            if enabled_root_ids.contains(rid) {
                total_indexed += list.len();
            }
        }

        let parsed = parse_query(query, filter_kind);
        // Empty query (no keywords and no ext: filter) returns empty list immediately
        if parsed.terms.is_empty() && parsed.ext_filters.is_empty() {
            return SearchResponse {
                items: vec![],
                total_matches: 0,
                total_indexed,
                elapsed_ms: start.elapsed().as_millis() as u64,
            };
        }

        let mut scored: Vec<(i32, &IndexedEntry)> = Vec::new();
        let mut total_matches = 0usize;

        for (rid, list) in guard.iter() {
            if !enabled_root_ids.contains(rid) {
                continue;
            }
            for item in list {
                if let Some(score) = score_entry(item, &parsed) {
                    total_matches += 1;
                    scored.push((score, item));
                }
            }
        }

        let cmp = |a: &(i32, &IndexedEntry), b: &(i32, &IndexedEntry)| {
            b.0.cmp(&a.0)
                .then_with(|| a.1.name.len().cmp(&b.1.name.len()))
                .then_with(|| b.1.modified_ms.cmp(&a.1.modified_ms))
        };

        if scored.len() > limit && limit > 0 {
            scored.select_nth_unstable_by(limit, cmp);
            scored.truncate(limit);
        }
        scored.sort_unstable_by(cmp);

        let items = scored
            .into_iter()
            .take(limit)
            .map(|(_, e)| {
                let parent_dir = Path::new(&e.path)
                    .parent()
                    .map(|p| p.to_string_lossy().to_string())
                    .unwrap_or_default();
                SearchResultItem {
                    name: e.name.clone(),
                    path: e.path.clone(),
                    parent_dir,
                    ext: e.ext.clone(),
                    is_dir: e.is_dir,
                    size: e.size,
                    modified_ms: e.modified_ms,
                }
            })
            .collect();

        SearchResponse {
            items,
            total_matches,
            total_indexed,
            elapsed_ms: start.elapsed().as_millis() as u64,
        }
    }
}

struct ParsedQuery {
    terms: Vec<String>,
    ext_filters: Vec<String>,
    only_dirs: bool,
    only_files: bool,
    full_query_lower: String,
}

fn parse_query(raw: &str, filter_kind: &str) -> ParsedQuery {
    let mut terms = Vec::new();
    let mut ext_filters = Vec::new();
    let mut only_dirs = filter_kind == "folder";
    let mut only_files = filter_kind == "file";

    for token in raw.split_whitespace() {
        let lower = token.to_lowercase();
        if let Some(rest) = lower.strip_prefix("ext:") {
            for ext in rest.split(|c| c == ';' || c == ',') {
                let cleaned = ext.trim().trim_start_matches('.');
                if !cleaned.is_empty() {
                    ext_filters.push(cleaned.to_string());
                }
            }
        } else if lower == "folder:" || lower == "dir:" {
            only_dirs = true;
        } else if lower == "file:" {
            only_files = true;
        } else if !lower.is_empty() {
            terms.push(lower);
        }
    }

    let full_query_lower = terms.join(" ");
    ParsedQuery {
        terms,
        ext_filters,
        only_dirs,
        only_files,
        full_query_lower,
    }
}

fn score_entry(entry: &IndexedEntry, q: &ParsedQuery) -> Option<i32> {
    if q.only_dirs && !entry.is_dir {
        return None;
    }
    if q.only_files && entry.is_dir {
        return None;
    }
    if !q.ext_filters.is_empty() {
        if entry.is_dir || !q.ext_filters.iter().any(|ext| ext == &entry.ext) {
            return None;
        }
    }

    if q.terms.is_empty() {
        // Only reached when ext: filter is specified without keywords
        return Some(100);
    }

    let mut score = 0i32;
    for term in &q.terms {
        if term.contains('\\') || term.contains('/') {
            let norm = term.replace('/', "\\");
            if entry.path_lower.contains(&norm) || entry.path_lower.contains(term) {
                score += 120;
            } else {
                return None;
            }
        } else if entry.name_lower == *term {
            score += 400;
        } else if entry.name_lower.starts_with(term) {
            score += 240;
        } else if let Some(pos) = entry.name_lower.find(term) {
            score += 150 - (pos.min(50) as i32);
        } else {
            // Strict filename match (like Everything default): do not pollute results with unrelated filenames
            return None;
        }
    }

    if !q.full_query_lower.is_empty() {
        if entry.name_lower == q.full_query_lower {
            score += 600;
        } else {
            let stem = entry
                .name_lower
                .rfind('.')
                .map(|idx| &entry.name_lower[..idx])
                .unwrap_or(&entry.name_lower);
            if stem == q.full_query_lower {
                score += 450;
            } else if entry.name_lower.starts_with(&q.full_query_lower) {
                score += 180;
            }
        }
    }

    Some(score)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_entry(name: &str, path: &str, is_dir: bool) -> IndexedEntry {
        IndexedEntry {
            root_id: "r1".to_string(),
            name: name.to_string(),
            name_lower: name.to_lowercase(),
            path: path.to_string(),
            path_lower: path.to_lowercase(),
            is_dir,
            ext: extract_ext(name, is_dir),
            size: 1024,
            modified_ms: 1000,
        }
    }

    #[test]
    fn multi_term_and_ext_matching() {
        let pdf = make_entry("2026项目合同.pdf", "D:\\Work\\2026项目合同.pdf", false);
        let txt = make_entry("2026项目合同.txt", "D:\\Work\\2026项目合同.txt", false);
        let dir = make_entry("项目合同", "D:\\Work\\项目合同", true);

        let q = parse_query("2026 合同 ext:pdf", "all");
        assert!(score_entry(&pdf, &q).is_some());
        assert!(score_entry(&txt, &q).is_none());
        assert!(score_entry(&dir, &q).is_none());
    }

    #[test]
    fn exact_and_prefix_rank_higher() {
        let exact = make_entry("report.docx", "D:\\report.docx", false);
        let prefix = make_entry("report_2026.docx", "D:\\report_2026.docx", false);
        let contains = make_entry("my_report_final.docx", "D:\\my_report_final.docx", false);

        let q = parse_query("report", "all");
        let s_exact = score_entry(&exact, &q).unwrap();
        let s_prefix = score_entry(&prefix, &q).unwrap();
        let s_contains = score_entry(&contains, &q).unwrap();

        assert!(s_exact >= s_prefix);
        assert!(s_prefix > s_contains);
    }
}
