use std::collections::VecDeque;
use std::ffi::c_void;
use std::fs;
use std::path::Path;
use std::process::Command;
use std::sync::{Arc, Mutex, OnceLock};

use base64::Engine;
use windows::core::{AgileReference, Interface, HSTRING, PCWSTR};
use windows::Storage::Search::{CommonFileQuery, StorageFileQueryResult};
use windows::Storage::{IStorageFile, StorageFile, StorageFolder};
use windows::System::{Launcher, LauncherOptions};
use windows::Win32::Foundation::{HWND, SIZE};
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits, GetObjectW, BITMAP, BITMAPINFO,
    BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP, HDC,
};
use windows::Win32::Storage::FileSystem::{FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_NORMAL};
use windows::Win32::System::Registry::{
    RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ,
};
use windows::Win32::UI::Shell::Common::ITEMIDLIST;
use windows::Win32::UI::Shell::{
    IInitializeWithWindow, IShellItemImageFactory, SHCreateItemFromParsingName, SHGetFileInfoW,
    SHOpenFolderAndSelectItems, SHParseDisplayName, ShellExecuteExW, ShellExecuteW,
    SEE_MASK_IDLIST, SEE_MASK_INVOKEIDLIST, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW,
    SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON, SHGFI_SMALLICON, SHGFI_TYPENAME,
    SHGFI_USEFILEATTRIBUTES, SIIGBF_BIGGERSIZEOK, SIIGBF_THUMBNAILONLY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    DestroyIcon, GetIconInfo, HICON, ICONINFO, SW_SHOWNORMAL,
};

use crate::lru_cache::BoundedLru;
use crate::models::{OpResult, ShellTypeInfo};
use crate::win32_util::{
    clear_readonly, is_inside_real, is_plain_absolute_path, normalize_win_path_key,
    path_eq_ignore_case, path_occupied, remove_dir_all_force, remove_file_or_link,
    rename_no_replace, resolve_item_location, resolve_real_path, to_wide_null,
    to_win32_extended_path_buf, unc_share_key, unique_dest_path, unique_temp_token,
    validate_win_filename,
    wide_buf_to_string, ComGuard, OwnedPidl, ERROR_NOT_SAME_DEVICE,
};

const HRESULT_ERROR_CANCELLED: u32 = 0x8007_04C7;
const MAX_COPY_DEPTH: u32 = 128;

/// Detect Windows AppsUseLightTheme registry value ("light" or "dark").
pub fn get_system_theme() -> String {
    let subkey = to_wide_null("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize");
    let value_name = to_wide_null("AppsUseLightTheme");
    let mut hkey = HKEY::default();
    let open_res = unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey.as_ptr()),
            0,
            KEY_READ,
            &mut hkey,
        )
    };
    if open_res.is_err() {
        return "light".to_string();
    }
    let mut data: u32 = 1;
    let mut data_size: u32 = std::mem::size_of::<u32>() as u32;
    let query_res = unsafe {
        RegQueryValueExW(
            hkey,
            PCWSTR(value_name.as_ptr()),
            None,
            None,
            Some((&mut data as *mut u32).cast()),
            Some(&mut data_size),
        )
    };
    unsafe {
        let _ = RegCloseKey(hkey);
    }
    if query_res.is_ok() && data == 0 {
        "dark".to_string()
    } else {
        "light".to_string()
    }
}

fn is_neighbor_navigable_media(path: &str) -> bool {
    let ext = Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    matches!(
        ext.as_str(),
        "png"
            | "jpg"
            | "jpeg"
            | "jpe"
            | "jfif"
            | "gif"
            | "webp"
            | "bmp"
            | "tif"
            | "tiff"
            | "heic"
            | "heif"
            | "avif"
            | "ico"
            | "svg"
            | "jxl"
            | "raw"
            | "cr2"
            | "nef"
            | "arw"
            | "dng"
            | "orf"
            | "rw2"
            | "mp4"
            | "mov"
            | "mkv"
            | "avi"
            | "wmv"
            | "webm"
            | "m4v"
    )
}

/// Keeps the last few `StorageFileQueryResult` instances alive via `AgileReference` so Windows
/// Photos / Media Player can continue paging through neighboring files after launch returns.
fn retain_neighbor_query(query: StorageFileQueryResult) {
    let Ok(agile) = AgileReference::new(&query) else {
        return;
    };
    static RETAINED: OnceLock<Mutex<VecDeque<AgileReference<StorageFileQueryResult>>>> =
        OnceLock::new();
    let lock = RETAINED.get_or_init(|| Mutex::new(VecDeque::with_capacity(4)));
    let mut guard = lock.lock().unwrap_or_else(|p| p.into_inner());
    if guard.len() >= 4 {
        guard.pop_front();
    }
    guard.push_back(agile);
}

/// Launches an image/media file via WinRT `Launcher::LaunchFileWithOptionsAsync` with
/// `NeighboringFilesQuery` populated from the parent folder so Windows Photos enables Next/Previous.
fn launch_with_neighboring_files(owner_hwnd_raw: isize, path: &str) -> bool {
    let _com = ComGuard::init_mta();
    let p = Path::new(path);
    let Some(parent) = p.parent() else {
        return false;
    };
    let parent_str = parent.to_string_lossy();
    if parent_str.is_empty() {
        return false;
    }

    let file = match StorageFile::GetFileFromPathAsync(&HSTRING::from(path))
        .and_then(|op| op.get())
    {
        Ok(f) => f,
        Err(_) => return false,
    };
    let ifile: IStorageFile = match file.cast() {
        Ok(f) => f,
        Err(_) => return false,
    };
    let folder = match StorageFolder::GetFolderFromPathAsync(&HSTRING::from(parent_str.as_ref()))
        .and_then(|op| op.get())
    {
        Ok(f) => f,
        Err(_) => return false,
    };
    let query = match folder.CreateFileQuery(CommonFileQuery::DefaultQuery) {
        Ok(q) => q,
        Err(_) => return false,
    };
    let opts = match LauncherOptions::new() {
        Ok(o) => o,
        Err(_) => return false,
    };
    if owner_hwnd_raw != 0 {
        if let Ok(init_win) = opts.cast::<IInitializeWithWindow>() {
            unsafe {
                let _ = init_win.Initialize(HWND(owner_hwnd_raw as *mut c_void));
            }
        }
    }
    if opts.SetNeighboringFilesQuery(&query).is_err() {
        return false;
    }

    let launched = Launcher::LaunchFileWithOptionsAsync(&ifile, &opts)
        .and_then(|op| op.get())
        .unwrap_or(false);
    if launched {
        retain_neighbor_query(query);
    }
    launched
}

/// Rejects anything that is not an existing, fully qualified filesystem item so that URI schemes
/// (`ms-settings:`, `search-ms:`, ...) and relative names can never reach ShellExecute.
fn require_existing_path(path: &str) -> Result<(), String> {
    if !is_plain_absolute_path(path) || !path_occupied(Path::new(path)) {
        return Err(format!("対象が見つかりません: {}", path));
    }
    Ok(())
}

