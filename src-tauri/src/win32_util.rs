use std::ffi::{c_void, OsStr};
use std::fs;
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::fs::FileTypeExt;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use windows::core::{PCSTR, PCWSTR};
use windows::Win32::Foundation::FILETIME;
use windows::Win32::Globalization::{
    MultiByteToWideChar, WideCharToMultiByte, CP_ACP, MB_ERR_INVALID_CHARS,
};
use windows::Win32::Storage::FileSystem::{
    GetFileAttributesW, MoveFileExW, SetFileAttributesW, FILE_ATTRIBUTE_NORMAL,
    FILE_ATTRIBUTE_READONLY, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAGS_AND_ATTRIBUTES,
    INVALID_FILE_ATTRIBUTES, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH, MOVE_FILE_FLAGS,
};
use windows::Win32::System::Com::{
    CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT, COINIT_APARTMENTTHREADED,
    COINIT_MULTITHREADED,
};
use windows::Win32::System::Ole::{OleInitialize, OleUninitialize};
use windows::Win32::UI::Shell::Common::ITEMIDLIST;

const CP_SHIFT_JIS: u32 = 932;

/// Win32 error raised when a rename would cross volumes. This is the ONLY rename failure that may
/// be retried as copy + delete; any other failure (sharing violation, access denied, ...) must be
/// reported so a half-locked source tree is never partially deleted.
pub const ERROR_NOT_SAME_DEVICE: i32 = 17;
const ERROR_DIR_NOT_EMPTY: i32 = 145;

/// RAII guard for `CoInitializeEx` that only calls `CoUninitialize` when initialization succeeded.
pub struct ComGuard {
    should_uninit: bool,
}

impl ComGuard {
    pub fn init(mode: COINIT) -> Self {
        let hr = unsafe { CoInitializeEx(None, mode) };
        Self {
            should_uninit: hr.is_ok(),
        }
    }

    pub fn init_sta() -> Self {
        Self::init(COINIT_APARTMENTTHREADED)
    }

    pub fn init_mta() -> Self {
        Self::init(COINIT_MULTITHREADED)
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.should_uninit {
            unsafe {
                CoUninitialize();
            }
        }
    }
}

/// RAII guard for `OleInitialize` that only calls `OleUninitialize` when initialization succeeded.
pub struct OleGuard {
    should_uninit: bool,
}

impl OleGuard {
    pub fn init() -> Self {
        let hr = unsafe { OleInitialize(None) };
        Self {
            should_uninit: hr.is_ok(),
        }
    }
}

impl Drop for OleGuard {
    fn drop(&mut self) {
        if self.should_uninit {
            unsafe {
                OleUninitialize();
            }
        }
    }
}

#[inline]
pub fn to_wide_null(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}

#[inline]
pub fn wide_buf_to_string(buf: &[u16]) -> String {
    let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..len])
}

/// Convert a Windows FILETIME (100-ns intervals since 1601-01-01) to Unix epoch milliseconds.
#[inline]
pub fn filetime_to_unix_ms(ft: FILETIME) -> i64 {
    let ticks = ((ft.dwHighDateTime as u64) << 32) | (ft.dwLowDateTime as u64);
    const EPOCH_DIFF_TICKS: u64 = 116_444_736_000_000_000;
    if ticks <= EPOCH_DIFF_TICKS {
        return 0;
    }
    ((ticks - EPOCH_DIFF_TICKS) / 10_000) as i64
}

/// Returns an extended-length Windows path (`\\?\...` or `\\?\UNC\...`) when the path approaches
/// MAX_PATH (240+ chars) so Win32 APIs and `std::fs` operations succeed on deeply nested trees.
pub fn to_win32_extended_path(path: &str) -> String {
    let mut normalized = path.replace('/', "\\");
    // MAX_PATH is measured in UTF-16 code units, not UTF-8 bytes.
    if normalized.starts_with("\\\\?\\") || normalized.encode_utf16().count() <= 240 {
        return normalized;
    }
    // `\\?\` disables `.` / `..` resolution, so resolve them before adding the prefix.
    if normalized.split('\\').any(|c| c == "." || c == "..") {
        if let Ok(abs) = std::path::absolute(&normalized) {
            normalized = abs.to_string_lossy().into_owned();
        }
    }
    if let Some(unc_rest) = normalized.strip_prefix("\\\\") {
        format!("\\\\?\\UNC\\{}", unc_rest)
    } else if normalized.len() >= 2 && normalized.as_bytes()[1] == b':' {
        format!("\\\\?\\{}", normalized)
    } else {
        normalized
    }
}

