use std::ffi::OsStr;
use std::fs;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;

use base64::Engine;
use dashmap::DashMap;
use windows::core::PCWSTR;
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits, GetObjectW, BITMAP, BITMAPINFO,
    BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
};
use windows::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_NORMAL,
};
use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
use windows::Win32::System::Registry::{
    RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ,
};
use windows::Win32::UI::Shell::{
    SHGetFileInfoW, ShellExecuteExW, ShellExecuteW, SEE_MASK_INVOKEIDLIST, SHELLEXECUTEINFOW,
    SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON, SHGFI_SMALLICON, SHGFI_TYPENAME,
    SHGFI_USEFILEATTRIBUTES,
};
use windows::Win32::UI::WindowsAndMessaging::{
    DestroyIcon, GetIconInfo, ICONINFO, SW_SHOWNORMAL,
};

use crate::models::{OpResult, ShellTypeInfo};

fn to_wide_null(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}

fn wide_buf_to_string(buf: &[u16]) -> String {
    let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..len])
}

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

pub fn open_path(path: &str) -> Result<(), String> {
    let verb = to_wide_null("open");
    let target = to_wide_null(path);
    let ret = unsafe {
        ShellExecuteW(
            None,
            PCWSTR(verb.as_ptr()),
            PCWSTR(target.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        )
    };
    if (ret.0 as isize) <= 32 {
        return Err(format!("ファイルを開けませんでした: {}", path));
    }
    Ok(())
}

pub fn open_in_windows_explorer(path: &str) -> Result<(), String> {
    let p = Path::new(path);
    let arg = if p.is_file() {
        format!("/select,\"{}\"", path)
    } else {
        format!("\"{}\"", path)
    };
    Command::new("explorer.exe")
        .raw_arg(arg)
        .spawn()
        .map_err(|e| format!("Explorer起動エラー: {}", e))?;
    Ok(())
}

pub fn open_terminal(dir_path: &str) -> Result<(), String> {
    if Command::new("wt.exe")
        .args(["-d", dir_path])
        .spawn()
        .is_ok()
    {
        return Ok(());
    }
    Command::new("powershell.exe")
        .args([
            "-NoExit",
            "-Command",
            &format!("Set-Location -LiteralPath '{}'", dir_path.replace('\'', "''")),
        ])
        .spawn()
        .map_err(|e| format!("ターミナル起動エラー: {}", e))?;
    Ok(())
}

pub fn show_properties(path: &str) -> Result<(), String> {
    let verb = to_wide_null("properties");
    let file = to_wide_null(path);
    let mut sei = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_INVOKEIDLIST,
        lpVerb: PCWSTR(verb.as_ptr()),
        lpFile: PCWSTR(file.as_ptr()),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };
    unsafe { ShellExecuteExW(&mut sei) }.map_err(|e| format!("プロパティ表示エラー: {}", e))
}

pub fn create_folder(parent: &str, name: &str) -> Result<OpResult, String> {
    let clean = name.trim();
    if clean.is_empty() {
        return Err("フォルダ名を入力してください".to_string());
    }
    let dest = Path::new(parent).join(clean);
    fs::create_dir(&dest).map_err(|e| format!("フォルダ作成エラー: {}", e))?;
    Ok(OpResult {
        ok: true,
        message: format!("フォルダを作成しました: {}", clean),
        affected: vec![dest.to_string_lossy().to_string()],
    })
}

pub fn create_file(parent: &str, name: &str) -> Result<OpResult, String> {
    let clean = name.trim();
    if clean.is_empty() {
        return Err("ファイル名を入力してください".to_string());
    }
    let dest = Path::new(parent).join(clean);
    if dest.exists() {
        return Err("同名のファイルがすでに存在します".to_string());
    }
    fs::File::create(&dest).map_err(|e| format!("ファイル作成エラー: {}", e))?;
    Ok(OpResult {
        ok: true,
        message: format!("ファイルを作成しました: {}", clean),
        affected: vec![dest.to_string_lossy().to_string()],
    })
}

pub fn rename_item(path: &str, new_name: &str) -> Result<OpResult, String> {
    let clean = new_name.trim();
    if clean.is_empty() {
        return Err("新しい名前を入力してください".to_string());
    }
    let src = Path::new(path);
    let parent = src.parent().ok_or("親フォルダが見つかりません")?;
    let dest = parent.join(clean);
    if src == dest {
        return Ok(OpResult {
            ok: true,
            message: "変更はありません".to_string(),
            affected: vec![path.to_string()],
        });
    }
    fs::rename(src, &dest).map_err(|e| format!("名前変更エラー: {}", e))?;
    Ok(OpResult {
        ok: true,
        message: format!("名前を変更しました: {}", clean),
        affected: vec![dest.to_string_lossy().to_string()],
    })
}

