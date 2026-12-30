use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

const LOG_FILE_NAME: &str = "desktop-layer.log";
const LOG_BACKUP_NAME: &str = "desktop-layer.log.1";
const MAX_LOG_BYTES: u64 = 512 * 1024;

static LOG_PATH: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();

fn log_path_cell() -> &'static Mutex<Option<PathBuf>> {
    LOG_PATH.get_or_init(|| Mutex::new(None))
}

pub fn init(app: &AppHandle) {
    let Ok(app_dir) = app.path().app_data_dir() else {
        return;
    };
    let log_dir = app_dir.join("logs");
    if fs::create_dir_all(&log_dir).is_err() {
        return;
    }
    let path = log_dir.join(LOG_FILE_NAME);
    if let Ok(mut guard) = log_path_cell().lock() {
        *guard = Some(path);
    }
    log_info(
        "startup",
        &format!(
            "DeskBox v{} diagnostics initialized",
            app.package_info().version
        ),
    );
}

#[allow(dead_code)]
pub fn log_file_path() -> Option<PathBuf> {
    log_path_cell().lock().ok().and_then(|g| g.clone())
}

pub fn log_info(scope: &str, message: &str) {
    write_entry("INFO", scope, message);
}

pub fn log_warn(scope: &str, message: &str) {
    write_entry("WARN", scope, message);
}

pub fn log_error(scope: &str, message: &str) {
    write_entry("ERROR", scope, message);
}

fn write_entry(level: &str, scope: &str, message: &str) {
    let path = {
        let Ok(guard) = log_path_cell().lock() else {
            return;
        };
        let Some(path) = guard.as_ref() else {
            return;
        };
        path.clone()
    };

    let timestamp = format_utc_timestamp(SystemTime::now());
    let sanitized = message.replace(['\r', '\n'], " ");
    let line = format!("[{timestamp}] [{level}] [{scope}] {sanitized}\n");
    let _ = append_log_line(&path, &line, MAX_LOG_BYTES);
}

fn append_log_line(path: &Path, line: &str, max_bytes: u64) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    if let Ok(meta) = fs::metadata(path) {
        if meta.len().saturating_add(line.len() as u64) > max_bytes {
            let backup = path.with_file_name(LOG_BACKUP_NAME);
            let _ = fs::remove_file(&backup);
            let _ = fs::rename(path, &backup);
        }
    }
    let mut file = OpenOptions::new().create(true).append(true).open(path)?;
    file.write_all(line.as_bytes())?;
    Ok(())
}

/// Format a `SystemTime` as `YYYY-MM-DD HH:MM:SS.mmm UTC` without external date crates.
fn format_utc_timestamp(now: SystemTime) -> String {
    let dur = now.duration_since(UNIX_EPOCH).unwrap_or_default();
    let total_secs = dur.as_secs();
    let millis = dur.subsec_millis();

    let days = (total_secs / 86_400) as i64;
    let secs_of_day = total_secs % 86_400;
    let hour = secs_of_day / 3_600;
    let minute = (secs_of_day % 3_600) / 60;
    let second = secs_of_day % 60;

    // Howard Hinnant's civil_from_days algorithm (days since 1970-01-01).
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if month <= 2 { 1 } else { 0 };

    format!(
        "{:04}-{:02}-{:02} {:02}:{:02}:{:02}.{:03} UTC",
        year, month, day, hour, minute, second, millis
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn formats_known_utc_timestamps() {
        assert_eq!(
            format_utc_timestamp(UNIX_EPOCH),
            "1970-01-01 00:00:00.000 UTC"
        );
        // 2026-12-30 07:45:12.345 UTC = 1798616712.345s since epoch
        let ts = UNIX_EPOCH + Duration::new(1_798_616_712, 345_000_000);
        assert_eq!(format_utc_timestamp(ts), "2026-12-30 07:45:12.345 UTC");
    }

    #[test]
    fn rotates_log_when_exceeding_limit() {
        let dir = std::env::temp_dir().join(format!(
            "deskbox_diag_test_{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let path = dir.join(LOG_FILE_NAME);
        let backup = dir.join(LOG_BACKUP_NAME);

        append_log_line(&path, "first-entry-12345\n", 32).unwrap();
        append_log_line(&path, "second-entry-67890\n", 32).unwrap();

        assert!(backup.exists(), "expected rotated backup log to exist");
        let old_content = fs::read_to_string(&backup).unwrap();
        let new_content = fs::read_to_string(&path).unwrap();
        assert_eq!(old_content, "first-entry-12345\n");
        assert_eq!(new_content, "second-entry-67890\n");

        let _ = fs::remove_dir_all(&dir);
    }
}