pub fn open_path_with_hwnd(owner_hwnd_raw: isize, path: &str) -> Result<(), String> {
    require_existing_path(path)?;
    if is_neighbor_navigable_media(path) && launch_with_neighboring_files(owner_hwnd_raw, path) {
        return Ok(());
    }

    let _com = ComGuard::init_sta();
    let verb = to_wide_null("open");
    let target = to_wide_null(path);
    let parent_wide = Path::new(path)
        .parent()
        .map(|p| to_wide_null(&p.to_string_lossy()));
    let lp_dir = parent_wide
        .as_ref()
        .map(|w| PCWSTR(w.as_ptr()))
        .unwrap_or(PCWSTR::null());

    let mut sei = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_INVOKEIDLIST | SEE_MASK_NOASYNC,
        hwnd: HWND(owner_hwnd_raw as *mut c_void),
        lpVerb: PCWSTR(verb.as_ptr()),
        lpFile: PCWSTR(target.as_ptr()),
        lpDirectory: lp_dir,
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };
    match unsafe { ShellExecuteExW(&mut sei) } {
        Ok(()) => return Ok(()),
        // Declining the UAC prompt is a decision, not a failure: do not prompt a second time.
        Err(e) if e.code().0 as u32 == HRESULT_ERROR_CANCELLED => return Ok(()),
        Err(_) => {}
    }

    let ret = unsafe {
        ShellExecuteW(
            HWND(owner_hwnd_raw as *mut c_void),
            PCWSTR(verb.as_ptr()),
            PCWSTR(target.as_ptr()),
            PCWSTR::null(),
            lp_dir,
            SW_SHOWNORMAL,
        )
    };
    if (ret.0 as isize) <= 32 {
        return Err(format!("ファイルを開けませんでした: {}", path));
    }
    Ok(())
}

fn parse_pidl(path: &str) -> Result<OwnedPidl, String> {
    let wide = to_wide_null(path);
    let mut pidl: *mut ITEMIDLIST = std::ptr::null_mut();
    unsafe { SHParseDisplayName(PCWSTR(wide.as_ptr()), None, &mut pidl, 0, None) }
        .map_err(|e| format!("パスの解析エラー ({}): {}", path, e))?;
    if pidl.is_null() {
        return Err(format!("パスを解析できません: {}", path));
    }
    Ok(OwnedPidl(pidl))
}

/// Opens a folder, or opens the parent folder with the file selected. Uses PIDLs throughout, so
/// no command line is ever built from the path.
pub fn open_in_windows_explorer(path: &str) -> Result<(), String> {
    require_existing_path(path)?;
    let _com = ComGuard::init_sta();
    let pidl = parse_pidl(path)?;
    if !Path::new(path).is_dir() {
        return unsafe { SHOpenFolderAndSelectItems(pidl.0, None, 0) }
            .map_err(|e| format!("Explorer起動エラー: {}", e));
    }
    let verb = to_wide_null("open");
    let mut sei = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_IDLIST | SEE_MASK_NOASYNC,
        lpVerb: PCWSTR(verb.as_ptr()),
        lpIDList: pidl.0 as *mut c_void,
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };
    unsafe { ShellExecuteExW(&mut sei) }.map_err(|e| format!("Explorer起動エラー: {}", e))
}

/// Opens a terminal in `dir_path`. The directory is only ever passed as the child's working
/// directory: `;` splits subcommands in `wt.exe`, and PowerShell treats U+2018..U+201B as quotes,
/// so embedding a folder name in a command line would allow command injection.
pub fn open_terminal(dir_path: &str) -> Result<(), String> {
    let norm = crate::fs_win32::normalize_dir_path(dir_path);
    let dir = Path::new(&norm);
    if !is_plain_absolute_path(&norm) || !dir.is_dir() {
        return Err(format!("フォルダが見つかりません: {}", dir_path));
    }
    if Command::new("wt.exe")
        .args(["-d", "."])
        .current_dir(dir)
        .spawn()
        .is_ok()
    {
        return Ok(());
    }
    if Command::new("pwsh.exe")
        .arg("-NoExit")
        .current_dir(dir)
        .spawn()
        .is_ok()
    {
        return Ok(());
    }
    Command::new("powershell.exe")
        .arg("-NoExit")
        .current_dir(dir)
        .spawn()
        .map_err(|e| format!("ターミナル起動エラー: {}", e))?;
    Ok(())
}

/// Shows the modeless property sheet. It lives on after this call, so it is created on the
/// persistent, message-pumping shell STA.
pub fn show_properties(path: &str) -> Result<(), String> {
    require_existing_path(path)?;
    let path = path.to_string();
    crate::sta_host::shell_ui().run(move || {
        let verb = to_wide_null("properties");
        let file = to_wide_null(&path);
        let mut sei = SHELLEXECUTEINFOW {
            cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
            fMask: SEE_MASK_INVOKEIDLIST,
            lpVerb: PCWSTR(verb.as_ptr()),
            lpFile: PCWSTR(file.as_ptr()),
            nShow: SW_SHOWNORMAL.0,
            ..Default::default()
        };
        unsafe { ShellExecuteExW(&mut sei) }.map_err(|e| format!("プロパティ表示エラー: {}", e))
    })?
}

pub fn create_folder(parent: &str, name: &str) -> Result<OpResult, String> {
    let clean = validate_win_filename(name)?;
    let dest = Path::new(parent).join(clean);
    let dest_ext = to_win32_extended_path_buf(&dest);
    fs::create_dir(&dest_ext).map_err(|e| format!("フォルダ作成エラー: {}", e))?;
    let dest_s = dest.to_string_lossy().to_string();
    Ok(OpResult {
        ok: true,
        message: format!("フォルダを作成しました: {}", clean),
        affected: vec![dest_s.clone()],
        pairs: vec![(parent.to_string(), dest_s)],
        had_overwrite: false,
    })
}

pub fn create_file(parent: &str, name: &str) -> Result<OpResult, String> {
    let clean = validate_win_filename(name)?;
    let dest = Path::new(parent).join(clean);
    let dest_ext = to_win32_extended_path_buf(&dest);
    if fs::symlink_metadata(&dest_ext).is_ok() {
        return Err("同名のファイルまたはフォルダがすでに存在します".to_string());
    }
    fs::File::create_new(&dest_ext).map_err(|e| format!("ファイル作成エラー: {}", e))?;
    let dest_s = dest.to_string_lossy().to_string();
    Ok(OpResult {
        ok: true,
        message: format!("ファイルを作成しました: {}", clean),
        affected: vec![dest_s.clone()],
        pairs: vec![(parent.to_string(), dest_s)],
        had_overwrite: false,
    })
}