pub fn delete_items(paths: Vec<String>, permanent: bool) -> Result<OpResult, String> {
    if paths.is_empty() {
        return Ok(OpResult {
            ok: true,
            message: "対象がありません".to_string(),
            affected: vec![],
        });
    }
    if permanent {
        for p in &paths {
            let path = Path::new(p);
            if path.is_dir() {
                fs::remove_dir_all(path).map_err(|e| format!("削除エラー ({}): {}", p, e))?;
            } else if path.exists() {
                fs::remove_file(path).map_err(|e| format!("削除エラー ({}): {}", p, e))?;
            }
        }
        Ok(OpResult {
            ok: true,
            message: format!("{} 件を完全に削除しました", paths.len()),
            affected: paths,
        })
    } else {
        trash::delete_all(&paths).map_err(|e| format!("ゴミ箱への移動エラー: {}", e))?;
        Ok(OpResult {
            ok: true,
            message: format!("{} 件をゴミ箱に移動しました", paths.len()),
            affected: paths,
        })
    }
}

fn unique_dest_path(dest_dir: &Path, file_name: &OsStr) -> PathBuf {
    let candidate = dest_dir.join(file_name);
    if !candidate.exists() {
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
        if !next.exists() {
            return next;
        }
    }
    dest_dir.join(format!("{}_copy{}", stem, ext))
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| format!("フォルダ作成エラー: {}", e))?;
    for entry in fs::read_dir(src).map_err(|e| format!("読み込みエラー: {}", e))? {
        let entry = entry.map_err(|e| format!("エントリエラー: {}", e))?;
        let ty = entry.file_type().map_err(|e| format!("属性エラー: {}", e))?;
        let target = dst.join(entry.file_name());
        if ty.is_dir() {
            copy_dir_recursive(&entry.path(), &target)?;
        } else if ty.is_file() {
            fs::copy(entry.path(), &target).map_err(|e| format!("コピーエラー: {}", e))?;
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
    for src_str in &sources {
        let src = Path::new(src_str);
        if !src.exists() {
            continue;
        }
        let file_name = src.file_name().ok_or("ファイル名を取得できません")?;

        if src.is_dir() && dest_root.starts_with(src) {
            return Err(format!(
                "フォルダを自分自身の中に移動/コピーできません: {}",
                src_str
            ));
        }

        let target = if is_move {
            let direct = dest_root.join(file_name);
            if direct == src {
                continue;
            }
            if direct.exists() {
                unique_dest_path(dest_root, file_name)
            } else {
                direct
            }
        } else {
            unique_dest_path(dest_root, file_name)
        };

        if is_move {
            if fs::rename(src, &target).is_err() {
                if src.is_dir() {
                    copy_dir_recursive(src, &target)?;
                    fs::remove_dir_all(src).map_err(|e| format!("移動元削除エラー: {}", e))?;
                } else {
                    fs::copy(src, &target).map_err(|e| format!("コピーエラー: {}", e))?;
                    fs::remove_file(src).map_err(|e| format!("移動元削除エラー: {}", e))?;
                }
            }
        } else if src.is_dir() {
            copy_dir_recursive(src, &target)?;
        } else {
            fs::copy(src, &target).map_err(|e| format!("コピーエラー: {}", e))?;
        }
        affected.push(target.to_string_lossy().to_string());
    }

    let verb = if is_move { "移動" } else { "コピー" };
    Ok(OpResult {
        ok: true,
        message: format!("{} 件を{}しました", affected.len(), verb),
        affected,
    })
}

/// System icon & type-name cache (keyed by lowercase extension, "__dir__", "__file__", or real paths).
pub struct IconCache {
    type_cache: DashMap<String, ShellTypeInfo>,
    path_icon_cache: DashMap<String, String>,
}

impl IconCache {
    pub fn new() -> Self {
        Self {
            type_cache: DashMap::new(),
            path_icon_cache: DashMap::new(),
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
            return existing.clone();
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
            return Some(existing.clone());
        }
        let (icon, _) = extract_shell_icon_and_type(real_path, true, false, false);
        if let Some(ref url) = icon {
            self.path_icon_cache.insert(key, url.clone());
        }
        icon
    }
}

fn extract_shell_icon_and_type(
    target_path: &str,
    is_dir: bool,
    large: bool,
    use_file_attributes: bool,
) -> (Option<String>, String) {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
    }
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

    let hicon = shfi.hIcon;
    let rgba_result = unsafe {
        let mut icon_info = ICONINFO::default();
        if GetIconInfo(hicon, &mut icon_info).is_err() {
            let _ = DestroyIcon(hicon);
            return (None, type_name);
        }

        let mut bmp = BITMAP::default();
        let got = GetObjectW(
            icon_info.hbmColor,
            std::mem::size_of::<BITMAP>() as i32,
            Some((&mut bmp as *mut BITMAP).cast()),
        );

        let result = if got > 0 && bmp.bmWidth > 0 && bmp.bmHeight > 0 {
            let w = bmp.bmWidth as usize;
            let h = bmp.bmHeight as usize;
            let mut pixels = vec![0u8; w * h * 4];

            let mut bi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: bmp.bmWidth,
                    biHeight: -bmp.bmHeight, // top-down
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };

            let hdc = CreateCompatibleDC(None);
            let lines = GetDIBits(
                hdc,
                icon_info.hbmColor,
                0,
                bmp.bmHeight as u32,
                Some(pixels.as_mut_ptr().cast()),
                &mut bi,
                DIB_RGB_COLORS,
            );

            let mut any_alpha = false;
            if lines > 0 {
                for px in pixels.chunks_exact_mut(4) {
                    px.swap(0, 2); // BGRA -> RGBA
                    if px[3] != 0 {
                        any_alpha = true;
                    }
                }

                // If the color bitmap has no alpha channel (legacy icons), apply hbmMask for transparency!
                if !any_alpha && !icon_info.hbmMask.is_invalid() {
                    let mut mask_pixels = vec![0u8; w * h * 4];
                    let mask_lines = GetDIBits(
                        hdc,
                        icon_info.hbmMask,
                        0,
                        bmp.bmHeight as u32,
                        Some(mask_pixels.as_mut_ptr().cast()),
                        &mut bi,
                        DIB_RGB_COLORS,
                    );
                    if mask_lines > 0 {
                        for (px, mpx) in pixels
                            .chunks_exact_mut(4)
                            .zip(mask_pixels.chunks_exact(4))
                        {
                            // In icon AND mask: white (255) = transparent, black (0) = opaque
                            px[3] = if mpx[0] > 127 { 0 } else { 255 };
                        }
                    } else {
                        for px in pixels.chunks_exact_mut(4) {
                            px[3] = 255;
                        }
                    }
                }
            }

            let _ = DeleteDC(hdc);
            if lines > 0 {
                Some((w as u32, h as u32, pixels))
            } else {
                None
            }
        } else {
            None
        };

        if !icon_info.hbmColor.is_invalid() {
            let _ = DeleteObject(icon_info.hbmColor);
        }
        if !icon_info.hbmMask.is_invalid() {
            let _ = DeleteObject(icon_info.hbmMask);
        }
        let _ = DestroyIcon(hicon);
        result
    };

    let Some((w, h, rgba)) = rgba_result else {
        return (None, type_name);
    };
    let png_bytes = encode_uncompressed_png(w, h, &rgba);
    let b64 = base64::engine::general_purpose::STANDARD.encode(png_bytes);
    (Some(format!("data:image/png;base64,{}", b64)), type_name)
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

