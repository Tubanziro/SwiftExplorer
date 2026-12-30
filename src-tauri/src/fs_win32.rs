use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

use rayon::prelude::*;
use windows::core::{GUID, PCWSTR};
use windows::Win32::Foundation::{HANDLE, INVALID_HANDLE_VALUE};
use windows::Win32::Storage::FileSystem::{
    FindClose, FindFirstFileExW, FindNextFileW, FindExInfoBasic, FindExSearchNameMatch,
    GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives, GetVolumeInformationW,
    FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_OFFLINE,
    FILE_ATTRIBUTE_SYSTEM, FIND_FIRST_EX_LARGE_FETCH,
    WIN32_FIND_DATAW,
};
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::UI::Shell::{
    FOLDERID_Desktop, FOLDERID_Documents, FOLDERID_Downloads, FOLDERID_Music, FOLDERID_Pictures,
    FOLDERID_Videos, SHGetKnownFolderPath, KF_FLAG_DEFAULT,
};

use crate::models::{DirListingResult, DriveInfo, FileEntry, QuickAccessItem, SubfolderEntry};
use crate::win32_util::{
    filetime_to_unix_ms, is_link_reparse, join_child_path, make_search_pattern, to_wide_null, wide_buf_to_string,
};

const FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS: u32 = 0x0040_0000;
const FILE_ATTRIBUTE_RECALL_ON_OPEN: u32 = 0x0004_0000;