pub fn rename_item(path: &str, new_name: &str) -> Result<OpResult, String> {
    let clean = validate_win_filename(new_name)?;
    let src = Path::new(path);
    let parent = src.parent().ok_or("親フォルダが見つかりません")?;
    let dest = parent.join(clean);
    if src == dest {
        return Ok(OpResult {
            ok: true,
            message: "変更はありません".to_string(),
            affected: vec![path.to_string()],
            pairs: vec![],
            had_overwrite: false,
        });
    }
    rename_no_replace(src, &dest).map_err(|e| {
        if e.kind() == std::io::ErrorKind::AlreadyExists {
            format!("同名のファイルまたはフォルダがすでに存在します: {}", clean)
        } else {
            format!("名前変更エラー: {}", e)
        }
    })?;
    let dest_s = dest.to_string_lossy().to_string();
    Ok(OpResult {
        ok: true,
        message: format!("名前を変更しました: {}", clean),
        affected: vec![dest_s.clone()],
        pairs: vec![(path.to_string(), dest_s)],
        had_overwrite: false,
    })
}

pub fn delete_items(paths: Vec<String>, permanent: bool) -> Result<OpResult, String> {
    if paths.is_empty() {
        return Ok(OpResult {
            ok: true,
            message: "対象がありません".to_string(),
            affected: vec![],
            pairs: vec![],
            had_overwrite: false,
        });
    }
    if permanent {
        for p in &paths {
            let ext_path = to_win32_extended_path_buf(Path::new(p));
            let Ok(meta) = fs::symlink_metadata(&ext_path) else {
                continue;
            };
            // `is_dir()` is false for symlinks / junctions (only the link itself is removed) but
            // true for OneDrive folders, which are reparse points without being links.
            if meta.is_dir() {
                remove_dir_all_force(&ext_path)
            } else {
                remove_file_or_link(&ext_path)
            }
            .map_err(|e| format!("削除エラー ({}): {}", p, e))?;
        }
        Ok(OpResult {
            ok: true,
            message: format!("{} 件を完全に削除しました", paths.len()),
            affected: paths,
            pairs: vec![],
            had_overwrite: false,
        })
    } else {
        trash::delete_all(&paths).map_err(|e| format!("ゴミ箱への移動エラー: {}", e))?;
        Ok(OpResult {
            ok: true,
            message: format!("{} 件をゴミ箱に移動しました", paths.len()),
            affected: paths,
            pairs: vec![],
            had_overwrite: false,
        })
    }
}

pub fn restore_from_trash(paths: Vec<String>) -> Result<OpResult, String> {
    if paths.is_empty() {
        return Ok(OpResult {
            ok: true,
            message: "復元対象がありません".to_string(),
            affected: vec![],
            pairs: vec![],
            had_overwrite: false,
        });
    }
    let trash_items = trash::os_limited::list()
        .map_err(|e| format!("ゴミ箱の読み込みエラー: {}", e))?;

    let mut to_restore = Vec::new();
    let mut restored_paths = Vec::new();
    let mut used_ids = std::collections::HashSet::new();

    for target in &paths {
        let target_norm = normalize_win_path_key(Path::new(target));
        // Pick the most recently deleted matching item in the Recycle Bin
        let best = trash_items
            .iter()
            .filter(|item| !used_ids.contains(&item.id))
            .filter(|item| {
                normalize_win_path_key(&item.original_path()) == target_norm
            })
            .max_by_key(|item| item.time_deleted);

        if let Some(found) = best {
            used_ids.insert(found.id.clone());
            restored_paths.push(found.original_path().to_string_lossy().to_string());
            to_restore.push(found.clone());
        }
    }

    if to_restore.is_empty() {
        return Err("ゴミ箱内に対象の項目が見つかりませんでした".to_string());
    }

    trash::os_limited::restore_all(to_restore)
        .map_err(|e| format!("ゴミ箱からの復元エラー: {}", e))?;

    Ok(OpResult {
        ok: true,
        message: format!("{} 件をゴミ箱から復元しました", restored_paths.len()),
        affected: restored_paths,
        pairs: vec![],
        had_overwrite: false,
    })
}

/// Moves `src` to the exact, unoccupied path `dst`. Falls back to copy + delete only across
/// volumes, and only deletes the source once everything has been copied.
fn move_single_pair(src: &Path, dst: &Path) -> Result<(), String> {
    let src_ext = to_win32_extended_path_buf(src);
    let dst_ext = to_win32_extended_path_buf(dst);
    if let Some(parent) = dst_ext.parent() {
        if !parent.exists() {
            fs::create_dir_all(parent).map_err(|e| format!("親フォルダ作成エラー: {}", e))?;
        }
    }
    match rename_no_replace(src, dst) {
        Ok(()) => return Ok(()),
        Err(e) if e.raw_os_error() == Some(ERROR_NOT_SAME_DEVICE) => {}
        Err(e) => return Err(format!("移動エラー ({}): {}", src.display(), e)),
    }
    if path_occupied(dst) {
        return Err(format!("移動先にすでに存在します: {}", dst.display()));
    }

    copy_item_exact(&src_ext, &dst_ext)?;
    let meta =
        fs::symlink_metadata(&src_ext).map_err(|e| format!("対象情報取得エラー: {}", e))?;
    if meta.is_dir() {
        remove_dir_all_force(&src_ext)
    } else {
        remove_file_or_link(&src_ext)
    }
    .map_err(|e| format!("移動元削除エラー: {}", e))
}

/// Copies one item to an unoccupied path, removing the partial copy again on failure.
fn copy_item_exact(src: &Path, dst: &Path) -> Result<(), String> {
    let meta = fs::symlink_metadata(src).map_err(|e| format!("対象情報取得エラー: {}", e))?;
    let ty = meta.file_type();
    if ty.is_symlink() {
        return crate::file_transfer::copy_symlink(src, dst)
            .map_err(|e| format!("リンクのコピーに失敗しました ({}): {}", src.display(), e));
    }
    if ty.is_dir() {
        return copy_dir_recursive(src, dst, 0).inspect_err(|_| {
            let _ = remove_dir_all_force(dst);
        });
    }
    fs::copy(src, dst).map(|_| ()).map_err(|e| {
        clear_readonly(dst);
        let _ = fs::remove_file(dst);
        format!("コピーエラー ({}): {}", src.display(), e)
    })
}

