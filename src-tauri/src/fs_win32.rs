use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

use rayon::prelude::*;
use windows::core::PCWSTR;
use windows::Win32::Foundation::{FILETIME, HANDLE, INVALID_HANDLE_VALUE};
use windows::Win32::Storage::FileSystem::{
    FindClose, FindFirstFileExW, FindNextFileW, FindExInfoBasic, FindExSearchNameMatch,
    GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives, GetVolumeInformationW,
    FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_OFFLINE,
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_SYSTEM, FIND_FIRST_EX_LARGE_FETCH,
    WIN32_FIND_DATAW,
};

use crate::models::{DirListingResult, DriveInfo, FileEntry, QuickAccessItem, SubfolderEntry};

const FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS: u32 = 0x0040_0000;
const FILE_ATTRIBUTE_RECALL_ON_OPEN: u32 = 0x0004_0000;

/// Convert a Windows FILETIME (100-ns intervals since 1601-01-01) to Unix epoch milliseconds.
#[inline]
fn filetime_to_unix_ms(ft: FILETIME) -> i64 {
    let ticks = ((ft.dwHighDateTime as u64) << 32) | (ft.dwLowDateTime as u64);
    const EPOCH_DIFF_TICKS: u64 = 116_444_736_000_000_000;
    if ticks <= EPOCH_DIFF_TICKS {
        return 0;
    }
    ((ticks - EPOCH_DIFF_TICKS) / 10_000) as i64
}

#[inline]
fn to_wide_null(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}

#[inline]
fn wide_buf_to_string(buf: &[u16]) -> String {
    let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..len])
}

pub fn normalize_dir_path(raw: &str) -> String {
    let trimmed = raw.trim().replace('/', "\\");
    if trimmed.is_empty() {
        return "C:\\".to_string();
    }
    // Handle bare drive letter like "C:" -> "C:\"
    if trimmed.len() == 2 && trimmed.as_bytes()[1] == b':' {
        return format!("{}\\", trimmed.to_uppercase());
    }
    // Preserve drive root "C:\"
    if trimmed.len() == 3 && trimmed.as_bytes()[1] == b':' && trimmed.as_bytes()[2] == b'\\' {
        return trimmed.to_uppercase();
    }
    // Strip trailing backslashes for non-root paths
    let stripped = trimmed.trim_end_matches('\\');
    if stripped.len() == 2 && stripped.as_bytes()[1] == b':' {
        return format!("{}\\", stripped.to_uppercase());
    }
    stripped.to_string()
}

fn make_search_pattern(dir: &str) -> Vec<u16> {
    let mut pattern = String::with_capacity(dir.len() + 6);
    if !dir.starts_with("\\\\?\\") && !dir.starts_with("\\\\") && dir.len() > 240 {
        pattern.push_str("\\\\?\\");
    }
    pattern.push_str(dir);
    if !pattern.ends_with('\\') {
        pattern.push('\\');
    }
    pattern.push('*');
    to_wide_null(&pattern)
}

fn join_child_path(dir: &str, name: &str) -> String {
    let mut full = String::with_capacity(dir.len() + 1 + name.len());
    full.push_str(dir);
    if !dir.ends_with('\\') {
        full.push('\\');
    }
    full.push_str(name);
    full
}

