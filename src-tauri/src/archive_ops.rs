use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File};
use std::io;
use std::os::windows::fs::OpenOptionsExt;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use windows::Win32::Foundation::{FILETIME, SYSTEMTIME};
use windows::Win32::System::Time::{SystemTimeToFileTime, TzSpecificLocalTimeToSystemTime};
use zip::{ExtraField, ZipArchive};

use crate::fs_win32::normalize_dir_path;
use crate::models::{DirListingResult, FileEntry, OpResult, SubfolderEntry, ZipEntryInfo};
use crate::win32_util::{
    decode_zip_name_bytes, filetime_to_unix_ms, is_reserved_win_name, path_occupied, remove_dir_all_force,
    rename_no_replace, to_win32_extended_path_buf, unique_dest_path, unique_temp_token,
};

/// Upper bound on total uncompressed bytes extracted in a single ZIP operation (4 GiB) to mitigate ZIP bombs.
const MAX_EXTRACT_TOTAL_BYTES: u64 = 4 * 1024 * 1024 * 1024;
/// Upper bound on entries extracted at once; millions of empty files are a ZIP bomb, too.
const MAX_EXTRACT_ENTRIES: usize = 500_000;

fn open_zip(zip_path: &Path) -> Result<ZipArchive<File>, String> {
    let file = File::open(to_win32_extended_path_buf(zip_path))
        .map_err(|e| format!("ZIPを開けません ({}): {}", zip_path.display(), e))?;
    ZipArchive::new(file).map_err(|e| format!("ZIP解析エラー: {}", e))
}

/// Entry name with forward slashes and without a leading slash.
fn entry_norm_name<R: io::Read>(entry: &zip::read::ZipFile<'_, R>) -> String {
    entry_decoded_name(entry)
        .replace('\\', "/")
        .trim_start_matches('/')
        .to_string()
}

fn copy_bounded<R: io::Read, W: io::Write>(
    reader: &mut R,
    writer: &mut W,
    extracted_total: &mut u64,
) -> Result<u64, String> {
    let remaining = MAX_EXTRACT_TOTAL_BYTES.saturating_sub(*extracted_total);
    let mut limited = io::Read::take(reader, remaining.saturating_add(1));
    let copied = io::copy(&mut limited, writer).map_err(|e| format!("展開書き込みエラー: {}", e))?;
    if copied > remaining {
        return Err("ZIP 展開サイズが上限（4 GB）を超えたため中止しました".to_string());
    }
    *extracted_total = extracted_total.saturating_add(copied);
    Ok(copied)
}

fn entry_decoded_name<R: io::Read>(entry: &zip::read::ZipFile<'_, R>) -> String {
    decode_zip_name_bytes(entry.name_raw(), entry.name())
}