/// Executes an ordered list of exact `(src, dst)` moves/renames.
/// Automatically handles overlapping/cyclic renames (e.g., `01 -> 02, 02 -> 03` and its undo)
/// via a two-phase temp rename with best-effort rollback on partial failure.
pub fn move_exact_pairs(pairs: Vec<(String, String)>) -> Result<OpResult, String> {
    if pairs.is_empty() {
        return Ok(OpResult {
            ok: true,
            message: "対象がありません".to_string(),
            affected: vec![],
            pairs: vec![],
            had_overwrite: false,
        });
    }

    let src_keys: std::collections::HashSet<String> = pairs
        .iter()
        .map(|(s, _)| normalize_win_path_key(Path::new(s)))
        .collect();
    if src_keys.len() != pairs.len() {
        return Err("同じ項目が複数回指定されています".to_string());
    }
    let mut dst_keys = std::collections::HashSet::new();
    for (_, dst_str) in &pairs {
        if !dst_keys.insert(normalize_win_path_key(Path::new(dst_str))) {
            return Err(format!("移動先の名前が重複しています: {}", dst_str));
        }
    }

    // Validate all sources exist and non-overlapping destinations do not already exist
    for (src_str, dst_str) in &pairs {
        let src_ext = to_win32_extended_path_buf(Path::new(src_str));
        let dst_ext = to_win32_extended_path_buf(Path::new(dst_str));
        if fs::symlink_metadata(&src_ext).is_err() {
            return Err(format!("対象が見つかりません: {}", src_str));
        }
        let dst_key = normalize_win_path_key(Path::new(dst_str));
        if fs::symlink_metadata(&dst_ext).is_ok()
            && !path_eq_ignore_case(Path::new(src_str), Path::new(dst_str))
            && !src_keys.contains(&dst_key)
        {
            return Err(format!("移動先にすでに存在します: {}", dst_str));
        }
    }

    let has_overlap = pairs.iter().any(|(s, d)| {
        !path_eq_ignore_case(Path::new(s), Path::new(d))
            && src_keys.contains(&normalize_win_path_key(Path::new(d)))
    });

    if has_overlap {
        let token = unique_temp_token();

        // Phase 1: move all sources to unique sibling temporary paths
        let mut temp_paths: Vec<std::path::PathBuf> = Vec::with_capacity(pairs.len());
        let mut phase1_done: Vec<(std::path::PathBuf, std::path::PathBuf)> = Vec::new();
        for (idx, (src_str, _)) in pairs.iter().enumerate() {
            let src_p = Path::new(src_str);
            let parent = src_p.parent().unwrap_or_else(|| Path::new(""));
            // Never derive the temporary name from the original: it could exceed 255 characters
            let tmp = parent.join(format!(".swifttmp_{}_{}", token, idx));
            if let Err(e) = move_single_pair(src_p, &tmp) {
                for (orig, moved_tmp) in phase1_done.into_iter().rev() {
                    let _ = move_single_pair(&moved_tmp, &orig);
                }
                return Err(e);
            }
            phase1_done.push((src_p.to_path_buf(), tmp.clone()));
            temp_paths.push(tmp);
        }

        // Phase 2: move temporary paths to their final destinations
        let mut phase2_done: Vec<(std::path::PathBuf, std::path::PathBuf)> = Vec::new();
        for (idx, (_, dst_str)) in pairs.iter().enumerate() {
            let tmp = &temp_paths[idx];
            let dst_p = Path::new(dst_str);
            if let Err(e) = move_single_pair(tmp, dst_p) {
                for (moved_tmp, moved_dst) in phase2_done.into_iter().rev() {
                    let _ = move_single_pair(&moved_dst, &moved_tmp);
                }
                for (orig, moved_tmp) in phase1_done.into_iter().rev() {
                    let _ = move_single_pair(&moved_tmp, &orig);
                }
                return Err(e);
            }
            phase2_done.push((tmp.clone(), dst_p.to_path_buf()));
        }

        let affected: Vec<String> = pairs.iter().map(|(_, d)| d.clone()).collect();
        return Ok(OpResult {
            ok: true,
            message: format!("{} 件を移動しました", affected.len()),
            affected,
            pairs,
            had_overwrite: false,
        });
    }

    let mut affected = Vec::new();
    let mut done_pairs = Vec::new();
    for (src_str, dst_str) in pairs {
        let src = Path::new(&src_str);
        let dst = Path::new(&dst_str);
        if let Err(e) = move_single_pair(src, dst) {
            for (prev_src, prev_dst) in done_pairs.into_iter().rev() {
                let _ = move_single_pair(Path::new(&prev_dst), Path::new(&prev_src));
            }
            return Err(e);
        }
        affected.push(dst_str.clone());
        done_pairs.push((src_str, dst_str));
    }
    Ok(OpResult {
        ok: true,
        message: format!("{} 件を移動しました", affected.len()),
        affected,
        pairs: done_pairs,
        had_overwrite: false,
    })
}

fn copy_dir_recursive(src: &Path, dst: &Path, depth: u32) -> Result<(), String> {
    if depth > MAX_COPY_DEPTH {
        return Err(format!("フォルダの階層が深すぎます: {}", src.display()));
    }
    let dst = &to_win32_extended_path_buf(dst);
    fs::create_dir_all(dst).map_err(|e| format!("フォルダ作成エラー: {}", e))?;
    for entry in fs::read_dir(to_win32_extended_path_buf(src))
        .map_err(|e| format!("読み込みエラー: {}", e))?
    {
        let entry = entry.map_err(|e| format!("エントリエラー: {}", e))?;
        let ty = entry.file_type().map_err(|e| format!("属性エラー: {}", e))?;
        let from = to_win32_extended_path_buf(&entry.path());
        let target = to_win32_extended_path_buf(&dst.join(entry.file_name()));
        if ty.is_dir() {
            copy_dir_recursive(&from, &target, depth + 1)?;
        } else if ty.is_symlink() {
            crate::file_transfer::copy_symlink(&from, &target).map_err(|e| {
                format!("リンクのコピーに失敗しました ({}): {}", entry.path().display(), e)
            })?;
        } else {
            fs::copy(&from, &target)
                .map_err(|e| format!("コピーエラー ({}): {}", entry.path().display(), e))?;
        }
    }
    Ok(())
}

pub fn copy_or_move_items(
    sources: Vec<String>,
    dest_dir: &str,
    is_move: bool,
) -> Result<OpResult, String> {
    let dest_root = Path::new(dest_dir);
    if !dest_root.is_dir() {
        return Err(format!("コピー先フォルダが存在しません: {}", dest_dir));
    }

    let mut affected = Vec::new();
    let mut pairs = Vec::new();
    for src_str in &sources {
        let src = Path::new(src_str);
        let src_ext = to_win32_extended_path_buf(src);
        let Ok(src_meta) = fs::symlink_metadata(&src_ext) else {
            continue;
        };
        let file_name = src.file_name().ok_or("ファイル名を取得できません")?;

        if src_meta.is_dir() && is_inside_real(dest_root, src) {
            return Err(format!(
                "フォルダを自分自身の中に移動/コピーできません: {}",
                src_str
            ));
        }

        let target = if is_move {
            let direct = dest_root.join(file_name);
            if path_eq_ignore_case(&direct, src)
                || path_eq_ignore_case(
                    &resolve_real_path(dest_root).join(file_name),
                    &resolve_item_location(src),
                )
            {
                continue;
            }
            if path_occupied(&direct) {
                unique_dest_path(dest_root, file_name)
            } else {
                direct
            }
        } else {
            unique_dest_path(dest_root, file_name)
        };

        if is_move {
            move_single_pair(src, &target)?;
        } else {
            copy_item_exact(&src_ext, &to_win32_extended_path_buf(&target))?;
        }
        let dst_s = target.to_string_lossy().to_string();
        affected.push(dst_s.clone());
        pairs.push((src_str.clone(), dst_s));
    }

    let verb = if is_move { "移動" } else { "コピー" };
    Ok(OpResult {
        ok: true,
        message: format!("{} 件を{}しました", affected.len(), verb),
        affected,
        pairs,
        had_overwrite: false,
    })
}