pub fn to_win32_extended_path_buf(path: &Path) -> PathBuf {
    PathBuf::from(to_win32_extended_path(&path.to_string_lossy()))
}

pub fn make_search_pattern(dir: &str) -> Vec<u16> {
    let mut pattern = to_win32_extended_path(dir);
    if !pattern.ends_with('\\') {
        pattern.push('\\');
    }
    pattern.push('*');
    to_wide_null(&pattern)
}

const RESERVED_WIN_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// True for device names such as `CON`, `nul.txt`, `CON .txt` or `COM¹`.
pub fn is_reserved_win_name(name: &str) -> bool {
    let stem: String = name
        .split('.')
        .next()
        .unwrap_or(name)
        .trim_end_matches(' ')
        .chars()
        .map(|c| match c {
            '¹' => '1',
            '²' => '2',
            '³' => '3',
            other => other.to_ascii_uppercase(),
        })
        .collect();
    RESERVED_WIN_NAMES.contains(&stem.as_str())
}

/// Validates a single Windows file or folder name (not a path).
/// Rejects path separators, `..`, illegal characters, trailing dots/spaces, and reserved device names.
pub fn validate_win_filename(raw: &str) -> Result<&str, String> {
    let clean = raw.trim();
    if clean.is_empty() {
        return Err("名前を入力してください".to_string());
    }
    if clean == "." || clean == ".." {
        return Err("「.」や「..」は名前に使用できません".to_string());
    }
    if clean.contains('\\') || clean.contains('/') {
        return Err("名前にパス区切り文字（\\ や /）は使用できません".to_string());
    }
    if clean.chars().any(|c| {
        matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*') || (c as u32) < 0x20
    }) {
        return Err("使用できない文字（< > : \" / \\ | ? * 等）が含まれています".to_string());
    }
    if clean.ends_with('.') || clean.ends_with(' ') {
        return Err("名前の末尾にピリオドやスペースは使用できません".to_string());
    }
    if is_reserved_win_name(clean) {
        return Err(format!("「{}」は Windows の予約名のため使用できません", clean));
    }
    Ok(clean)
}

pub fn join_child_path(dir: &str, name: &str) -> String {
    let mut full = String::with_capacity(dir.len() + 1 + name.len());
    full.push_str(dir);
    if !dir.ends_with('\\') {
        full.push('\\');
    }
    full.push_str(name);
    full
}

/// Strictly decode bytes as Windows CP932 (Shift_JIS) using Win32 MultiByteToWideChar.
pub fn decode_cp932(bytes: &[u8]) -> Option<String> {
    if bytes.is_empty() {
        return Some(String::new());
    }
    let wide_len = unsafe { MultiByteToWideChar(CP_SHIFT_JIS, MB_ERR_INVALID_CHARS, bytes, None) };
    if wide_len <= 0 {
        return None;
    }
    let mut buf = vec![0u16; wide_len as usize];
    let written = unsafe {
        MultiByteToWideChar(CP_SHIFT_JIS, MB_ERR_INVALID_CHARS, bytes, Some(&mut buf))
    };
    if written <= 0 {
        return None;
    }
    String::from_utf16(&buf[..written as usize]).ok()
}

/// Decode a ZIP entry's raw filename bytes: valid UTF-8 is preserved; otherwise try CP932 (Shift_JIS).
pub fn decode_zip_name_bytes(raw: &[u8], fallback: &str) -> String {
    if let Ok(s) = std::str::from_utf8(raw) {
        return s.to_string();
    }
    decode_cp932(raw).unwrap_or_else(|| fallback.to_string())
}