/// Ultra-fast directory enumeration via Win32 FindFirstFileExW (FindExInfoBasic + LARGE_FETCH).
pub fn list_directory_fast(raw_path: &str, show_hidden: bool) -> Result<DirListingResult, String> {
    let start = Instant::now();
    let norm_path = normalize_dir_path(raw_path);
    let search_wide = make_search_pattern(&norm_path);

    let mut find_data = WIN32_FIND_DATAW::default();
    let handle: HANDLE = unsafe {
        FindFirstFileExW(
            PCWSTR(search_wide.as_ptr()),
            FindExInfoBasic,
            (&mut find_data as *mut WIN32_FIND_DATAW).cast(),
            FindExSearchNameMatch,
            None,
            FIND_FIRST_EX_LARGE_FETCH,
        )
    }
    .map_err(|e| format!("フォルダを開けません ({}): {}", norm_path, e))?;

    if handle == INVALID_HANDLE_VALUE {
        return Err(format!("フォルダを開けません: {}", norm_path));
    }

    let mut entries = Vec::with_capacity(128);

    loop {
        let name = wide_buf_to_string(&find_data.cFileName);
        if name != "." && name != ".." {
            let attrs = find_data.dwFileAttributes;
            let is_hidden = (attrs & FILE_ATTRIBUTE_HIDDEN.0) != 0;
            let is_system = (attrs & FILE_ATTRIBUTE_SYSTEM.0) != 0;

            if show_hidden || (!is_hidden && !is_system) {
                let is_dir = (attrs & FILE_ATTRIBUTE_DIRECTORY.0) != 0;
                let is_symlink = (attrs & FILE_ATTRIBUTE_REPARSE_POINT.0) != 0;
                let is_cloud_only = (attrs
                    & (FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS
                        | FILE_ATTRIBUTE_RECALL_ON_OPEN
                        | FILE_ATTRIBUTE_OFFLINE.0))
                    != 0;
                let size = if is_dir {
                    0
                } else {
                    ((find_data.nFileSizeHigh as u64) << 32) | (find_data.nFileSizeLow as u64)
                };
                let extension = if is_dir {
                    String::new()
                } else {
                    Path::new(&name)
                        .extension()
                        .and_then(|e| e.to_str())
                        .map(|e| e.to_ascii_lowercase())
                        .unwrap_or_default()
                };

                entries.push(FileEntry {
                    path: join_child_path(&norm_path, &name),
                    name,
                    is_dir,
                    is_hidden,
                    is_system,
                    is_symlink,
                    is_cloud_only,
                    size,
                    modified_ms: filetime_to_unix_ms(find_data.ftLastWriteTime),
                    created_ms: filetime_to_unix_ms(find_data.ftCreationTime),
                    extension,
                });
            }
        }

        let next_ok = unsafe { FindNextFileW(handle, &mut find_data) }.is_ok();
        if !next_ok {
            break;
        }
    }

    unsafe {
        let _ = FindClose(handle);
    }

    let parent = PathBuf::from(&norm_path)
        .parent()
        .map(|p| normalize_dir_path(&p.to_string_lossy()))
        .filter(|p| !p.eq_ignore_ascii_case(&norm_path));

    Ok(DirListingResult {
        path: norm_path,
        parent,
        entries,
        elapsed_ms: start.elapsed().as_secs_f64() * 1000.0,
    })
}

/// Blazing-fast parallel folder size calculation using Win32 FindFirstFileExW + Rayon.
/// Never follows symlinks/junctions and never reads file contents (safe for OneDrive placeholders).
pub fn calculate_folder_size_fast(root: &str, cancel: &AtomicBool) -> (u64, u64, u64) {
    if cancel.load(Ordering::Relaxed) {
        return (0, 0, 0);
    }
    walk_dir_size_recursive(&normalize_dir_path(root), cancel, 0)
}