/// System icon & type-name cache (keyed by lowercase extension, "__dir__", "__file__", or real paths).
pub struct IconCache {
    type_cache: BoundedLru<String, ShellTypeInfo>,
    path_icon_cache: BoundedLru<String, String>,
    large_path_icon_cache: BoundedLru<String, String>,
}

impl IconCache {
    pub fn new() -> Self {
        Self {
            type_cache: BoundedLru::new(2048),
            path_icon_cache: BoundedLru::new(1024),
            large_path_icon_cache: BoundedLru::new(512),
        }
    }

    pub fn get_type_info(&self, ext: &str, is_dir: bool) -> ShellTypeInfo {
        let key = if is_dir {
            "__dir__".to_string()
        } else if ext.is_empty() {
            "__file__".to_string()
        } else {
            ext.to_ascii_lowercase()
        };

        if let Some(existing) = self.type_cache.get(&key) {
            return existing;
        }

        let dummy_name = if is_dir {
            "folder".to_string()
        } else if ext.is_empty() {
            "file".to_string()
        } else {
            format!("file.{}", ext)
        };

        let (small_icon, type_name_raw) = if is_dir {
            // Query a real directory (temp dir or C:\Windows) to guarantee the genuine Windows 11 folder icon
            let sample_dir = std::env::temp_dir();
            let sample_str = sample_dir.to_string_lossy().to_string();
            let (ic, tn) = extract_shell_icon_and_type(&sample_str, true, false, false);
            if ic.is_some() {
                (ic, tn)
            } else {
                extract_shell_icon_and_type("folder", true, false, true)
            }
        } else {
            extract_shell_icon_and_type(&dummy_name, false, false, true)
        };
        let (large_icon, _) = if is_dir {
            let sample_dir = std::env::temp_dir();
            let sample_str = sample_dir.to_string_lossy().to_string();
            let (ic, _) = extract_shell_icon_and_type(&sample_str, true, true, false);
            if ic.is_some() {
                (ic, String::new())
            } else {
                extract_shell_icon_and_type("folder", true, true, true)
            }
        } else {
            extract_shell_icon_and_type(&dummy_name, false, true, true)
        };

        let fallback_type = if is_dir {
            "ファイル フォルダー".to_string()
        } else if ext.is_empty() {
            "ファイル".to_string()
        } else {
            format!("{} ファイル", ext.to_ascii_uppercase())
        };

        let info = ShellTypeInfo {
            small_icon,
            large_icon,
            type_name: if type_name_raw.is_empty() {
                fallback_type
            } else {
                type_name_raw
            },
        };
        self.type_cache.insert(key, info.clone());
        info
    }

    pub fn get_real_path_icon(&self, real_path: &str) -> Option<String> {
        let key = real_path.to_ascii_lowercase();
        if let Some(existing) = self.path_icon_cache.get(&key) {
            return Some(existing);
        }
        let (icon, _) = extract_shell_icon_and_type(real_path, true, false, false);
        if let Some(ref url) = icon {
            self.path_icon_cache.insert(key, url.clone());
        }
        icon
    }

    pub fn get_real_path_icon_large(&self, real_path: &str) -> Option<String> {
        let key = real_path.to_ascii_lowercase();
        if let Some(existing) = self.large_path_icon_cache.get(&key) {
            return Some(existing);
        }
        let (icon, _) = extract_shell_icon_and_type(real_path, true, true, false);
        if let Some(ref url) = icon {
            self.large_path_icon_cache.insert(key, url.clone());
        }
        icon
    }
}

fn thumbnail_shares() -> &'static dashmap::DashSet<String> {
    static SHARES: OnceLock<dashmap::DashSet<String>> = OnceLock::new();
    SHARES.get_or_init(dashmap::DashSet::new)
}

/// Permits thumbnails from the network share of `dir` after the user opened a folder on it.
pub fn allow_thumbnail_share(dir: &str) {
    if let Some(share) = unc_share_key(dir) {
        thumbnail_shares().insert(share);
    }
}

/// The thumbnail protocol takes its path from a URL, which embedded preview content could also
/// request. Refuse anything but plain local files and shares the user already browsed: touching an
/// arbitrary UNC path would send the user's credentials to a foreign SMB server.
pub fn is_thumbnail_allowed(path: &str) -> bool {
    if !is_plain_absolute_path(path) || path.starts_with("\\\\.\\") {
        return false;
    }
    match unc_share_key(path) {
        Some(share) => thumbnail_shares().contains(&share),
        None => true,
    }
}

/// Native Windows Shell thumbnail LRU cache (stores raw PNG bytes for custom protocol & data URL).
pub struct ThumbnailCache {
    cache: BoundedLru<String, Option<Arc<Vec<u8>>>>,
}

impl ThumbnailCache {
    pub fn new() -> Self {
        Self {
            cache: BoundedLru::new(1500),
        }
    }

    pub fn get_thumbnail_png(&self, path: &str, modified_ms: i64, size: u32) -> Option<Arc<Vec<u8>>> {
        let clamped = size.clamp(32, 256);
        let key = format!("{}|{}|{}", path.to_ascii_lowercase(), modified_ms, clamped);
        if let Some(hit) = self.cache.get(&key) {
            return hit;
        }
        let result = extract_shell_thumbnail_png(path, clamped).map(Arc::new);
        self.cache.insert(key, result.clone());
        result
    }

    pub fn get_thumbnail(&self, path: &str, modified_ms: i64, size: u32) -> Option<String> {
        let bytes = self.get_thumbnail_png(path, modified_ms, size)?;
        let b64 = base64::engine::general_purpose::STANDARD.encode(bytes.as_slice());
        Some(format!("data:image/png;base64,{}", b64))
    }
}