/// Case-fold like NTFS does: one-to-one upper/lower mappings only, for all of Unicode.
fn fold_case(s: &str) -> String {
    s.chars()
        .map(|c| {
            let mut lower = c.to_lowercase();
            match (lower.next(), lower.next()) {
                (Some(l), None) => l,
                _ => c,
            }
        })
        .collect()
}

/// Normalize a Windows path for case-insensitive equality and prefix comparisons.
pub fn normalize_win_path_key(p: &Path) -> String {
    let s = p.to_string_lossy().replace('/', "\\");
    let stripped = s
        .strip_prefix("\\\\?\\UNC\\")
        .map(|rest| format!("\\\\{}", rest))
        .or_else(|| s.strip_prefix("\\\\?\\").map(|rest| rest.to_string()))
        .unwrap_or(s);

    if stripped.starts_with("\\\\") {
        let trimmed = stripped.trim_end_matches('\\');
        return fold_case(trimmed);
    }
    let trimmed = stripped.trim_end_matches('\\');
    if trimmed.len() == 2 && trimmed.as_bytes()[1] == b':' {
        return format!("{}\\", trimmed.to_ascii_lowercase());
    }
    fold_case(trimmed)
}

pub fn path_eq_ignore_case(a: &Path, b: &Path) -> bool {
    normalize_win_path_key(a) == normalize_win_path_key(b)
}

/// True if `child` is equal to `ancestor` or strictly inside `ancestor` (Windows case-insensitive).
pub fn path_starts_with_ignore_case(child: &Path, ancestor: &Path) -> bool {
    let c = normalize_win_path_key(child);
    let a = normalize_win_path_key(ancestor);
    if c == a {
        return true;
    }
    if a.ends_with('\\') {
        c.starts_with(&a)
    } else {
        c.starts_with(&a) && c.as_bytes().get(a.len()) == Some(&b'\\')
    }
}

/// Real on-disk location of `p`: junctions, symlinks, `..` and subst drives are resolved. Falls
/// back to the nearest existing ancestor, then to the input itself.
pub fn resolve_real_path(p: &Path) -> PathBuf {
    if let Ok(real) = fs::canonicalize(to_win32_extended_path_buf(p)) {
        return real;
    }
    match (p.parent(), p.file_name()) {
        (Some(parent), Some(name)) if !parent.as_os_str().is_empty() => {
            resolve_real_path(parent).join(name)
        }
        _ => p.to_path_buf(),
    }
}

/// Like [`resolve_real_path`] but keeps the final component unresolved, so a symlink is
/// identified by where the link itself lives rather than by its target.
pub fn resolve_item_location(p: &Path) -> PathBuf {
    match (p.parent(), p.file_name()) {
        (Some(parent), Some(name)) => resolve_real_path(parent).join(name),
        _ => p.to_path_buf(),
    }
}

/// True if `child` is `ancestor` or lives inside it, after resolving junctions / `..` on both.
pub fn is_inside_real(child: &Path, ancestor: &Path) -> bool {
    path_starts_with_ignore_case(child, ancestor)
        || path_starts_with_ignore_case(&resolve_real_path(child), &resolve_real_path(ancestor))
}

/// True if anything (including a broken symlink) already occupies `path`.
pub fn path_occupied(path: &Path) -> bool {
    fs::symlink_metadata(to_win32_extended_path_buf(path)).is_ok()
}

/// Only name-surrogate reparse points (symlinks, junctions) redirect elsewhere. OneDrive and other
/// cloud placeholders also carry `FILE_ATTRIBUTE_REPARSE_POINT` but are ordinary files / folders.
#[inline]
pub fn is_link_reparse(attrs: u32, reparse_tag: u32) -> bool {
    (attrs & FILE_ATTRIBUTE_REPARSE_POINT.0) != 0 && (reparse_tag & 0x2000_0000) != 0
}

/// A token that never repeats within this process and is unlikely to collide with another one.
pub fn unique_temp_token() -> String {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!(
        "{:x}_{:x}_{:x}",
        std::process::id(),
        millis,
        SEQ.fetch_add(1, Ordering::Relaxed)
    )
}

