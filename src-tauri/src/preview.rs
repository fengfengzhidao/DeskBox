use crate::fs_ops;
use serde::Serialize;
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;
use std::time::UNIX_EPOCH;

const MAX_TEXT_PREVIEW_BYTES: usize = 160 * 1024;
const MAX_DIR_ENTRIES: usize = 50;

#[derive(Debug, Clone, Serialize)]
pub struct FilePreviewDirEntry {
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct FilePreviewData {
    pub kind: String,
    pub name: String,
    pub path: String,
    pub ext: String,
    pub size: u64,
    pub modified_ms: u64,
    pub text_content: Option<String>,
    pub text_truncated: bool,
    pub line_count: Option<usize>,
    pub dir_entries: Vec<FilePreviewDirEntry>,
    pub dir_total_count: Option<usize>,
    pub thumbnail_base64: Option<String>,
}

fn is_image_ext(ext: &str) -> bool {
    matches!(
        ext,
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "ico" | "svg" | "avif"
    )
}

fn is_video_ext(ext: &str) -> bool {
    matches!(ext, "mp4" | "webm" | "mov" | "m4v" | "ogv" | "mkv" | "avi" | "wmv")
}

fn is_audio_ext(ext: &str) -> bool {
    matches!(ext, "mp3" | "wav" | "ogg" | "m4a" | "flac" | "aac" | "opus")
}

fn is_text_ext(ext: &str) -> bool {
    matches!(
        ext,
        "txt"
            | "md"
            | "markdown"
            | "json"
            | "jsonc"
            | "toml"
            | "yaml"
            | "yml"
            | "xml"
            | "html"
            | "htm"
            | "css"
            | "scss"
            | "less"
            | "js"
            | "jsx"
            | "ts"
            | "tsx"
            | "mjs"
            | "cjs"
            | "rs"
            | "py"
            | "go"
            | "java"
            | "kt"
            | "c"
            | "h"
            | "cpp"
            | "hpp"
            | "cs"
            | "php"
            | "rb"
            | "sh"
            | "bash"
            | "zsh"
            | "ps1"
            | "bat"
            | "cmd"
            | "sql"
            | "ini"
            | "cfg"
            | "conf"
            | "env"
            | "log"
            | "csv"
            | "tsv"
            | "gitignore"
            | "vue"
            | "svelte"
            | "lock"
    )
}

fn read_text_snippet(path: &Path) -> Result<(String, bool, usize), String> {
    let file = File::open(path).map_err(|e| format!("无法读取文件: {}", e))?;
    let mut buf = Vec::new();
    file.take((MAX_TEXT_PREVIEW_BYTES + 1) as u64)
        .read_to_end(&mut buf)
        .map_err(|e| format!("读取失败: {}", e))?;
    let truncated = buf.len() > MAX_TEXT_PREVIEW_BYTES;
    if truncated {
        buf.truncate(MAX_TEXT_PREVIEW_BYTES);
    }
    let text = String::from_utf8_lossy(&buf).to_string();
    let line_count = text.lines().count();
    Ok((text, truncated, line_count))
}

fn looks_like_plain_text(path: &Path, size: u64) -> bool {
    if size == 0 || size > 512 * 1024 {
        return false;
    }
    let Ok(file) = File::open(path) else {
        return false;
    };
    let mut sample = Vec::with_capacity(4096);
    if file.take(4096).read_to_end(&mut sample).is_err() {
        return false;
    }
    !sample.contains(&0)
}

pub fn read_file_preview(path_str: &str) -> Result<FilePreviewData, String> {
    let path = Path::new(path_str);
    if !path.exists() {
        return Err("文件或文件夹不存在".to_string());
    }

    let name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| path_str.to_string());
    let meta = fs::metadata(path).map_err(|e| format!("无法读取文件信息: {}", e))?;
    let is_dir = meta.is_dir();
    let size = if is_dir { 0 } else { meta.len() };
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let ext = if is_dir {
        String::new()
    } else {
        path.extension()
            .map(|e| e.to_string_lossy().to_lowercase())
            .unwrap_or_default()
    };