fn downscale_rgba(
    src_w: usize,
    src_h: usize,
    src: &[u8],
    max_dim: usize,
) -> (u32, u32, Vec<u8>) {
    if src_w <= max_dim && src_h <= max_dim {
        return (src_w as u32, src_h as u32, src.to_vec());
    }
    let scale = (max_dim as f64 / src_w as f64).min(max_dim as f64 / src_h as f64);
    let dst_w = ((src_w as f64 * scale).round() as usize).max(1);
    let dst_h = ((src_h as f64 * scale).round() as usize).max(1);
    let mut dst = vec![0u8; dst_w * dst_h * 4];

    for y in 0..dst_h {
        let sy0 = (y * src_h) / dst_h;
        let sy1 = (((y + 1) * src_h) / dst_h).max(sy0 + 1).min(src_h);
        for x in 0..dst_w {
            let sx0 = (x * src_w) / dst_w;
            let sx1 = (((x + 1) * src_w) / dst_w).max(sx0 + 1).min(src_w);
            let mut r = 0u64;
            let mut g = 0u64;
            let mut b = 0u64;
            let mut a = 0u64;
            let mut cnt = 0u64;
            for sy in sy0..sy1 {
                for sx in sx0..sx1 {
                    let idx = (sy * src_w + sx) * 4;
                    r += src[idx] as u64;
                    g += src[idx + 1] as u64;
                    b += src[idx + 2] as u64;
                    a += src[idx + 3] as u64;
                    cnt += 1;
                }
            }
            let out_idx = (y * dst_w + x) * 4;
            if let Some(rv) = r.checked_div(cnt) {
                dst[out_idx] = rv as u8;
                dst[out_idx + 1] = (g / cnt) as u8;
                dst[out_idx + 2] = (b / cnt) as u8;
                dst[out_idx + 3] = (a / cnt) as u8;
            }
        }
    }
    (dst_w as u32, dst_h as u32, dst)
}

/// Reads `height` rows of any GDI bitmap (color or monochrome) as top-down 32-bit BGRA. The
/// `BITMAPINFO` is rebuilt per call because `GetDIBits` writes back into it.
unsafe fn read_bitmap_bgra(hdc: HDC, hbm: HBITMAP, width: i32, height: i32) -> Option<Vec<u8>> {
    let len = usize::try_from(width)
        .ok()?
        .checked_mul(usize::try_from(height).ok()?)?
        .checked_mul(4)?;
    if len == 0 {
        return None;
    }
    let mut pixels = vec![0u8; len];
    let mut bi = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            biHeight: -height, // top-down
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    let lines = GetDIBits(
        hdc,
        hbm,
        0,
        height as u32,
        Some(pixels.as_mut_ptr().cast()),
        &mut bi,
        DIB_RGB_COLORS,
    );
    (lines == height).then_some(pixels)
}

unsafe fn bitmap_dimensions(hbm: HBITMAP) -> Option<(i32, i32)> {
    if hbm.is_invalid() {
        return None;
    }
    let mut bmp = BITMAP::default();
    let got = GetObjectW(
        hbm,
        std::mem::size_of::<BITMAP>() as i32,
        Some((&mut bmp as *mut BITMAP).cast()),
    );
    (got > 0 && bmp.bmWidth > 0 && bmp.bmHeight > 0).then_some((bmp.bmWidth, bmp.bmHeight))
}

fn bgra_to_rgba(pixels: &mut [u8]) {
    for px in pixels.as_chunks_mut::<4>().0 {
        px.swap(0, 2);
    }
}

fn has_alpha(pixels: &[u8]) -> bool {
    pixels.as_chunks::<4>().0.iter().any(|px| px[3] != 0)
}

fn hbitmap_to_png_bytes(hbitmap: HBITMAP, max_dim: u32) -> Option<Vec<u8>> {
    if hbitmap.is_invalid() {
        return None;
    }
    let rgba_result = unsafe {
        let hdc = CreateCompatibleDC(None);
        let result = if hdc.is_invalid() {
            None
        } else {
            let read = bitmap_dimensions(hbitmap).and_then(|(w, h)| {
                read_bitmap_bgra(hdc, hbitmap, w, h).map(|px| (w as usize, h as usize, px))
            });
            let _ = DeleteDC(hdc);
            read
        };
        let _ = DeleteObject(hbitmap);
        result
    };

    let (w, h, mut rgba) = rgba_result?;
    bgra_to_rgba(&mut rgba);
    if !has_alpha(&rgba) {
        for px in rgba.as_chunks_mut::<4>().0 {
            px[3] = 255;
        }
    }
    let (fw, fh, scaled) = downscale_rgba(w, h, &rgba, max_dim as usize);
    Some(encode_png(fw, fh, &scaled))
}

/// Extracts an image or video thumbnail as raw PNG bytes using Windows' native Shell Thumbnail Cache.
pub fn extract_shell_thumbnail_png(target_path: &str, size: u32) -> Option<Vec<u8>> {
    let _com = ComGuard::init_sta();
    let wide = to_wide_null(target_path);
    let factory: IShellItemImageFactory =
        unsafe { SHCreateItemFromParsingName(PCWSTR(wide.as_ptr()), None).ok()? };
    let dim = SIZE {
        cx: size as i32,
        cy: size as i32,
    };
    let hbitmap = unsafe {
        factory
            .GetImage(dim, SIIGBF_THUMBNAILONLY | SIIGBF_BIGGERSIZEOK)
            .ok()?
    };
    hbitmap_to_png_bytes(hbitmap, size)
}

fn extract_shell_icon_and_type(
    target_path: &str,
    is_dir: bool,
    large: bool,
    use_file_attributes: bool,
) -> (Option<String>, String) {
    let _com = ComGuard::init_sta();
    let wide = to_wide_null(target_path);
    let mut shfi = SHFILEINFOW::default();
    let attrs = if is_dir {
        FILE_ATTRIBUTE_DIRECTORY
    } else {
        FILE_ATTRIBUTE_NORMAL
    };
    let mut flags = SHGFI_ICON | SHGFI_TYPENAME;
    flags |= if large {
        SHGFI_LARGEICON
    } else {
        SHGFI_SMALLICON
    };
    if use_file_attributes {
        flags |= SHGFI_USEFILEATTRIBUTES;
    }

    let res = unsafe {
        SHGetFileInfoW(
            PCWSTR(wide.as_ptr()),
            attrs,
            Some(&mut shfi),
            std::mem::size_of::<SHFILEINFOW>() as u32,
            flags,
        )
    };
    let type_name = wide_buf_to_string(&shfi.szTypeName);
    if res == 0 || shfi.hIcon.is_invalid() {
        return (None, type_name);
    }

    (hicon_to_png_data_url(shfi.hIcon), type_name)
}

/// Combines the AND / XOR halves of a monochrome icon mask into RGBA.
fn monochrome_icon_to_rgba(mask_bgra: &[u8]) -> Vec<u8> {
    let half = mask_bgra.len() / 2;
    let (and_px, xor_px) = mask_bgra.split_at(half);
    let mut out = vec![0u8; half];
    for ((o, a), x) in out
        .as_chunks_mut::<4>()
        .0
        .iter_mut()
        .zip(and_px.as_chunks::<4>().0)
        .zip(xor_px.as_chunks::<4>().0)
    {
        *o = match (a[0] > 127, x[0] > 127) {
            (true, false) => [0, 0, 0, 0],     // screen shows through
            (true, true) => [0, 0, 0, 255],    // "invert screen" has no PNG equivalent
            (false, false) => [0, 0, 0, 255],  // black
            (false, true) => [255, 255, 255, 255], // white
        };
    }
    out
}