pub fn normalize_dir_path(raw: &str) -> String {
    let trimmed = raw.trim().replace('/', "\\");
    if trimmed.is_empty() {
        return "C:\\".to_string();
    }
    // `\\?\C:\` must keep its trailing backslash: `\\?\C:` names the raw volume, not its root
    if let Some(rest) = trimmed.strip_prefix("\\\\?\\") {
        let rest = rest.trim_end_matches('\\');
        return if rest.len() == 2 && rest.as_bytes()[1] == b':' {
            format!("\\\\?\\{}\\", rest.to_uppercase())
        } else {
            format!("\\\\?\\{}", rest)
        };
    }
    // Preserve UNC prefix (\\server\share\...)
    if trimmed.starts_with("\\\\") {
        let stripped = trimmed.trim_end_matches('\\');
        return if stripped.len() <= 2 {
            "\\\\".to_string()
        } else {
            stripped.to_string()
        };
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

/// HRESULT_FROM_WIN32 of the only "error" that means an enumeration is complete.
const HRESULT_NO_MORE_FILES: u32 = 0x8007_0012;
const HRESULT_FILE_NOT_FOUND: u32 = 0x8007_0002;

/// Opens an enumeration of `dir`. `Ok(None)` means the directory is completely empty, which only
/// drive roots can be because every other folder at least contains `.`.
fn open_dir_enumeration(
    dir: &str,
    find_data: &mut WIN32_FIND_DATAW,
) -> Result<Option<HANDLE>, String> {
    let search_wide = make_search_pattern(dir);
    match unsafe {
        FindFirstFileExW(
            PCWSTR(search_wide.as_ptr()),
            FindExInfoBasic,
            (find_data as *mut WIN32_FIND_DATAW).cast(),
            FindExSearchNameMatch,
            None,
            FIND_FIRST_EX_LARGE_FETCH,
        )
    } {
        Ok(h) if h != INVALID_HANDLE_VALUE => Ok(Some(h)),
        Ok(_) => Err(format!("フォルダを開けません: {}", dir)),
        Err(e) if e.code().0 as u32 == HRESULT_FILE_NOT_FOUND && dir.ends_with('\\') => Ok(None),
        Err(e) => Err(format!("フォルダを開けません ({}): {}", dir, e)),
    }
}

/// Advances an enumeration. `Err` means it broke off early (e.g. network loss) and the entries
/// seen so far are incomplete.
fn next_dir_entry(handle: HANDLE, find_data: &mut WIN32_FIND_DATAW) -> Result<bool, String> {
    match unsafe { FindNextFileW(handle, find_data) } {
        Ok(()) => Ok(true),
        Err(e) if e.code().0 as u32 == HRESULT_NO_MORE_FILES => Ok(false),
        Err(e) => Err(format!("フォルダの読み込みが中断されました: {}", e)),
    }
}

/// Ultra-fast directory enumeration via Win32 FindFirstFileExW (FindExInfoBasic + LARGE_FETCH).
pub fn list_directory_fast(raw_path: &str, show_hidden: bool) -> Result<DirListingResult, String> {
    let start = Instant::now();
    let norm_path = normalize_dir_path(raw_path);
    let mut find_data = WIN32_FIND_DATAW::default();
    let handle = open_dir_enumeration(&norm_path, &mut find_data)?;
    let mut entries = Vec::with_capacity(128);
    let mut outcome = Ok(());

    while let Some(handle) = handle {
        let name = wide_buf_to_string(&find_data.cFileName);
        if name != "." && name != ".." {
            let attrs = find_data.dwFileAttributes;
            let is_hidden = (attrs & FILE_ATTRIBUTE_HIDDEN.0) != 0;
            let is_system = (attrs & FILE_ATTRIBUTE_SYSTEM.0) != 0;

            if show_hidden || (!is_hidden && !is_system) {
                let is_dir = (attrs & FILE_ATTRIBUTE_DIRECTORY.0) != 0;
                let is_symlink = is_link_reparse(attrs, find_data.dwReserved0);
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

        match next_dir_entry(handle, &mut find_data) {
            Ok(true) => {}
            Ok(false) => break,
            Err(e) => {
                outcome = Err(e);
                break;
            }
        }
    }

    if let Some(handle) = handle {
        unsafe {
            let _ = FindClose(handle);
        }
    }
    outcome?;

    let parent = if norm_path.starts_with("\\\\") && !norm_path.starts_with("\\\\?\\") {
        let parts: Vec<&str> = norm_path
            .trim_start_matches('\\')
            .split('\\')
            .filter(|s| !s.is_empty())
            .collect();
        if parts.len() <= 2 {
            None
        } else {
            Some(format!("\\\\{}", parts[..parts.len() - 1].join("\\")))
        }
    } else {
        PathBuf::from(&norm_path)
            .parent()
            .map(|p| normalize_dir_path(&p.to_string_lossy()))
            .filter(|p| !p.eq_ignore_ascii_case(&norm_path))
    };

    Ok(DirListingResult {
        path: norm_path,
        parent,
        entries,
        elapsed_ms: start.elapsed().as_secs_f64() * 1000.0,
    })
}

/// Blazing-fast parallel folder size calculation using Win32 FindFirstFileExW + Rayon.
/// Never follows symlinks/junctions and never reads file contents (safe for OneDrive placeholders).
#[cfg_attr(not(test), allow(dead_code))]
pub fn calculate_folder_size_fast(root: &str, cancel: &AtomicBool) -> (u64, u64, u64) {
    calculate_folder_size_with_callback(root, cancel, &|_, _, _, _| {})
}

/// Calculates folder size while invoking `on_subdir` for completed top-level subdirectories
/// (enables bottom-up caching so drilling into child folders hits cache immediately).
pub fn calculate_folder_size_with_callback<F>(
    root: &str,
    cancel: &AtomicBool,
    on_subdir: &F,
) -> (u64, u64, u64)
where
    F: Fn(&str, u64, u64, u64) + Sync,
{
    if cancel.load(Ordering::Relaxed) {
        return (0, 0, 0);
    }
    walk_dir_size_recursive(&normalize_dir_path(root), cancel, 0, on_subdir)
}

fn walk_dir_size_recursive<F>(
    dir: &str,
    cancel: &AtomicBool,
    depth: u32,
    on_subdir: &F,
) -> (u64, u64, u64)
where
    F: Fn(&str, u64, u64, u64) + Sync,
{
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
            let is_reparse = is_link_reparse(attrs, find_data.dwReserved0);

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
        if !cancel.load(Ordering::Relaxed) && depth > 0 && depth <= 3 {
            on_subdir(dir, total_size, file_count, dir_count);
        }
        return (total_size, file_count, dir_count);
    }

    // Parallelize top levels with rayon, recurse serially deep down to avoid task overhead
    let (sub_size, sub_files, sub_dirs) = if depth < 3 && subdirs.len() > 1 {
        subdirs
            .par_iter()
            .map(|sub| walk_dir_size_recursive(sub, cancel, depth + 1, on_subdir))
            .reduce(
                || (0u64, 0u64, 0u64),
                |a, b| {
                    (
                        a.0.saturating_add(b.0),
                        a.1.saturating_add(b.1),
                        a.2.saturating_add(b.2),
                    )
                },
            )
    } else {
        let mut acc = (0u64, 0u64, 0u64);
        for sub in &subdirs {
            if cancel.load(Ordering::Relaxed) {
                break;
            }
            let r = walk_dir_size_recursive(sub, cancel, depth + 1, on_subdir);
            acc.0 = acc.0.saturating_add(r.0);
            acc.1 = acc.1.saturating_add(r.1);
            acc.2 = acc.2.saturating_add(r.2);
        }
        acc
    };

    let combined = (
        total_size.saturating_add(sub_size),
        file_count.saturating_add(sub_files),
        dir_count.saturating_add(sub_dirs),
    );
    if !cancel.load(Ordering::Relaxed) && depth > 0 && depth <= 3 {
        on_subdir(dir, combined.0, combined.1, combined.2);
    }
    combined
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

pub fn get_logical_drives_mask() -> u32 {
    unsafe { GetLogicalDrives() }
}

fn known_folder_path(folder_id: &GUID) -> Option<String> {
    unsafe {
        let pwstr = SHGetKnownFolderPath(folder_id, KF_FLAG_DEFAULT, None).ok()?;
        let s = pwstr.to_string().ok();
        CoTaskMemFree(Some(pwstr.0 as *const std::ffi::c_void));
        s.filter(|p| !p.is_empty() && Path::new(p).exists())
            .map(|p| normalize_dir_path(&p))
    }
}

pub fn get_quick_access() -> Vec<QuickAccessItem> {
    let mut items = Vec::new();
    let profile = std::env::var("USERPROFILE").ok();

    if let Some(ref home) = profile {
        if Path::new(home).exists() {
            items.push(QuickAccessItem {
                name: "ホーム".to_string(),
                path: normalize_dir_path(home),
                kind: "home".to_string(),
            });
        }
    }

    let known: [(&str, &GUID, &str, &str); 6] = [
        ("デスクトップ", &FOLDERID_Desktop, "Desktop", "desktop"),
        ("ダウンロード", &FOLDERID_Downloads, "Downloads", "downloads"),
        ("ドキュメント", &FOLDERID_Documents, "Documents", "documents"),
        ("ピクチャ", &FOLDERID_Pictures, "Pictures", "pictures"),
        ("ビデオ", &FOLDERID_Videos, "Videos", "videos"),
        ("ミュージック", &FOLDERID_Music, "Music", "music"),
    ];

    for (label, guid, fallback_sub, kind) in known {
        let resolved = known_folder_path(guid).or_else(|| {
            profile.as_ref().and_then(|prof| {
                let full = format!("{}\\{}", prof, fallback_sub);
                if Path::new(&full).exists() {
                    Some(normalize_dir_path(&full))
                } else {
                    None
                }
            })
        });
        if let Some(path) = resolved {
            items.push(QuickAccessItem {
                name: label.to_string(),
                path,
                kind: kind.to_string(),
            });
        }
    }

    items
}

/// Fast direct child directories listing for the Explorer left navigation tree.
pub fn list_subfolders_fast(raw_path: &str, show_hidden: bool) -> Result<Vec<SubfolderEntry>, String> {
    let norm_path = normalize_dir_path(raw_path);
    let mut find_data = WIN32_FIND_DATAW::default();
    let Some(handle) = open_dir_enumeration(&norm_path, &mut find_data)? else {
        return Ok(Vec::new());
    };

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

    dirs.sort_by_key(|a| a.name.to_lowercase());
    Ok(dirs)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_normalize_dir_path() {
        assert_eq!(normalize_dir_path(""), "C:\\");
        assert_eq!(normalize_dir_path("c:"), "C:\\");
        assert_eq!(normalize_dir_path("d:\\"), "D:\\");
        assert_eq!(normalize_dir_path("d:\\\\\\"), "D:\\");
        assert_eq!(normalize_dir_path("D:/Programs/SwiftExplorer/"), "D:\\Programs\\SwiftExplorer");
        assert_eq!(normalize_dir_path("\\\\nas\\share\\docs\\"), "\\\\nas\\share\\docs");
        assert_eq!(normalize_dir_path("//nas/share/"), "\\\\nas\\share");
        assert_eq!(normalize_dir_path("\\\\?\\c:\\"), "\\\\?\\C:\\");
        assert_eq!(normalize_dir_path("\\\\?\\C:\\a\\"), "\\\\?\\C:\\a");
    }

    #[test]
    fn test_filetime_to_unix_ms() {
        use windows::Win32::Foundation::FILETIME;
        let zero = FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 };
        assert_eq!(filetime_to_unix_ms(zero), 0);
        // 1970-01-01T00:00:01Z = 116_444_736_010_000_000 ticks -> 1000 ms
        let ticks: u64 = 116_444_736_010_000_000;
        let ft = FILETIME {
            dwLowDateTime: ticks as u32,
            dwHighDateTime: (ticks >> 32) as u32,
        };
        assert_eq!(filetime_to_unix_ms(ft), 1000);
    }

    #[test]
    fn test_list_and_folder_size() {
        let dir = env!("CARGO_MANIFEST_DIR");
        let listing = list_directory_fast(dir, true).expect("should list manifest dir");
        assert!(listing.entries.iter().any(|e| e.name == "Cargo.toml"));
        assert!(listing.parent.is_some());

        let subfolders = list_subfolders_fast(dir, true).expect("should list subfolders");
        assert!(subfolders.iter().any(|s| s.name == "src"));

        let cancel = AtomicBool::new(false);
        let (size, files, _dirs) = calculate_folder_size_fast(dir, &cancel);
        assert!(size > 0);
        assert!(files > 0);

        let pre_cancelled = AtomicBool::new(true);
        assert_eq!(calculate_folder_size_fast(dir, &pre_cancelled), (0, 0, 0));
    }

    #[test]
    fn test_get_drives_non_empty() {
        let drives = get_drives();
        assert!(!drives.is_empty());
    }
}

