use super::*;
use std::collections::BTreeMap;

#[derive(Debug, PartialEq)]
pub(super) struct Manifest(BTreeMap<PathBuf, (Option<u64>, SystemTime)>);

impl Manifest {
    pub fn total(&self) -> u64 {
        self.0.values().filter_map(|(size, _)| *size).sum()
    }
}

pub(super) fn checked_metadata(path: &Path) -> Result<fs::Metadata, String> {
    let meta = fs::symlink_metadata(path).map_err(|e| format!("{}，{}", path.display(), e))?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err(format!("不跟随重解析点 {}", path.display()));
        }
    }
    if !(meta.is_file() || meta.is_dir()) {
        return Err(format!("无法安全复制链接或特殊文件 {}", path.display()));
    }
    Ok(meta)
}

pub(super) fn manifest(root: &Path) -> Result<Manifest, String> {
    let mut queue = vec![PathBuf::new()];
    let mut result = BTreeMap::new();
    while let Some(rel) = queue.pop() {
        let path = if rel.as_os_str().is_empty() {
            root.to_path_buf()
        } else {
            root.join(&rel)
        };
        let meta = checked_metadata(&path)?;
        if meta.is_dir() {
            for entry in fs::read_dir(&path).map_err(|e| e.to_string())? {
                queue.push(rel.join(entry.map_err(|e| e.to_string())?.file_name()));
            }
        }
        result.insert(
            rel,
            (
                meta.is_file().then_some(meta.len()),
                meta.modified().map_err(|e| e.to_string())?,
            ),
        );
    }
    Ok(Manifest(result))
}

fn verify(src: &Path, dst: &Path, original: &Manifest) -> Result<(), String> {
    let copy = manifest(dst)?;
    if &manifest(src)? != original
        || copy.0.len() != original.0.len()
        || original
            .0
            .iter()
            .any(|(path, (size, _))| copy.0.get(path).map(|v| &v.0) != Some(size))
    {
        return Err("复制期间内容有变化或校验失败，已保留源文件".into());
    }
    Ok(())
}

pub(super) fn verified_move(
    src: &Path,
    dst: &Path,
    name: &str,
    app: Option<&AppHandle>,
) -> Result<(), String> {
    let original = manifest(src)?;
    let total = original.total();
    let mut copied = 0;
    let mut last = Instant::now();
    emit_move_progress(app, name, 0, total, false);
    let result = (|| {
        if src.is_dir() {
            copy_dir_recursive_with_progress(src, dst, &mut copied, total, name, app, &mut last)?;
        } else {
            copy_file_with_progress(src, dst, &mut copied, total, name, app, &mut last)?;
        }
        verify(src, dst, &original)?;
        // Never recursively delete the source. New files must survive cleanup.
        for (rel, (size, modified)) in original.0.iter().rev() {
            let path = if rel.as_os_str().is_empty() {
                src.to_path_buf()
            } else {
                src.join(rel)
            };
            if let Some(len) = size {
                let meta = checked_metadata(&path)?;
                if meta.len() != *len || meta.modified().ok() != Some(*modified) {
                    return Err(format!("源文件已改变，保留 {}", path.display()));
                }
                fs::remove_file(&path)
            } else {
                fs::remove_dir(&path)
            }
            .map_err(|e| format!("已复制，未能清理 {}，{}", path.display(), e))?;
        }
        Ok(())
    })();
    emit_move_progress(app, name, copied, total, true);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    fn dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "deskbox-transfer-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&dir).unwrap();
        dir
    }

    #[test]
    fn incomplete_or_changing_copy_never_passes() {
        let base = dir();
        let src = base.join("src");
        let dst = base.join("dst");
        fs::create_dir(&src).unwrap();
        fs::create_dir(&dst).unwrap();
        fs::write(src.join("file"), b"original").unwrap();
        let original = manifest(&src).unwrap();
        assert!(verify(&src, &dst, &original).is_err());
        fs::write(dst.join("file"), b"short").unwrap();
        assert!(verify(&src, &dst, &original).is_err());
        fs::write(dst.join("file"), b"original").unwrap();
        assert!(verify(&src, &dst, &original).is_ok());
        fs::write(src.join("extra"), b"new file").unwrap();
        assert!(verify(&src, &dst, &original).is_err());
        assert!(verified_move(&src, &dst, "src", None).is_err());
        assert_eq!(fs::read(src.join("file")).unwrap(), b"original");
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn copy_and_cleanup_nested_tree() {
        let base = dir();
        let src = base.join("src");
        let dst = base.join("dst");
        fs::create_dir_all(src.join("nested/empty")).unwrap();
        fs::write(src.join("nested/item"), b"data").unwrap();
        verified_move(&src, &dst, "src", None).unwrap();
        assert!(!src.exists() && dst.join("nested/empty").exists());
        assert_eq!(fs::read(dst.join("nested/item")).unwrap(), b"data");
        fs::remove_dir_all(base).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn move_between_volume_and_temp_when_available() {
        let base = dir();
        let src = base.join("testfolder");
        fs::create_dir_all(src.join("inner")).unwrap();
        fs::write(src.join("inner/file.txt"), b"cross-drive").unwrap();
        let target = std::env::current_dir()
            .unwrap()
            .join("target")
            .join(base.file_name().unwrap());
        fs::create_dir_all(&target).unwrap();
        let result =
            move_item_to_folder(&src.to_string_lossy(), &target.to_string_lossy()).unwrap();
        assert_eq!(
            fs::read(PathBuf::from(result).join("inner/file.txt")).unwrap(),
            b"cross-drive"
        );
        assert!(!src.exists());
        fs::remove_dir_all(base).unwrap();
        fs::remove_dir_all(target).unwrap();
    }
}