unsafe fn icon_bitmaps_to_rgba(info: &ICONINFO) -> Option<(u32, u32, Vec<u8>)> {
    let hdc = CreateCompatibleDC(None);
    if hdc.is_invalid() {
        return None;
    }
    let mask_dims = bitmap_dimensions(info.hbmMask);
    let result = if let Some((w, h)) = bitmap_dimensions(info.hbmColor) {
        read_bitmap_bgra(hdc, info.hbmColor, w, h).map(|mut pixels| {
            bgra_to_rgba(&mut pixels);
            if !has_alpha(&pixels) {
                // Legacy icon without an alpha channel: transparency comes from the AND mask,
                // which is only usable when it covers the whole color bitmap.
                let mask = match mask_dims {
                    Some((mw, mh)) if mw == w && mh >= h => {
                        read_bitmap_bgra(hdc, info.hbmMask, w, h)
                    }
                    _ => None,
                };
                match mask {
                    Some(mask) => {
                        for (px, m) in pixels
                            .as_chunks_mut::<4>()
                            .0
                            .iter_mut()
                            .zip(mask.as_chunks::<4>().0)
                        {
                            px[3] = if m[0] > 127 { 0 } else { 255 };
                        }
                    }
                    None => {
                        for px in pixels.as_chunks_mut::<4>().0 {
                            px[3] = 255;
                        }
                    }
                }
            }
            (w as u32, h as u32, pixels)
        })
    } else if let Some((w, h2)) = mask_dims.filter(|(_, h2)| h2 % 2 == 0) {
        // Monochrome icon: no color bitmap, the mask holds AND (top) and XOR (bottom) halves
        read_bitmap_bgra(hdc, info.hbmMask, w, h2)
            .map(|mask| (w as u32, (h2 / 2) as u32, monochrome_icon_to_rgba(&mask)))
    } else {
        None
    };
    let _ = DeleteDC(hdc);
    result
}

/// Converts a Win32 HICON into a PNG data URL and destroys the HICON.
pub fn hicon_to_png_data_url(hicon: HICON) -> Option<String> {
    if hicon.is_invalid() {
        return None;
    }
    let rgba_result = unsafe {
        let mut icon_info = ICONINFO::default();
        let result = if GetIconInfo(hicon, &mut icon_info).is_ok() {
            let rgba = icon_bitmaps_to_rgba(&icon_info);
            if !icon_info.hbmColor.is_invalid() {
                let _ = DeleteObject(icon_info.hbmColor);
            }
            if !icon_info.hbmMask.is_invalid() {
                let _ = DeleteObject(icon_info.hbmMask);
            }
            rgba
        } else {
            None
        };
        let _ = DestroyIcon(hicon);
        result
    };

    let (w, h, rgba) = rgba_result?;
    let png_bytes = encode_png(w, h, &rgba);
    let b64 = base64::engine::general_purpose::STANDARD.encode(png_bytes);
    Some(format!("data:image/png;base64,{}", b64))
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in data {
        crc ^= b as u32;
        for _ in 0..8 {
            crc = if (crc & 1) != 0 {
                (crc >> 1) ^ 0xEDB8_8320
            } else {
                crc >> 1
            };
        }
    }
    !crc
}

fn push_png_chunk(out: &mut Vec<u8>, tag: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    let start = out.len();
    out.extend_from_slice(tag);
    out.extend_from_slice(data);
    let c = crc32(&out[start..]);
    out.extend_from_slice(&c.to_be_bytes());
}