fn walk_dir_size_recursive(dir: &str, cancel: &AtomicBool, depth: u32) -> (u64, u64, u64) {
    if cancel.load(Ordering::Relaxed) || depth > 64 {
        return (0, 0, 0);
    }

    let search_wide = make_search_pattern(dir);
    let mut find_data = WIN32_FIND_DATAW::default();
    let handle = match unsafe {
        FindFirstFileExW(
            PCWSTR(search_wide.as_ptr()),
            FindExInfoBasic,
            (&mut find_data as *mut WIN32_FIND_DATAW).cast(),
            FindExSearchNameMatch,
            None,
            FIND_FIRST_EX_LARGE_FETCH,
        )
    } {
        Ok(h) if h != INVALID_HANDLE_VALUE => h,
        _ => return (0, 0, 0),
    };

    let mut total_size: u64 = 0;
    let mut file_count: u64 = 0;
    let mut dir_count: u64 = 0;
    let mut subdirs: Vec<String> = Vec::new();
    let mut iter_count: u32 = 0;

    loop {
        iter_count = iter_count.wrapping_add(1);
        if (iter_count & 0xFF) == 0 && cancel.load(Ordering::Relaxed) {
            unsafe {
                let _ = FindClose(handle);
            }
            return (total_size, file_count, dir_count);
        }

        let name = wide_buf_to_string(&find_data.cFileName);
        if name != "." && name != ".." {
            let attrs = find_data.dwFileAttributes;
            let is_dir = (attrs & FILE_ATTRIBUTE_DIRECTORY.0) != 0;
            let is_reparse = (attrs & FILE_ATTRIBUTE_REPARSE_POINT.0) != 0;

            if is_dir {
                dir_count += 1;
                // Skip symlinks and junctions to avoid infinite cycles and double counting
                if !is_reparse {
                    subdirs.push(join_child_path(dir, &name));
                }
            } else {
                file_count += 1;
                let fsize =
                    ((find_data.nFileSizeHigh as u64) << 32) | (find_data.nFileSizeLow as u64);
                total_size = total_size.saturating_add(fsize);
            }
        }

        if unsafe { FindNextFileW(handle, &mut find_data) }.is_err() {
            break;
        }
    }

    unsafe {
        let _ = FindClose(handle);
    }

    if subdirs.is_empty() || cancel.load(Ordering::Relaxed) {
        return (total_size, file_count, dir_count);
    }

    // Parallelize top levels with rayon, recurse serially deep down to avoid task overhead
    let (sub_size, sub_files, sub_dirs) = if depth < 3 && subdirs.len() > 1 {
        subdirs
            .par_iter()
            .map(|sub| walk_dir_size_recursive(sub, cancel, depth + 1))
            .reduce(|| (0, 0, 0), |a, b| (a.0 + b.0, a.1 + b.1, a.2 + b.2))
    } else {
        let mut acc = (0u64, 0u64, 0u64);
        for sub in &subdirs {
            if cancel.load(Ordering::Relaxed) {
                break;
            }
            let r = walk_dir_size_recursive(sub, cancel, depth + 1);
            acc.0 = acc.0.saturating_add(r.0);
            acc.1 += r.1;
            acc.2 += r.2;
        }
        acc
    };

    (
        total_size.saturating_add(sub_size),
        file_count + sub_files,
        dir_count + sub_dirs,
    )
}

pub fn get_drives() -> Vec<DriveInfo> {
    let mask = unsafe { GetLogicalDrives() };
    let mut drives = Vec::new();

    for i in 0..26u8 {
        if (mask & (1 << i)) == 0 {
            continue;
        }
        let letter = (b'A' + i) as char;
        let root = format!("{}:\\", letter);
        let root_wide = to_wide_null(&root);

        let dtype = unsafe { GetDriveTypeW(PCWSTR(root_wide.as_ptr())) };
        let drive_type = match dtype {
            2 => "removable",
            3 => "fixed",
            4 => "network",
            5 => "cdrom",
            6 => "ramdisk",
            _ => "unknown",
        }
        .to_string();

        // Volume label
        let mut label_buf = [0u16; 260];
        let label = unsafe {
            let ok = GetVolumeInformationW(
                PCWSTR(root_wide.as_ptr()),
                Some(&mut label_buf),
                None,
                None,
                None,
                None,
            )
            .is_ok();
            if ok {
                wide_buf_to_string(&label_buf)
            } else {
                String::new()
            }
        };

        let mut free_avail: u64 = 0;
        let mut total_bytes: u64 = 0;
        let mut total_free: u64 = 0;
        if dtype != 5 {
            unsafe {
                let _ = GetDiskFreeSpaceExW(
                    PCWSTR(root_wide.as_ptr()),
                    Some(&mut free_avail),
                    Some(&mut total_bytes),
                    Some(&mut total_free),
                );
            }
        }

        drives.push(DriveInfo {
            letter: format!("{}:", letter),
            path: root,
            label: if label.is_empty() {
                match dtype {
                    2 => "リムーバブル".to_string(),
                    3 => "ローカル ディスク".to_string(),
                    4 => "ネットワーク".to_string(),
                    5 => "光学ドライブ".to_string(),
                    _ => "ドライブ".to_string(),
                }
            } else {
                label
            },
            drive_type,
            total_bytes,
            free_bytes: total_free,
        });
    }

    drives
}