fn win_error_to_io(e: windows::core::Error) -> io::Error {
    let code = e.code().0 as u32;
    if (code >> 16) == 0x8007 {
        io::Error::from_raw_os_error((code & 0xFFFF) as i32)
    } else {
        io::Error::other(e.to_string())
    }
}

fn move_file_ex(src: &Path, dst: &Path, flags: MOVE_FILE_FLAGS) -> io::Result<()> {
    let src_w = to_wide_null(&to_win32_extended_path(&src.to_string_lossy()));
    let dst_w = to_wide_null(&to_win32_extended_path(&dst.to_string_lossy()));
    unsafe { MoveFileExW(PCWSTR(src_w.as_ptr()), PCWSTR(dst_w.as_ptr()), flags) }
        .map_err(win_error_to_io)
}

/// Rename that atomically fails when `dst` already exists. `std::fs::rename` silently replaces
/// existing files on Windows. Case-only renames of the same item still succeed.
pub fn rename_no_replace(src: &Path, dst: &Path) -> io::Result<()> {
    move_file_ex(src, dst, MOVE_FILE_FLAGS(0))
}

/// Atomically replaces `dst` with `tmp` via Win32 `MoveFileExW(MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)`.
pub fn replace_file_atomic_io(tmp: &Path, dst: &Path) -> io::Result<()> {
    move_file_ex(tmp, dst, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)
}

pub fn replace_file_atomic(tmp: &Path, dst: &Path) -> Result<(), String> {
    replace_file_atomic_io(tmp, dst).map_err(|e| format!("ファイル置換エラー: {}", e))
}

pub fn clear_readonly(path: &Path) {
    let wide = to_wide_null(&to_win32_extended_path(&path.to_string_lossy()));
    let attrs = unsafe { GetFileAttributesW(PCWSTR(wide.as_ptr())) };
    if attrs != INVALID_FILE_ATTRIBUTES && (attrs & FILE_ATTRIBUTE_READONLY.0) != 0 {
        let cleared = match attrs & !FILE_ATTRIBUTE_READONLY.0 {
            0 => FILE_ATTRIBUTE_NORMAL.0,
            v => v,
        };
        unsafe {
            let _ = SetFileAttributesW(PCWSTR(wide.as_ptr()), FILE_FLAGS_AND_ATTRIBUTES(cleared));
        }
    }
}

/// Removes a file or a symlink / junction itself, never touching a link's target.
pub fn remove_file_or_link(path: &Path) -> io::Result<()> {
    let ext = to_win32_extended_path_buf(path);
    let meta = fs::symlink_metadata(&ext)?;
    clear_readonly(&ext);
    if meta.file_type().is_symlink_dir() {
        fs::remove_dir(&ext)
    } else {
        fs::remove_file(&ext)
    }
}

/// `remove_dir_all` that also removes read-only entries (e.g. `.git` objects) and long paths.
/// Links are unlinked, never followed.
pub fn remove_dir_all_force(path: &Path) -> io::Result<()> {
    let ext = to_win32_extended_path_buf(path);
    for entry in fs::read_dir(&ext)? {
        let entry = entry?;
        let ty = entry.file_type()?;
        if ty.is_dir() {
            remove_dir_all_force(&entry.path())?;
        } else {
            remove_file_or_link(&entry.path())?;
        }
    }
    clear_readonly(&ext);
    // Virus scanners / indexers may keep just-deleted children pending for a moment.
    for _ in 0..10 {
        match fs::remove_dir(&ext) {
            Err(e) if e.raw_os_error() == Some(ERROR_DIR_NOT_EMPTY) => {
                std::thread::sleep(Duration::from_millis(20));
            }
            other => return other,
        }
    }
    fs::remove_dir(&ext)
}

/// Encodes `s` in the system ANSI code page (NUL terminated) for legacy shell structures.
pub fn to_ansi_null(s: &str) -> Vec<u8> {
    let wide = to_wide_null(s);
    let len = unsafe { WideCharToMultiByte(CP_ACP, 0, &wide, None, PCSTR::null(), None) };
    if len <= 0 {
        return vec![0];
    }
    let mut buf = vec![0u8; len as usize];
    let written = unsafe { WideCharToMultiByte(CP_ACP, 0, &wide, Some(&mut buf), PCSTR::null(), None) };
    if written <= 0 {
        return vec![0];
    }
    buf
}