    if is_dir {
        let mut entries = Vec::new();
        let mut total = 0usize;
        if let Ok(rd) = fs::read_dir(path) {
            for entry in rd.flatten() {
                total += 1;
                if entries.len() < MAX_DIR_ENTRIES * 2 {
                    let ename = entry.file_name().to_string_lossy().to_string();
                    let emeta = entry.metadata().ok();
                    let e_is_dir = emeta.as_ref().map(|m| m.is_dir()).unwrap_or(false);
                    let e_size = if e_is_dir {
                        0
                    } else {
                        emeta.as_ref().map(|m| m.len()).unwrap_or(0)
                    };
                    entries.push(FilePreviewDirEntry {
                        name: ename,
                        is_dir: e_is_dir,
                        size: e_size,
                    });
                }
            }
        }
        entries.sort_by(|a, b| {
            b.is_dir
                .cmp(&a.is_dir)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        entries.truncate(MAX_DIR_ENTRIES);

        return Ok(FilePreviewData {
            kind: "dir".to_string(),
            name,
            path: path_str.to_string(),
            ext,
            size,
            modified_ms,
            text_content: None,
            text_truncated: false,
            line_count: None,
            dir_entries: entries,
            dir_total_count: Some(total),
            thumbnail_base64: None,
        });
    }

    if is_image_ext(&ext) {
        return Ok(FilePreviewData {
            kind: "image".to_string(),
            name,
            path: path_str.to_string(),
            ext,
            size,
            modified_ms,
            text_content: None,
            text_truncated: false,
            line_count: None,
            dir_entries: vec![],
            dir_total_count: None,
            thumbnail_base64: None,
        });
    }

    if is_video_ext(&ext) {
        let thumb = fs_ops::extract_file_thumbnail_data_url(path_str, 320);
        return Ok(FilePreviewData {
            kind: "video".to_string(),
            name,
            path: path_str.to_string(),
            ext,
            size,
            modified_ms,
            text_content: None,
            text_truncated: false,
            line_count: None,
            dir_entries: vec![],
            dir_total_count: None,
            thumbnail_base64: thumb,
        });
    }

    if is_audio_ext(&ext) {
        return Ok(FilePreviewData {
            kind: "audio".to_string(),
            name,
            path: path_str.to_string(),
            ext,
            size,
            modified_ms,
            text_content: None,
            text_truncated: false,
            line_count: None,
            dir_entries: vec![],
            dir_total_count: None,
            thumbnail_base64: None,
        });
    }

    if ext == "pdf" {
        return Ok(FilePreviewData {
            kind: "pdf".to_string(),
            name,
            path: path_str.to_string(),
            ext,
            size,
            modified_ms,
            text_content: None,
            text_truncated: false,
            line_count: None,
            dir_entries: vec![],
            dir_total_count: None,
            thumbnail_base64: None,
        });
    }

    if is_text_ext(&ext) || (ext.is_empty() && looks_like_plain_text(path, size)) {
        let (text, truncated, lines) = read_text_snippet(path)?;
        return Ok(FilePreviewData {
            kind: "text".to_string(),
            name,
            path: path_str.to_string(),
            ext,
            size,
            modified_ms,
            text_content: Some(text),
            text_truncated: truncated,
            line_count: Some(lines),
            dir_entries: vec![],
            dir_total_count: None,
            thumbnail_base64: None,
        });
    }

    let thumb = fs_ops::extract_file_thumbnail_data_url(path_str, 256);
    Ok(FilePreviewData {
        kind: "binary".to_string(),
        name,
        path: path_str.to_string(),
        ext,
        size,
        modified_ms,
        text_content: None,
        text_truncated: false,
        line_count: None,
        dir_entries: vec![],
        dir_total_count: None,
        thumbnail_base64: thumb,
    })
}