pub fn get_quick_access() -> Vec<QuickAccessItem> {
    let mut items = Vec::new();
    if let Ok(profile) = std::env::var("USERPROFILE") {
        let candidates = [
            ("ホーム", profile.as_str(), "home"),
            ("デスクトップ", "Desktop", "desktop"),
            ("ダウンロード", "Downloads", "downloads"),
            ("ドキュメント", "Documents", "documents"),
            ("ピクチャ", "Pictures", "pictures"),
            ("ビデオ", "Videos", "videos"),
            ("ミュージック", "Music", "music"),
        ];

        for (i, (label, sub, kind)) in candidates.iter().enumerate() {
            let full = if i == 0 {
                sub.to_string()
            } else {
                format!("{}\\{}", profile, sub)
            };
            if Path::new(&full).exists() {
                items.push(QuickAccessItem {
                    name: label.to_string(),
                    path: normalize_dir_path(&full),
                    kind: kind.to_string(),
                });
            }
        }
    }
    items
}

/// Fast direct child directories listing for the Explorer left navigation tree.
pub fn list_subfolders_fast(raw_path: &str, show_hidden: bool) -> Result<Vec<SubfolderEntry>, String> {
    let norm_path = normalize_dir_path(raw_path);
    let search_wide = make_search_pattern(&norm_path);

    let mut find_data = WIN32_FIND_DATAW::default();
    let handle: HANDLE = unsafe {
        FindFirstFileExW(
            PCWSTR(search_wide.as_ptr()),
            FindExInfoBasic,
            (&mut find_data as *mut WIN32_FIND_DATAW).cast(),
            FindExSearchNameMatch,
            None,
            FIND_FIRST_EX_LARGE_FETCH,
        )
    }
    .map_err(|e| format!("フォルダを開けません ({}): {}", norm_path, e))?;

    if handle == INVALID_HANDLE_VALUE {
        return Err(format!("フォルダを開けません: {}", norm_path));
    }

    let mut dirs = Vec::new();
    loop {
        let name = wide_buf_to_string(&find_data.cFileName);
        if name != "." && name != ".." {
            let attrs = find_data.dwFileAttributes;
            let is_dir = (attrs & FILE_ATTRIBUTE_DIRECTORY.0) != 0;
            if is_dir {
                let is_hidden = (attrs & FILE_ATTRIBUTE_HIDDEN.0) != 0;
                let is_system = (attrs & FILE_ATTRIBUTE_SYSTEM.0) != 0;
                if show_hidden || (!is_hidden && !is_system) {
                    dirs.push(SubfolderEntry {
                        path: join_child_path(&norm_path, &name),
                        name,
                    });
                }
            }
        }
        if unsafe { FindNextFileW(handle, &mut find_data) }.is_err() {
            break;
        }
    }
    unsafe {
        let _ = FindClose(handle);
    }

    dirs.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(dirs)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_normalize_dir_path() {
        assert_eq!(normalize_dir_path("c:"), "C:\\");
        assert_eq!(normalize_dir_path("d:\\"), "D:\\");
        assert_eq!(normalize_dir_path("D:/Programs/SwiftExplorer/"), "D:\\Programs\\SwiftExplorer");
    }

    #[test]
    fn test_list_and_folder_size() {
        let dir = env!("CARGO_MANIFEST_DIR");
        let listing = list_directory_fast(dir, true).expect("should list manifest dir");
        assert!(listing.entries.iter().any(|e| e.name == "Cargo.toml"));

        let cancel = AtomicBool::new(false);
        let (size, files, _dirs) = calculate_folder_size_fast(dir, &cancel);
        assert!(size > 0);
        assert!(files > 0);
    }

    #[test]
    fn test_get_drives_non_empty() {
        let drives = get_drives();
        assert!(!drives.is_empty());
    }
}