/// `\\\\server\\share` (folded) when `path` is a UNC path, `None` for local paths.
pub fn unc_share_key(path: &str) -> Option<String> {
    let key = normalize_win_path_key(Path::new(path));
    let rest = key.strip_prefix("\\\\")?;
    let mut parts = rest.split('\\').filter(|p| !p.is_empty());
    let server = parts.next().unwrap_or_default();
    let share = parts.next().unwrap_or_default();
    Some(format!("\\\\{}\\{}", server, share))
}

/// True for a fully qualified path without `.` / `..` components (i.e. not a URI or relative path).
pub fn is_plain_absolute_path(path: &str) -> bool {
    let p = Path::new(path);
    p.is_absolute()
        && !p
            .components()
            .any(|c| matches!(c, Component::ParentDir | Component::CurDir))
}

/// Atomically write a file by writing to a sibling `.tmp` and replacing via Win32 MoveFileExW.
pub fn atomic_write_file(path: &Path, contents: &[u8]) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| format!("親ディレクトリが取得できません: {}", path.display()))?;
    fs::create_dir_all(parent).map_err(|e| format!("ディレクトリ作成エラー: {}", e))?;

    let tmp_path = parent.join(format!(".swifttmp_{}.tmp", unique_temp_token()));

    if let Err(e) = fs::write(&tmp_path, contents) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("一時ファイル書き込みエラー: {}", e));
    }

    if let Err(e) = replace_file_atomic(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(e);
    }
    Ok(())
}

pub fn unique_dest_path(dest_dir: &Path, file_name: &OsStr) -> PathBuf {
    let candidate = dest_dir.join(file_name);
    if !path_occupied(&candidate) {
        return candidate;
    }
    let name_str = file_name.to_string_lossy();
    let p = Path::new(name_str.as_ref());
    let stem = p
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| name_str.to_string());
    let ext = p
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();

    for i in 1..=9999 {
        let suffix = if i == 1 {
            " - コピー".to_string()
        } else {
            format!(" - コピー ({})", i)
        };
        let next = dest_dir.join(format!("{}{}{}", stem, suffix, ext));
        if !path_occupied(&next) {
            return next;
        }
    }
    dest_dir.join(format!("{}_{}{}", stem, unique_temp_token(), ext))
}

pub struct OwnedPidl(pub *mut ITEMIDLIST);

impl Drop for OwnedPidl {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                CoTaskMemFree(Some(self.0 as *const c_void));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn win_path_comparisons_handle_case_and_unc() {
        assert!(path_eq_ignore_case(
            Path::new("C:\\Work\\Sub\\"),
            Path::new("c:/work/sub")
        ));
        assert!(path_starts_with_ignore_case(
            Path::new("D:\\Alpha\\Beta\\Gamma"),
            Path::new("d:\\alpha")
        ));
        assert!(!path_starts_with_ignore_case(
            Path::new("D:\\Alpha2\\Beta"),
            Path::new("D:\\Alpha")
        ));
        assert!(path_eq_ignore_case(
            Path::new("\\\\Server\\Share\\Dir\\"),
            Path::new("\\\\server\\share\\dir")
        ));
    }

    #[test]
    fn cp932_decoding_works_for_japanese_shift_jis() {
        // "日本語.txt" in Shift_JIS: 93 FA 96 7B 8C EA 2E 74 78 74
        let sjis: &[u8] = &[0x93, 0xFA, 0x96, 0x7B, 0x8C, 0xEA, b'.', b't', b'x', b't'];
        assert_eq!(decode_cp932(sjis).as_deref(), Some("日本語.txt"));
        assert_eq!(decode_zip_name_bytes(sjis, "fallback"), "日本語.txt");
    }