fn adler32(data: &[u8]) -> u32 {
    let mut a: u32 = 1;
    let mut b: u32 = 0;
    for &byte in data {
        a = (a + byte as u32) % 65521;
        b = (b + a) % 65521;
    }
    (b << 16) | a
}

fn push_png_chunk(out: &mut Vec<u8>, tag: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    let start = out.len();
    out.extend_from_slice(tag);
    out.extend_from_slice(data);
    let c = crc32(&out[start..]);
    out.extend_from_slice(&c.to_be_bytes());
}

fn encode_uncompressed_png(w: u32, h: u32, rgba: &[u8]) -> Vec<u8> {
    let row_bytes = (w as usize) * 4;
    let mut raw = Vec::with_capacity((row_bytes + 1) * (h as usize));
    for y in 0..(h as usize) {
        raw.push(0);
        raw.extend_from_slice(&rgba[y * row_bytes..(y + 1) * row_bytes]);
    }

    let mut zlib = Vec::with_capacity(raw.len() + 32);
    zlib.push(0x78);
    zlib.push(0x01);
    let mut offset = 0;
    while offset < raw.len() {
        let end = (offset + 65535).min(raw.len());
        let is_last = end == raw.len();
        let block = &raw[offset..end];
        let len = block.len() as u16;
        zlib.push(if is_last { 0x01 } else { 0x00 });
        zlib.extend_from_slice(&len.to_le_bytes());
        zlib.extend_from_slice(&(!len).to_le_bytes());
        zlib.extend_from_slice(block);
        offset = end;
    }
    zlib.extend_from_slice(&adler32(&raw).to_be_bytes());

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