fn fnv1a_hash_str(parts: &[&str]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for part in parts {
        for &b in part.as_bytes() {
            hash ^= b as u64;
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
        hash ^= 0xff;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

fn zip_stage_root() -> PathBuf {
    std::env::temp_dir().join("SwiftExplorer_zip_stage")
}

/// How long items taken out of an archive stay available after they were last asked for. The
/// clipboard, a drag or another program may still refer to them.
const STAGE_MAX_AGE: Duration = Duration::from_secs(24 * 3600);

/// Removes items taken out of archives that have not been used for a long time.
pub fn cleanup_zip_stage() {
    cleanup_stage(&zip_stage_root());
}

/// Goes by age only: with a limit on their number, a large selection would lose some of its items.
fn cleanup_stage(stage_root: &Path) {
    let Ok(rd) = fs::read_dir(stage_root) else {
        return;
    };
    for entry in rd.flatten() {
        // A time in the future belongs to an item that was handed out just now
        let is_stale = entry
            .metadata()
            .and_then(|m| m.modified())
            .is_ok_and(|t| t.elapsed().is_ok_and(|age| age > STAGE_MAX_AGE));
        if is_stale {
            let _ = remove_dir_all_force(&entry.path());
        }
    }
}

/// Sets when a staging folder was last used, see `STAGE_MAX_AGE`.
fn set_last_used(dir: &Path, time: SystemTime) -> io::Result<()> {
    const FILE_WRITE_ATTRIBUTES: u32 = 0x100;
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000; // needed to open a folder
    fs::OpenOptions::new()
        .access_mode(FILE_WRITE_ATTRIBUTES)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(to_win32_extended_path_buf(dir))?
        .set_modified(time)
}

/// Parses a virtual ZIP path like `"D:\\foo\\bar.zip::sub\\dir"` into `(zip_path, inner_path_slash)`.
/// Returns `None` for normal filesystem paths.
pub fn parse_zip_virtual_path(raw: &str) -> Option<(String, String)> {
    let trimmed = raw.trim();
    let idx = trimmed.find("::")?;
    let zip_part = &trimmed[..idx];
    if zip_part.is_empty() {
        return None;
    }
    if !zip_part.to_ascii_lowercase().ends_with(".zip") {
        return None;
    }
    let inner_raw = &trimmed[idx + 2..];
    let inner = inner_raw
        .replace('\\', "/")
        .trim_matches('/')
        .to_string();
    Some((normalize_dir_path(zip_part), inner))
}

fn format_zip_virtual_path(zip_path: &str, inner_slash: &str) -> String {
    let clean = inner_slash.trim_matches('/').replace('/', "\\");
    if clean.is_empty() {
        format!("{}::", zip_path)
    } else {
        format!("{}::{}", zip_path, clean)
    }
}

/// When the entry was last modified (Unix ms), or `None` if the archive does not tell.
fn entry_modified_ms<R: io::Read>(entry: &zip::read::ZipFile<'_, R>) -> Option<i64> {
    // Many archives carry the exact UTC time in addition to the classic local one
    entry
        .extra_data_fields()
        .filter_map(|field| match field {
            ExtraField::Ntfs(t) => Some(filetime_to_unix_ms(FILETIME {
                dwLowDateTime: t.mtime() as u32,
                dwHighDateTime: (t.mtime() >> 32) as u32,
            })),
            ExtraField::ExtendedTimestamp(t) => t.mod_time().map(|secs| i64::from(secs) * 1000),
        })
        .find(|ms| *ms > 0)
        .or_else(|| zip_datetime_to_unix_ms(entry.last_modified()?))
}

/// ZIP dates are local times without a time zone.
fn zip_datetime_to_unix_ms(dt: zip::DateTime) -> Option<i64> {
    // The very first possible time is what programs write that do not store any
    if dt == zip::DateTime::default() {
        return None;
    }
    let local = SYSTEMTIME {
        wYear: dt.year(),
        wMonth: dt.month().into(),
        wDay: dt.day().into(),
        wHour: dt.hour().into(),
        wMinute: dt.minute().into(),
        wSecond: dt.second().into(),
        ..Default::default()
    };
    let mut utc = SYSTEMTIME::default();
    let mut ft = FILETIME::default();
    unsafe {
        TzSpecificLocalTimeToSystemTime(None, &local, &mut utc).ok()?;
        SystemTimeToFileTime(&utc, &mut ft).ok()?;
    }
    Some(filetime_to_unix_ms(ft))
}

/// Lists direct children (files and synthesized/explicit folders) inside a ZIP archive at `inner_dir`.
pub fn list_zip_directory(zip_path: &str, inner_dir: &str) -> Result<DirListingResult, String> {
    let start = Instant::now();
    let mut archive = open_zip(Path::new(zip_path))?;

    let prefix = if inner_dir.is_empty() {
        String::new()
    } else {
        format!("{}/", inner_dir.trim_matches('/'))
    };

    // Track direct child directories (name -> (total_size, latest_modified_ms))
    let mut dir_map: BTreeMap<String, (u64, i64)> = BTreeMap::new();
    let mut files: Vec<FileEntry> = Vec::new();
    let mut seen_files: HashSet<String> = HashSet::new();

    for i in 0..archive.len() {
        // Raw access: `by_index` fails for encrypted entries and unsupported compression methods,
        // which would make such archives look empty
        let entry = archive
            .by_index_raw(i)
            .map_err(|e| format!("ZIPエントリ読込エラー: {}", e))?;
        let decoded = entry_decoded_name(&entry);
        let norm_name = decoded.replace('\\', "/");
        let trimmed = norm_name.trim_start_matches('/');
        if trimmed.is_empty() {
            continue;
        }
        if !prefix.is_empty() && !trimmed.starts_with(&prefix) {
            continue;
        }
        let rest = &trimmed[prefix.len()..];
        let rest_clean = rest.trim_end_matches('/');
        if rest_clean.is_empty() {
            continue;
        }

        let mod_ms = entry_modified_ms(&entry).unwrap_or(0);

        if let Some(slash_pos) = rest_clean.find('/') {
            // Nested entry inside a direct child folder
            let child_dir = &rest_clean[..slash_pos];
            if !child_dir.is_empty() {
                let acc = dir_map.entry(child_dir.to_string()).or_insert((0, 0));
                if !entry.is_dir() {
                    acc.0 = acc.0.saturating_add(entry.size());
                }
                if mod_ms > acc.1 {
                    acc.1 = mod_ms;
                }
            }
        } else if entry.is_dir() || norm_name.ends_with('/') {
            // Explicit direct child directory
            let acc = dir_map.entry(rest_clean.to_string()).or_insert((0, 0));
            if mod_ms > acc.1 {
                acc.1 = mod_ms;
            }
        } else {
            // Direct child file
            let lower_key = rest_clean.to_ascii_lowercase();
            if !seen_files.insert(lower_key) {
                continue;
            }
            let ext = Path::new(rest_clean)
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_ascii_lowercase())
                .unwrap_or_default();
            let child_inner = format!("{}{}", prefix, rest_clean);
            files.push(FileEntry {
                name: rest_clean.to_string(),
                path: format_zip_virtual_path(zip_path, &child_inner),
                is_dir: false,
                is_hidden: false,
                is_system: false,
                is_symlink: false,
                is_cloud_only: false,
                size: entry.size(),
                modified_ms: mod_ms,
                created_ms: mod_ms,
                extension: ext,
            });
        }
    }

    let mut entries = Vec::with_capacity(dir_map.len() + files.len());
    for (dir_name, (total_size, mod_ms)) in dir_map {
        let child_inner = format!("{}{}", prefix, dir_name);
        entries.push(FileEntry {
            name: dir_name,
            path: format_zip_virtual_path(zip_path, &child_inner),
            is_dir: true,
            is_hidden: false,
            is_system: false,
            is_symlink: false,
            is_cloud_only: false,
            size: total_size,
            modified_ms: mod_ms,
            created_ms: mod_ms,
            extension: String::new(),
        });
    }
    entries.extend(files);

    let parent = if inner_dir.is_empty() {
        Path::new(zip_path)
            .parent()
            .map(|p| normalize_dir_path(&p.to_string_lossy()))
    } else if let Some(last_slash) = inner_dir.rfind('/') {
        Some(format_zip_virtual_path(zip_path, &inner_dir[..last_slash]))
    } else {
        Some(format_zip_virtual_path(zip_path, ""))
    };

    Ok(DirListingResult {
        path: format_zip_virtual_path(zip_path, inner_dir),
        parent,
        entries,
        elapsed_ms: start.elapsed().as_secs_f64() * 1000.0,
    })
}

pub fn list_zip_subfolders(zip_path: &str, inner_dir: &str) -> Result<Vec<SubfolderEntry>, String> {
    let listing = list_zip_directory(zip_path, inner_dir)?;
    let mut dirs: Vec<SubfolderEntry> = listing
        .entries
        .into_iter()
        .filter(|e| e.is_dir)
        .map(|e| SubfolderEntry {
            name: e.name,
            path: e.path,
        })
        .collect();
    dirs.sort_by_key(|a| a.name.to_lowercase());
    Ok(dirs)
}

pub fn list_zip_entries(zip_path: &str) -> Result<Vec<ZipEntryInfo>, String> {
    let mut archive = open_zip(Path::new(zip_path))?;

    let mut entries = Vec::with_capacity(archive.len().min(5000));
    for i in 0..archive.len() {
        let entry = archive
            .by_index_raw(i)
            .map_err(|e| format!("ZIPエントリ読込エラー: {}", e))?;
        let modified = entry
            .last_modified()
            .map(|dt| {
                format!(
                    "{:04}/{:02}/{:02} {:02}:{:02}",
                    dt.year(),
                    dt.month(),
                    dt.day(),
                    dt.hour(),
                    dt.minute()
                )
            })
            .unwrap_or_default();
        entries.push(ZipEntryInfo {
            name: entry_decoded_name(&entry),
            is_dir: entry.is_dir(),
            size: entry.size(),
            compressed_size: entry.compressed_size(),
            modified,
        });
    }
    Ok(entries)
}

fn safe_join(dest_root: &Path, entry_name: &str) -> Option<PathBuf> {
    let normalized = entry_name.replace('\\', "/");
    let rel = Path::new(&normalized);
    let mut out = dest_root.to_path_buf();
    let mut has_component = false;
    for comp in rel.components() {
        match comp {
            Component::Normal(p) => {
                let s = p.to_string_lossy();
                // Device names would write to a device; `:` addresses drives and alternate streams;
                // Win32 strips trailing dots / spaces, which could alias another entry
                if is_reserved_win_name(&s)
                    || s.ends_with(['.', ' '])
                    || s.chars().any(|c| {
                        (c as u32) < 0x20 || matches!(c, ':' | '<' | '>' | '"' | '|' | '?' | '*')
                    })
                {
                    return None;
                }
                out.push(p);
                has_component = true;
            }
            Component::CurDir => {}
            _ => return None,
        }
    }
    if has_component {
        Some(out)
    } else {
        None
    }
}

fn unique_dest_name(dest_dir: &Path, name: &str) -> PathBuf {
    unique_dest_path(dest_dir, std::ffi::OsStr::new(name))
}

fn describe_entry_error(name: &str, e: zip::result::ZipError) -> String {
    match e {
        zip::result::ZipError::UnsupportedArchive(zip::result::ZipError::PASSWORD_REQUIRED) => {
            format!("パスワード付きの ZIP エントリは展開できません: {}", name)
        }
        other => format!("ZIPエントリエラー ({}): {}", name, other),
    }
}

/// Creates a file that did not exist before; if `wanted` is taken, under a free name next to it.
fn create_file_unique(wanted: &Path) -> io::Result<(File, PathBuf)> {
    let free_name = |wanted: &Path| match (wanted.parent(), wanted.file_name()) {
        (Some(parent), Some(name)) => unique_dest_path(parent, name),
        _ => wanted.to_path_buf(),
    };
    let mut path = free_name(wanted);
    for _ in 0..5 {
        match File::create_new(to_win32_extended_path_buf(&path)) {
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => path = free_name(wanted),
            other => return other.map(|file| (file, path)),
        }
    }
    Err(io::ErrorKind::AlreadyExists.into())
}

/// Creates a folder that did not exist before; if `wanted` is taken, under a free name next to it.
fn create_folder_unique(wanted: &Path) -> io::Result<PathBuf> {
    let (Some(parent), Some(name)) = (wanted.parent(), wanted.file_name()) else {
        return Err(io::ErrorKind::InvalidInput.into());
    };
    fs::create_dir_all(to_win32_extended_path_buf(parent))?;
    for _ in 0..5 {
        let path = unique_dest_path(parent, name);
        match fs::create_dir(to_win32_extended_path_buf(&path)) {
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            other => return other.map(|()| path),
        }
    }
    Err(io::ErrorKind::AlreadyExists.into())
}

/// Bookkeeping shared by all entries of one extraction.
#[derive(Default)]
struct ExtractProgress {
    bytes: u64,
    entries: usize,
    files: usize,
    /// Entries whose names cannot be created safely on Windows
    skipped: usize,
    /// Items stored under another name because theirs was taken
    renamed: usize,
}

impl ExtractProgress {
    /// Extracts entry `index` to `out_path`, or next to it if that name is taken: existing files
    /// are never touched. Returns the path used. A partially written file is removed again.
    fn extract_entry(
        &mut self,
        archive: &mut ZipArchive<File>,
        index: usize,
        out_path: &Path,
    ) -> Result<PathBuf, String> {
        self.entries += 1;
        if self.entries > MAX_EXTRACT_ENTRIES {
            return Err(format!(
                "ZIP のエントリ数が上限（{} 件）を超えたため中止しました",
                MAX_EXTRACT_ENTRIES
            ));
        }
        let name = out_path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        let mut entry = archive
            .by_index(index)
            .map_err(|e| describe_entry_error(&name, e))?;
        if entry.is_dir() || entry_decoded_name(&entry).ends_with(['/', '\\']) {
            return fs::create_dir_all(to_win32_extended_path_buf(out_path))
                .map(|()| out_path.to_path_buf())
                .map_err(|e| format!("フォルダ作成エラー ({}): {}", name, e));
        }
        if let Some(parent) = out_path.parent() {
            fs::create_dir_all(to_win32_extended_path_buf(parent))
                .map_err(|e| format!("親フォルダ作成エラー: {}", e))?;
        }
        let (mut out, used_path) = create_file_unique(out_path)
            .map_err(|e| format!("展開ファイル作成エラー ({}): {}", name, e))?;
        if let Err(e) = copy_bounded(&mut entry, &mut out, &mut self.bytes) {
            drop(out);
            let _ = fs::remove_file(to_win32_extended_path_buf(&used_path));
            return Err(format!("{} ({})", e, name));
        }
        if let Some(ms) = entry_modified_ms(&entry).and_then(|ms| u64::try_from(ms).ok()) {
            let _ = out.set_modified(UNIX_EPOCH + Duration::from_millis(ms));
        }
        self.files += 1;
        if used_path != out_path {
            self.renamed += 1;
        }
        Ok(used_path)
    }

    fn notes(&self) -> String {
        let mut notes = String::new();
        if self.renamed > 0 {
            notes.push_str(&format!("、同名の {} 件は別名で保存", self.renamed));
        }
        if self.skipped > 0 {
            notes.push_str(&format!("、使用できない名前の {} 件をスキップ", self.skipped));
        }
        notes
    }
}

/// Extracts specific virtual ZIP paths (files or folders inside ZIP) directly into `dest_dir`.
pub fn extract_zip_items_to_dir(
    virtual_paths: Vec<String>,
    dest_dir: &str,
    unique_if_exists: bool,
) -> Result<OpResult, String> {
    if virtual_paths.is_empty() {
        return Ok(OpResult {
            ok: true,
            message: "対象がありません".to_string(),
            affected: vec![],
            pairs: vec![],
            had_overwrite: false,
        });
    }
    let dest_root = Path::new(dest_dir);
    fs::create_dir_all(to_win32_extended_path_buf(dest_root))
        .map_err(|e| format!("展開先フォルダ作成エラー: {}", e))?;

    // Group virtual paths by source ZIP file
    let mut by_zip: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for vp in &virtual_paths {
        if let Some((zp, inner)) = parse_zip_virtual_path(vp) {
            by_zip.entry(zp).or_default().push(inner);
        }
    }

    let mut top_affected = Vec::new();
    let mut progress = ExtractProgress::default();

    for (zip_path, targets) in by_zip {
        let mut archive = open_zip(Path::new(&zip_path))?;
        let names: Vec<String> = (0..archive.len())
            .map(|i| {
                archive
                    .by_index_raw(i)
                    .map(|entry| entry_norm_name(&entry))
                    .map_err(|e| format!("ZIPエントリ読込エラー: {}", e))
            })
            .collect::<Result<_, _>>()?;

        for target in targets {
            let target_clean = target.trim_matches('/');
            if target_clean.is_empty() {
                continue;
            }
            let base_name = target_clean.rsplit('/').next().unwrap_or(target_clean);
            let direct = safe_join(dest_root, base_name).ok_or_else(|| {
                format!("不正な ZIP エントリ名のため展開を拒否しました: {}", base_name)
            })?;
            let out_path = if unique_if_exists {
                unique_dest_name(dest_root, base_name)
            } else {
                direct
            };

            if let Some(index) = names.iter().position(|n| n == target_clean) {
                let used_path = progress.extract_entry(&mut archive, index, &out_path)?;
                top_affected.push(used_path.to_string_lossy().to_string());
                continue;
            }

            let target_prefix = format!("{}/", target_clean);
            if !names.iter().any(|n| n.starts_with(&target_prefix)) {
                return Err(format!("ZIP 内に見つかりませんでした: {}", target_clean));
            }
            fs::create_dir_all(to_win32_extended_path_buf(&out_path))
                .map_err(|e| format!("フォルダ作成エラー: {}", e))?;
            for (index, name) in names.iter().enumerate() {
                let Some(rel) = name.strip_prefix(&target_prefix) else {
                    continue;
                };
                if rel.is_empty() {
                    continue;
                }
                match safe_join(&out_path, rel) {
                    Some(path) => {
                        progress.extract_entry(&mut archive, index, &path)?;
                    }
                    None => progress.skipped += 1,
                }
            }
            top_affected.push(out_path.to_string_lossy().to_string());
        }
    }

    Ok(OpResult {
        ok: true,
        message: format!(
            "ZIP から {} 件をコピーしました（{} ファイル{}）",
            top_affected.len(),
            progress.files,
            progress.notes()
        ),
        affected: top_affected,
        pairs: vec![],
        had_overwrite: false,
    })
}

/// Extracts virtual ZIP items into a deterministic cached staging folder and returns their real paths.
/// Reuses already extracted items for the same (zipPath, zipMtime, zipSize, innerPath) to prevent
/// disk leaks. Items are extracted elsewhere first and published with one rename, so an aborted or
/// concurrent extraction can never leave a partial item in the cache.
pub fn extract_zip_items_to_temp(virtual_paths: Vec<String>) -> Result<Vec<String>, String> {
    extract_zip_items_to_stage(&zip_stage_root(), virtual_paths)
}

fn extract_zip_items_to_stage(
    stage_root: &Path,
    virtual_paths: Vec<String>,
) -> Result<Vec<String>, String> {
    // Never afterwards: that could remove what is about to be returned
    cleanup_stage(stage_root);
    let mut results = Vec::with_capacity(virtual_paths.len());

    for vp in virtual_paths {
        let Some((zip_path, inner)) = parse_zip_virtual_path(&vp) else {
            continue;
        };
        let (zip_mtime, zip_size) = fs::metadata(to_win32_extended_path_buf(Path::new(&zip_path)))
            .map(|m| {
                let mtime = m
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_millis())
                    .unwrap_or(0);
                (mtime.to_string(), m.len().to_string())
            })
            .map_err(|e| format!("ZIPを開けません ({}): {}", zip_path, e))?;
        let hash = fnv1a_hash_str(&[&zip_path.to_lowercase(), &zip_mtime, &zip_size, &inner]);
        let item_dir = stage_root.join(format!("c_{:016x}", hash));
        let base_name = inner.rsplit('/').next().unwrap_or("");
        // Also rejects `..`, which would otherwise resolve to the staging root itself
        let expected = safe_join(&item_dir, base_name)
            .ok_or_else(|| format!("不正な ZIP 内パスです: {}", inner))?;
        let _ = set_last_used(&item_dir, SystemTime::now()); // fails if it does not exist yet
        if path_occupied(&expected) {
            results.push(expected.to_string_lossy().to_string());
            continue;
        }

        let partial = stage_root.join(format!("p_{}", unique_temp_token()));
        let published = extract_zip_items_to_dir(vec![vp], &partial.to_string_lossy(), false)
            .and_then(|_| {
                if rename_no_replace(&partial, &item_dir).is_ok() {
                    return Ok(());
                }
                if path_occupied(&expected) {
                    return Ok(()); // a parallel request published the same item first
                }
                let _ = remove_dir_all_force(&item_dir); // emptied by the user
                rename_no_replace(&partial, &item_dir)
                    .map_err(|e| format!("一時フォルダの準備に失敗しました: {}", e))
            });
        let _ = remove_dir_all_force(&partial);
        published?;
        results.push(expected.to_string_lossy().to_string());
    }
    Ok(results)
}

/// Extracts a whole archive: into a new folder named like `dest_dir`, or directly into `dest_dir`.
/// Existing items are never replaced; whatever would collide with them gets a free name.
pub fn extract_zip(
    zip_path: &str,
    dest_dir: &str,
    into_new_folder: bool,
) -> Result<OpResult, String> {
    let mut archive = open_zip(Path::new(zip_path))?;
    let dest_root = &if into_new_folder {
        create_folder_unique(Path::new(dest_dir))
    } else {
        fs::create_dir_all(to_win32_extended_path_buf(Path::new(dest_dir)))
            .map(|()| PathBuf::from(dest_dir))
    }
    .map_err(|e| format!("展開先フォルダ作成エラー: {}", e))?;

    let mut affected = Vec::new();
    let mut progress = ExtractProgress::default();
    // Where each top-level item of the archive goes. An occupied name is replaced once for the
    // whole item, so a folder stays together instead of mixing with an existing one.
    let mut top_paths: HashMap<String, PathBuf> = HashMap::new();

    for i in 0..archive.len() {
        let decoded = archive
            .by_index_raw(i)
            .map(|entry| entry_decoded_name(&entry))
            .map_err(|e| format!("ZIPエントリエラー: {}", e))?;
        let joined = safe_join(dest_root, &decoded);
        let mut parts = joined
            .as_deref()
            .and_then(|p| p.strip_prefix(dest_root).ok())
            .map(|rel| rel.components())
            .into_iter()
            .flatten();
        let Some(top_name) = parts.next() else {
            progress.skipped += 1;
            continue;
        };
        let top_name = top_name.as_os_str();
        let top_path = top_paths
            .entry(top_name.to_string_lossy().to_lowercase())
            .or_insert_with(|| {
                let path = unique_dest_path(dest_root, top_name);
                if path.file_name() != Some(top_name) {
                    progress.renamed += 1;
                }
                path
            });
        let out_path = parts.fold(top_path.clone(), |path, part| path.join(part));

        let files_before = progress.files;
        let used_path = progress.extract_entry(&mut archive, i, &out_path)?;
        if progress.files > files_before && affected.len() < 100 {
            affected.push(used_path.to_string_lossy().to_string());
        }
    }

    let folder_name = dest_root
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| dest_dir.to_string());
    Ok(OpResult {
        ok: true,
        message: format!(
            "ZIPを「{}」に展開しました（{} ファイル{}）",
            folder_name,
            progress.files,
            progress.notes()
        ),
        affected,
        pairs: vec![],
        had_overwrite: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::{SimpleFileOptions, ZipWriter};

    #[test]
    fn an_archive_can_be_browsed_and_copied_out_of() {
        let base = temp_base("zip_browse");
        let zip_file = base.join("archive.zip");
        write_zip(
            &zip_file,
            &[("src/hello.txt", "hello world"), ("src/nested/data.json", "{\"ok\":true}")],
        );
        let zip_str = zip_file.to_string_lossy().to_string();

        // Virtual path parsing
        assert_eq!(
            parse_zip_virtual_path(&format!("{}::src\\nested", zip_str)),
            Some((zip_str.clone(), "src/nested".to_string()))
        );
        assert_eq!(parse_zip_virtual_path("D:\\normal\\folder"), None);

        // Browse root & subfolder
        let root = list_zip_directory(&zip_str, "").unwrap().entries;
        assert_eq!(root.len(), 1);
        assert!(root[0].is_dir && root[0].name == "src");
        let src = list_zip_directory(&zip_str, "src").unwrap().entries;
        assert!(src.iter().any(|e| e.name == "hello.txt" && !e.is_dir));
        assert!(src.iter().any(|e| e.name == "nested" && e.is_dir));
        assert_eq!(list_zip_entries(&zip_str).unwrap().len(), 2);

        // Copy single file & subfolder out of ZIP
        let out = base.join("copied_out");
        let items = ["src\\hello.txt", "src\\nested"].map(|n| format!("{}::{}", zip_str, n));
        let res =
            extract_zip_items_to_dir(items.to_vec(), &out.to_string_lossy(), true).unwrap();
        assert_eq!(res.affected.len(), 2);
        assert_eq!(fs::read_to_string(out.join("hello.txt")).unwrap(), "hello world");
        assert_eq!(
            fs::read_to_string(out.join("nested").join("data.json")).unwrap(),
            "{\"ok\":true}"
        );
        remove_dir_all_force(&base).unwrap();
    }

    #[test]
    fn unsafe_entry_names_are_rejected() {
        let base = temp_base("zip_names");
        for name in [
            "../escape.txt",
            "sub/../../escape.txt",
            "C:evil.txt",
            "\\abs\\file.txt",
            "sub/NUL.txt",
            "trail.",
            "a?b",
        ] {
            assert!(safe_join(&base, name).is_none(), "{}", name);
        }
        assert!(safe_join(&base, "safe/nested.txt").is_some());

        let zip = base.join("a.zip");
        write_zip(&zip, &[("a.txt", "a")]);
        assert!(extract_zip_items_to_stage(&base, vec![format!("{}::..", zip.display())]).is_err());
        remove_dir_all_force(&base).unwrap();
    }

    fn temp_base(label: &str) -> PathBuf {
        let base = std::env::temp_dir().join(format!("swift_{}_{}", label, unique_temp_token()));
        fs::create_dir_all(&base).unwrap();
        base
    }

    fn write_zip(path: &Path, entries: &[(&str, &str)]) {
        let mut writer = ZipWriter::new(File::create(path).unwrap());
        for (name, content) in entries {
            writer.start_file(*name, SimpleFileOptions::default()).unwrap();
            writer.write_all(content.as_bytes()).unwrap();
        }
        writer.finish().unwrap();
    }

    fn set_unused_for(item: &str, hours: u64) {
        let time = SystemTime::now() - Duration::from_secs(hours * 3600);
        set_last_used(Path::new(item).parent().unwrap(), time).unwrap();
    }

    #[test]
    fn every_item_of_a_large_selection_stays_available() {
        let base = temp_base("zip_stage");
        let (stage, zip) = (base.join("stage"), base.join("a.zip"));
        let names: Vec<String> = (0..60).map(|i| format!("f{i}.txt")).collect();
        write_zip(&zip, &names.iter().map(|n| (n.as_str(), "x")).collect::<Vec<_>>());
        let take = |names: &[String]| {
            let items = names.iter().map(|n| format!("{}::{}", zip.display(), n)).collect();
            extract_zip_items_to_stage(&stage, items).unwrap()
        };

        let all = take(&names);
        assert_eq!(all.len(), 60);
        assert!(all.iter().all(|p| Path::new(p).is_file()));

        // Hours later one of them is used again, which must not cost the others
        for p in &all {
            set_unused_for(p, 3);
        }
        let mixed = [names[0].clone(), "f1.txt".to_string()];
        take(&mixed);
        write_zip(&base.join("b.zip"), &[("new.txt", "x")]);
        let new = format!("{}::new.txt", base.join("b.zip").display());
        extract_zip_items_to_stage(&stage, vec![new.clone()]).unwrap();
        assert!(all.iter().all(|p| Path::new(p).is_file()));

        // Unused for days: removed, except for what has been used in between
        for p in &all {
            set_unused_for(p, 20);
        }
        take(&mixed);
        for p in &all[2..] {
            set_unused_for(p, 48);
        }
        extract_zip_items_to_stage(&stage, vec![new]).unwrap();
        let left = all.iter().filter(|p| Path::new(p).exists()).count();
        assert_eq!(left, 2);
        remove_dir_all_force(&base).unwrap();
    }

    #[test]
    fn extracted_files_keep_their_modification_time() {
        use windows::Win32::System::Time::{FileTimeToSystemTime, SystemTimeToTzSpecificLocalTime};
        let base = temp_base("zip_time");
        let zip = base.join("t.zip");
        let mut writer = ZipWriter::new(File::create(&zip).unwrap());
        let options = SimpleFileOptions::default();
        let local = zip::DateTime::from_date_and_time(2020, 6, 15, 12, 34, 56).unwrap();
        let exact_secs: u32 = 1_500_000_001;

        writer.start_file("local.txt", options.last_modified_time(local)).unwrap();
        writer.write_all(b"x").unwrap();
        let mut exact = zip::write::FullFileOptions::default().last_modified_time(local);
        let field = [&[1u8][..], &exact_secs.to_le_bytes()].concat();
        exact.add_extra_data(0x5455, field.into(), false).unwrap();
        writer.start_file("exact.txt", exact).unwrap();
        writer.start_file("unknown.txt", options.last_modified_time(Default::default())).unwrap();
        writer.finish().unwrap();

        let started = SystemTime::now() - Duration::from_secs(5);
        let zip = zip.to_string_lossy().to_string();
        let out = base.join("out");
        extract_zip(&zip, &out.to_string_lossy(), true).unwrap();
        let mtime = |name: &str| fs::metadata(out.join(name)).unwrap().modified().unwrap();
        let ms = |t: SystemTime| t.duration_since(UNIX_EPOCH).unwrap().as_millis() as i64;

        // The clock shows the same as in the archive
        let ticks = ms(mtime("local.txt")) as u64 * 10_000 + 116_444_736_000_000_000;
        let ft = FILETIME { dwLowDateTime: ticks as u32, dwHighDateTime: (ticks >> 32) as u32 };
        let (mut utc, mut shown) = (SYSTEMTIME::default(), SYSTEMTIME::default());
        unsafe {
            FileTimeToSystemTime(&ft, &mut utc).unwrap();
            SystemTimeToTzSpecificLocalTime(None, &utc, &mut shown).unwrap();
        }
        assert_eq!((shown.wYear, shown.wMonth, shown.wDay), (2020, 6, 15));
        assert_eq!((shown.wHour, shown.wMinute, shown.wSecond), (12, 34, 56));

        assert_eq!(ms(mtime("exact.txt")), i64::from(exact_secs) * 1000);
        assert!(mtime("unknown.txt") >= started, "no date from 1980");

        // Browsing the archive shows the times the files will have
        for entry in list_zip_directory(&zip, "").unwrap().entries {
            let expected = if entry.name == "unknown.txt" { 0 } else { ms(mtime(&entry.name)) };
            assert_eq!(entry.modified_ms, expected, "{}", entry.name);
        }

        // Copying single items out works the same way
        let copy = extract_zip_items_to_dir(
            vec![format!("{zip}::local.txt")],
            &base.join("copy").to_string_lossy(),
            true,
        );
        let copied = fs::metadata(&copy.unwrap().affected[0]).unwrap().modified().unwrap();
        assert_eq!(copied, mtime("local.txt"));
        remove_dir_all_force(&base).unwrap();
    }

    #[test]
    fn extracting_never_replaces_existing_files() {
        let base = temp_base("zip_extract");
        let zip = base.join("project.zip");
        write_zip(
            &zip,
            &[("a.txt", "zip"), ("src/m.txt", "zip"), ("src/n.txt", "zip"), ("A.TXT", "other")],
        );
        let project = base.join("project");
        fs::create_dir_all(project.join("src")).unwrap();
        fs::write(project.join("a.txt"), "edited").unwrap();
        fs::write(project.join("src").join("m.txt"), "edited").unwrap();
        let read = |p: PathBuf| fs::read_to_string(p).unwrap();
        let (zip_s, project_s) = (zip.to_string_lossy(), project.to_string_lossy());

        // As a new folder: the existing one is left alone altogether
        let res = extract_zip(&zip_s, &project_s, true).unwrap();
        assert!(res.message.contains("project - コピー"), "{}", res.message);
        assert_eq!(fs::read_dir(&project).unwrap().count(), 2);
        assert_eq!(read(project.join("a.txt")), "edited");
        let fresh = base.join("project - コピー");
        assert_eq!(read(fresh.join("a.txt")), "zip");
        assert_eq!(read(fresh.join("a - コピー.TXT")), "other", "names differing only in case");
        assert_eq!(read(fresh.join("src").join("m.txt")), "zip");

        // Into an existing folder: clashing items get another name as a whole
        extract_zip(&zip_s, &project_s, false).unwrap();
        assert_eq!(read(project.join("a.txt")), "edited");
        assert_eq!(read(project.join("src").join("m.txt")), "edited");
        assert!(!project.join("src").join("n.txt").exists());
        assert_eq!(read(project.join("a - コピー.txt")), "zip");
        assert_eq!(read(project.join("src - コピー").join("n.txt")), "zip");
        remove_dir_all_force(&base).unwrap();
    }

    #[test]
    fn a_broken_entry_does_not_delete_the_existing_file() {
        let base = temp_base("zip_broken");
        let zip = base.join("b.zip");
        write_zip(&zip, &[("a.txt", "PAYLOAD-PAYLOAD")]);
        // Damage the compressed data; name and directory stay intact
        let mut bytes = fs::read(&zip).unwrap();
        let data = 30 + "a.txt".len();
        bytes[data..data + 6].fill(0xFF);
        fs::write(&zip, bytes).unwrap();
        let out = base.join("out");
        fs::create_dir_all(&out).unwrap();
        fs::write(out.join("a.txt"), "edited").unwrap();

        assert!(extract_zip(&zip.to_string_lossy(), &out.to_string_lossy(), false).is_err());
        assert_eq!(fs::read_to_string(out.join("a.txt")).unwrap(), "edited");
        assert_eq!(fs::read_dir(&out).unwrap().count(), 1, "no partial file left behind");
        remove_dir_all_force(&base).unwrap();
    }
}