    #[test]
    fn validate_win_filename_rejects_traversal_and_reserved_names() {
        assert!(validate_win_filename("report_2026.pdf").is_ok());
        assert!(validate_win_filename("日本語フォルダー").is_ok());
        assert!(validate_win_filename("").is_err());
        assert!(validate_win_filename("..").is_err());
        assert!(validate_win_filename("../evil.txt").is_err());
        assert!(validate_win_filename("sub\\name").is_err());
        assert!(validate_win_filename("bad:name").is_err());
        assert!(validate_win_filename("CON").is_err());
        assert!(validate_win_filename("nul.txt").is_err());
        assert!(validate_win_filename("COM1.log").is_err());
        assert!(validate_win_filename("CON .txt").is_err());
        assert!(validate_win_filename("com¹.txt").is_err());
        assert!(validate_win_filename("CONSOLE.txt").is_ok());
        assert!(validate_win_filename("trailing.").is_err());
    }

    #[test]
    fn path_keys_fold_non_ascii_case_and_extended_prefixes() {
        assert!(path_eq_ignore_case(
            Path::new("C:\\ÄÖ\\Ｆｕｌｌ"),
            Path::new("c:\\äö\\ｆＵＬＬ")
        ));
        assert_eq!(normalize_win_path_key(Path::new("\\\\?\\C:\\")), "c:\\");
        assert_eq!(unc_share_key("\\\\Nas\\Pub\\a\\b").as_deref(), Some("\\\\nas\\pub"));
        assert_eq!(unc_share_key("C:\\a"), None);
        assert!(is_plain_absolute_path("C:\\a\\b.txt"));
        assert!(!is_plain_absolute_path("ms-settings:display"));
        assert!(!is_plain_absolute_path("C:\\a\\..\\b.txt"));
    }

    #[test]
    fn only_name_surrogate_tags_count_as_links() {
        let rp = FILE_ATTRIBUTE_REPARSE_POINT.0;
        assert!(is_link_reparse(rp, 0xA000_000C)); // symlink
        assert!(is_link_reparse(rp, 0xA000_0003)); // junction
        assert!(!is_link_reparse(rp, 0x9000_601A)); // OneDrive placeholder
        assert!(!is_link_reparse(0, 0xA000_000C));
    }

    #[test]
    fn rename_no_replace_refuses_existing_target_but_allows_case_change() {
        let base = std::env::temp_dir().join(format!("swift_rename_nr_{}", unique_temp_token()));
        fs::create_dir_all(&base).unwrap();
        let (a, b) = (base.join("a.txt"), base.join("b.txt"));
        fs::write(&a, b"a").unwrap();
        fs::write(&b, b"b").unwrap();
        assert!(rename_no_replace(&a, &b).is_err());
        assert_eq!(fs::read_to_string(&b).unwrap(), "b");
        rename_no_replace(&a, &base.join("A.TXT")).unwrap();
        let names: Vec<_> = fs::read_dir(&base)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        assert!(names.contains(&"A.TXT".to_string()));
        remove_dir_all_force(&base).unwrap();
    }

    #[test]
    fn remove_dir_all_force_deletes_readonly_files() {
        let base = std::env::temp_dir().join(format!("swift_rmro_{}", unique_temp_token()));
        fs::create_dir_all(base.join("objects")).unwrap();
        let f = base.join("objects").join("pack.idx");
        fs::write(&f, b"x").unwrap();
        let mut perm = fs::metadata(&f).unwrap().permissions();
        perm.set_readonly(true);
        fs::set_permissions(&f, perm).unwrap();
        remove_dir_all_force(&base).unwrap();
        assert!(!base.exists());
    }

    #[test]
    fn extended_path_handles_long_local_and_unc_paths() {
        // 100 Japanese characters are 300 UTF-8 bytes but only ~103 UTF-16 units
        let jp = format!("C:\\{}", "あ".repeat(100));
        assert_eq!(to_win32_extended_path(&jp), jp);
        let short = "C:\\Work\\file.txt";
        assert_eq!(to_win32_extended_path(short), short);

        let long_local = format!("C:\\{}", "a".repeat(260));
        assert!(to_win32_extended_path(&long_local).starts_with("\\\\?\\C:\\"));

        let long_unc = format!("\\\\server\\share\\{}", "b".repeat(260));
        assert!(to_win32_extended_path(&long_unc).starts_with("\\\\?\\UNC\\server\\share\\"));
    }
}