fn encode_png(w: u32, h: u32, rgba: &[u8]) -> Vec<u8> {
    use flate2::write::ZlibEncoder;
    use flate2::Compression;
    use std::io::Write;

    let row_bytes = (w as usize) * 4;
    let mut raw = Vec::with_capacity((row_bytes + 1) * (h as usize));
    for y in 0..(h as usize) {
        raw.push(0); // Filter type 0 (None)
        raw.extend_from_slice(&rgba[y * row_bytes..(y + 1) * row_bytes]);
    }

    let mut encoder = ZlibEncoder::new(Vec::with_capacity(raw.len() / 2), Compression::fast());
    let zlib = if encoder.write_all(&raw).is_ok() {
        encoder.finish().unwrap_or_else(|_| raw.clone())
    } else {
        raw
    };

    let mut png = Vec::with_capacity(zlib.len() + 64);
    png.extend_from_slice(b"\x89PNG\r\n\x1a\n");

    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&w.to_be_bytes());
    ihdr.extend_from_slice(&h.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]);
    push_png_chunk(&mut png, b"IHDR", &ihdr);
    push_png_chunk(&mut png, b"IDAT", &zlib);
    push_png_chunk(&mut png, b"IEND", &[]);
    png
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEMP_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let n = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "swift_explorer_test_{label}_{}_{n}",
                std::process::id()
            ));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).expect("create temp dir");
            Self(dir)
        }

        fn path_str(&self) -> String {
            self.0.to_string_lossy().to_string()
        }
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn create_rename_copy_move_delete_roundtrip() {
        let root = TempDirGuard::new("ops");
        let root_s = root.path_str();

        // Create folder & file
        let f_res = create_folder(&root_s, "alpha").expect("create folder");
        assert!(f_res.ok);
        let alpha = root.0.join("alpha");
        assert!(alpha.is_dir());

        let file_res = create_file(&root_s, "note.txt").expect("create file");
        assert!(file_res.ok);
        let note = root.0.join("note.txt");
        fs::write(&note, b"hello").expect("write");

        // Duplicate file creation fails cleanly
        assert!(create_file(&root_s, "note.txt").is_err());
        assert!(create_folder(&root_s, "   ").is_err());

        // Rename file
        let ren = rename_item(&note.to_string_lossy(), "renamed.txt").expect("rename");
        assert_eq!(ren.pairs.len(), 1);
        let renamed = root.0.join("renamed.txt");
        assert!(renamed.is_file());
        assert!(!note.exists());

        // Copy into same directory generates unique copy name
        let cp = copy_or_move_items(vec![renamed.to_string_lossy().to_string()], &root_s, false)
            .expect("copy");
        assert_eq!(cp.affected.len(), 1);
        assert_ne!(cp.affected[0], renamed.to_string_lossy());
        assert!(Path::new(&cp.affected[0]).is_file());

        // Moving folder into itself is rejected
        assert!(copy_or_move_items(
            vec![alpha.to_string_lossy().to_string()],
            &alpha.to_string_lossy(),
            true
        )
        .is_err());

        // Exact pair move into subfolder and back
        let moved_path = alpha.join("renamed.txt");
        let mv = move_exact_pairs(vec![(
            renamed.to_string_lossy().to_string(),
            moved_path.to_string_lossy().to_string(),
        )])
        .expect("move exact");
        assert_eq!(mv.pairs.len(), 1);
        assert!(moved_path.is_file());
        assert!(!renamed.exists());

        // Permanent delete removes files and folders
        let del = delete_items(vec![alpha.to_string_lossy().to_string()], true).expect("delete");
        assert!(del.ok);
        assert!(!alpha.exists());
    }

    #[test]
    fn downscale_rgba_and_png_encoding_produce_valid_png_signature() {
        let rgba = vec![255u8; 4 * 4 * 4];
        let (w, h, scaled) = downscale_rgba(4, 4, &rgba, 2);
        assert_eq!((w, h), (2, 2));
        assert_eq!(scaled.len(), 2 * 2 * 4);
        assert!(scaled.iter().all(|&b| b == 255));

        let png = encode_png(w, h, &scaled);
        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
        assert!(png.windows(4).any(|w| w == b"IHDR"));
        assert!(png.windows(4).any(|w| w == b"IDAT"));
        assert!(png.windows(4).any(|w| w == b"IEND"));
    }

    #[test]
    fn cyclic_move_exact_pairs_and_reverse_undo_succeed() {
        let root = TempDirGuard::new("cyclic");
        let f1 = root.0.join("01.txt");
        let f2 = root.0.join("02.txt");
        let f3 = root.0.join("03.txt");
        fs::write(&f1, b"one").expect("write 1");
        fs::write(&f2, b"two").expect("write 2");
        fs::write(&f3, b"three").expect("write 3");

        let forward = vec![
            (f1.to_string_lossy().to_string(), f2.to_string_lossy().to_string()),
            (f2.to_string_lossy().to_string(), f3.to_string_lossy().to_string()),
            (f3.to_string_lossy().to_string(), f1.to_string_lossy().to_string()),
        ];
        move_exact_pairs(forward.clone()).expect("cyclic forward");
        assert_eq!(fs::read_to_string(&f2).unwrap(), "one");
        assert_eq!(fs::read_to_string(&f3).unwrap(), "two");
        assert_eq!(fs::read_to_string(&f1).unwrap(), "three");

        let reverse: Vec<(String, String)> =
            forward.into_iter().rev().map(|(a, b)| (b, a)).collect();
        move_exact_pairs(reverse).expect("cyclic undo");
        assert_eq!(fs::read_to_string(&f1).unwrap(), "one");
        assert_eq!(fs::read_to_string(&f2).unwrap(), "two");
        assert_eq!(fs::read_to_string(&f3).unwrap(), "three");
    }

    #[test]
    fn create_and_rename_reject_traversal_and_reserved_names() {
        let root = TempDirGuard::new("validate");
        let root_s = root.path_str();
        assert!(create_folder(&root_s, "..\\escape").is_err());
        assert!(create_file(&root_s, "CON.txt").is_err());

        let valid = root.0.join("ok.txt");
        fs::write(&valid, b"ok").expect("write");
        assert!(rename_item(&valid.to_string_lossy(), "..\\escaped.txt").is_err());
        assert!(rename_item(&valid.to_string_lossy(), "NUL").is_err());
        assert!(valid.is_file());
    }

    #[test]
    fn rename_and_exact_moves_never_overwrite() {
        let root = TempDirGuard::new("no_overwrite");
        let a = root.0.join("a.txt");
        let b = root.0.join("b.txt");
        fs::write(&a, b"a").expect("write a");
        fs::write(&b, b"b").expect("write b");
        let s = |p: &Path| p.to_string_lossy().to_string();

        assert!(rename_item(&s(&a), "B.TXT").is_err());
        assert_eq!(fs::read_to_string(&b).unwrap(), "b");
        // Case-only rename is allowed
        rename_item(&s(&a), "A.TXT").expect("case rename");

        let c = root.0.join("c.txt");
        assert!(move_exact_pairs(vec![(s(&a), s(&c)), (s(&b), s(&root.0.join("C.txt")))]).is_err());
        assert!(a.is_file() && b.is_file() && !c.exists());
        assert!(move_exact_pairs(vec![(s(&a), s(&b))]).is_err());
        assert_eq!(fs::read_to_string(&b).unwrap(), "b");
    }

    #[test]
    fn swapping_names_of_maximum_length_works() {
        let root = TempDirGuard::new("longswap");
        let a = root.0.join("a".repeat(250));
        let b = root.0.join("b".repeat(250));
        fs::write(to_win32_extended_path_buf(&a), b"a").expect("write a");
        fs::write(to_win32_extended_path_buf(&b), b"b").expect("write b");
        let (sa, sb) = (a.to_string_lossy().to_string(), b.to_string_lossy().to_string());
        move_exact_pairs(vec![(sa.clone(), sb.clone()), (sb, sa)]).expect("swap");
        assert_eq!(fs::read_to_string(to_win32_extended_path_buf(&a)).unwrap(), "b");
        assert_eq!(fs::read_to_string(to_win32_extended_path_buf(&b)).unwrap(), "a");
        remove_dir_all_force(&root.0).expect("cleanup long names");
    }

    #[test]
    fn shell_entry_points_reject_uris_and_missing_paths() {
        assert!(open_path_with_hwnd(0, "ms-settings:display").is_err());
        assert!(open_path_with_hwnd(0, "C:\\__no_such_swift_item__.txt").is_err());
        assert!(open_in_windows_explorer("shell:startup").is_err());
        assert!(open_terminal("C:\\__no_such_swift_dir__\\x; calc").is_err());
        assert!(show_properties("relative.txt").is_err());
    }

    #[test]
    fn thumbnails_are_limited_to_local_files_and_browsed_shares() {
        assert!(is_thumbnail_allowed("C:\\pics\\a.png"));
        assert!(!is_thumbnail_allowed("\\\\evil-host\\share\\a.png"));
        assert!(!is_thumbnail_allowed("http://example.com/a.png"));
        assert!(!is_thumbnail_allowed(""));
        allow_thumbnail_share("\\\\nas-host\\Photos\\2026");
        assert!(is_thumbnail_allowed("\\\\NAS-HOST\\photos\\b.png"));
        assert!(!is_thumbnail_allowed("\\\\nas-host\\other\\b.png"));
    }

    #[test]
    fn monochrome_icon_mask_is_split_into_and_xor_halves() {
        let w = [255u8, 255, 255, 0];
        let k = [0u8, 0, 0, 0];
        // two pixels: AND = [transparent, opaque], XOR = [0, white]
        let mask: Vec<u8> = [w, k, k, w].concat();
        assert_eq!(
            monochrome_icon_to_rgba(&mask),
            [[0u8, 0, 0, 0], [255, 255, 255, 255]].concat()
        );
    }
}
