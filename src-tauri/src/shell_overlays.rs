use std::cell::RefCell;
use std::collections::HashMap;
use std::path::Path;
use std::rc::Rc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use dashmap::DashMap;
use serde::{Deserialize, Serialize};
use windows::core::{Interface, PCWSTR, PWSTR};
use windows::Win32::Foundation::S_OK;
use windows::Win32::Storage::FileSystem::{
    GetFileAttributesW, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_NORMAL, INVALID_FILE_ATTRIBUTES,
};
use windows::Win32::System::Com::{
    CLSIDFromString, CoCreateInstance, CLSCTX_INPROC_SERVER,
};
use windows::Win32::System::Registry::{
    RegCloseKey, RegEnumKeyExW, RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_LOCAL_MACHINE,
    KEY_READ,
};
use windows::Win32::UI::Shell::{
    ExtractIconExW, IShellIconOverlayIdentifier, SHGetFileInfoW, ISIOI_ICONFILE, ISIOI_ICONINDEX,
    SHFILEINFOW, SHGFI_ADDOVERLAYS, SHGFI_ICON, SHGFI_LARGEICON, SHGFI_OVERLAYINDEX,
    SHGFI_SMALLICON,
};
use windows::Win32::UI::WindowsAndMessaging::{
    DestroyIcon, LoadImageW, HICON, IMAGE_ICON, LR_DEFAULTSIZE, LR_LOADFROMFILE,
};

use crate::lru_cache::BoundedLru;
use crate::shell_ops::hicon_to_png_data_url;
use crate::win32_util::{normalize_win_path_key, to_wide_null, wide_buf_to_string};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemOverlayResult {
    /// Complete composited Windows icon (includes overlay or per-file custom icon like .exe/.lnk).
    pub icon_url: Option<String>,
    /// Standalone overlay icon from IShellIconOverlayIdentifier (handles overlays beyond Windows' 15-slot limit).
    pub overlay_url: Option<String>,
}

struct LoadedOverlayHandler {
    _name: String,
    priority: i32,
    reg_order: usize,
    handler: IShellIconOverlayIdentifier,
    small_icon_url: Option<String>,
    large_icon_url: Option<String>,
}

thread_local! {
    /// Handlers are apartment-bound COM objects, so they live on the overlay STA thread.
    static HANDLERS: RefCell<Option<Rc<Vec<LoadedOverlayHandler>>>> = const { RefCell::new(None) };
}

/// Loads the registered handlers on first use. No borrow is held while loading: COM may pump
/// messages, which can re-enter this function through another queued job.
fn overlay_handlers() -> Rc<Vec<LoadedOverlayHandler>> {
    if let Some(loaded) = HANDLERS.with(|h| h.borrow().clone()) {
        return loaded;
    }
    let loaded = Rc::new(load_registered_overlay_handlers());
    HANDLERS.with(|h| *h.borrow_mut() = Some(loaded.clone()));
    loaded
}

fn cache_key(path: &str, large: bool) -> String {
    format!(
        "{}|{}",
        if large { "L" } else { "S" },
        normalize_win_path_key(Path::new(path))
    )
}

/// Icon overlay lookup (TortoiseGit, TortoiseSVN, OneDrive, Dropbox, shortcuts, per-file icons,
/// etc.) on a persistent, message-pumping STA.
pub struct ShellOverlayManager {
    cache: Arc<BoundedLru<String, ItemOverlayResult>>,
    /// Bumped by every invalidation so a lookup already in progress does not cache a stale icon
    epoch: Arc<AtomicU64>,
    pane_generations: Arc<DashMap<String, u64>>,
}

impl ShellOverlayManager {
    pub fn new() -> Self {
        Self {
            cache: Arc::new(BoundedLru::new(4000)),
            epoch: Arc::new(AtomicU64::new(0)),
            pane_generations: Arc::new(DashMap::new()),
        }
    }

    pub fn bump_generation(&self, pane_id: &str, generation: u64) {
        if !pane_id.is_empty() && generation > 0 {
            self.pane_generations
                .entry(pane_id.to_string())
                .and_modify(|g| {
                    if generation > *g {
                        *g = generation;
                    }
                })
                .or_insert(generation);
        }
    }

    pub async fn get_overlays(
        &self,
        pane_id: String,
        generation: u64,
        paths: Vec<String>,
        large: bool,
    ) -> Result<HashMap<String, ItemOverlayResult>, String> {
        if paths.is_empty() {
            return Ok(HashMap::new());
        }
        self.bump_generation(&pane_id, generation);

        // Fast-path: return immediately if every path is already cached
        let mut all_hit = true;
        let mut fast_map = HashMap::new();
        for p in &paths {
            if let Some(hit) = self.cache.get(&cache_key(p, large)) {
                if hit.icon_url.is_some() || hit.overlay_url.is_some() {
                    fast_map.insert(p.clone(), hit);
                }
            } else {
                all_hit = false;
                break;
            }
        }
        if all_hit {
            return Ok(fast_map);
        }

        let cache = self.cache.clone();
        let epoch = self.epoch.clone();
        let generations = self.pane_generations.clone();
        let (reply_tx, reply_rx) = tokio::sync::oneshot::channel();
        // Starting the STA thread the first time blocks briefly, so keep it off the async workers
        let posted = tokio::task::spawn_blocking(move || {
            crate::sta_host::overlay().post(move || {
                let is_stale = || {
                    !pane_id.is_empty()
                        && generation > 0
                        && generations.get(&pane_id).is_some_and(|cur| *cur > generation)
                };
                let mut results = HashMap::new();
                for path in paths {
                    if is_stale() {
                        break;
                    }
                    let key = cache_key(&path, large);
                    let item = cache.get(&key).unwrap_or_else(|| {
                        let started = epoch.load(Ordering::Acquire);
                        let item =
                            resolve_item_icon_and_overlay(&path, large, &overlay_handlers());
                        if epoch.load(Ordering::Acquire) == started {
                            cache.insert(key, item.clone());
                        }
                        item
                    });
                    if item.icon_url.is_some() || item.overlay_url.is_some() {
                        results.insert(path, item);
                    }
                }
                let _ = reply_tx.send(results);
            })
        })
        .await
        .map_err(|e| format!("Task error: {}", e))?;
        if !posted {
            return Err("オーバーレイワーカースレッドエラー".to_string());
        }
        reply_rx
            .await
            .map_err(|_| "オーバーレイ応答待機エラー".to_string())
    }

    /// Drops cached icons of `paths`, everything below them, and their parent folders (whose own
    /// overlay summarizes the state of their contents).
    pub fn invalidate(&self, paths: &[String]) {
        self.epoch.fetch_add(1, Ordering::AcqRel);
        if paths.is_empty() {
            self.cache.clear();
            return;
        }
        let keys: Vec<String> = paths
            .iter()
            .map(|p| normalize_win_path_key(Path::new(p)))
            .collect();
        let is_self_or_below = |path: &str, root: &str| {
            path.strip_prefix(root)
                .is_some_and(|rest| rest.is_empty() || root.ends_with('\\') || rest.starts_with('\\'))
        };
        self.cache.retain(|k, _| {
            let path = k.get(2..).unwrap_or(k);
            !keys
                .iter()
                .any(|key| is_self_or_below(path, key) || is_self_or_below(key, path))
        });
    }
}

fn has_unique_file_icon(path: &str) -> bool {
    let ext = Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    matches!(
        ext.as_str(),
        "exe" | "lnk" | "ico" | "cur" | "ani" | "url" | "msi" | "scr"
    )
}

fn resolve_item_icon_and_overlay(
    path: &str,
    large: bool,
    handlers: &[LoadedOverlayHandler],
) -> ItemOverlayResult {
    let wide = to_wide_null(path);
    let raw_attrs = unsafe { GetFileAttributesW(PCWSTR(wide.as_ptr())) };
    if raw_attrs == INVALID_FILE_ATTRIBUTES {
        return ItemOverlayResult::default();
    }

    let is_dir = (raw_attrs & FILE_ATTRIBUTE_DIRECTORY.0) != 0;
    let file_attr = if is_dir {
        FILE_ATTRIBUTE_DIRECTORY
    } else {
        FILE_ATTRIBUTE_NORMAL
    };

    // 1. Query Windows Shell directly with SHGFI_ADDOVERLAYS | SHGFI_OVERLAYINDEX
    let mut shfi = SHFILEINFOW::default();
    let mut flags = SHGFI_ICON | SHGFI_ADDOVERLAYS | SHGFI_OVERLAYINDEX;
    flags |= if large {
        SHGFI_LARGEICON
    } else {
        SHGFI_SMALLICON
    };

    let res = unsafe {
        SHGetFileInfoW(
            PCWSTR(wide.as_ptr()),
            file_attr,
            Some(&mut shfi),
            std::mem::size_of::<SHFILEINFOW>() as u32,
            flags,
        )
    };

    let mut out = ItemOverlayResult::default();
    let mut shell_applied_overlay = false;

    if res != 0 && !shfi.hIcon.is_invalid() {
        let overlay_idx = ((shfi.iIcon as u32) >> 24) & 0xFF;
        shell_applied_overlay = overlay_idx != 0;

        // Keep the Windows composited icon if an overlay was applied OR for per-file icons (.exe/.lnk/.ico)
        if shell_applied_overlay || (!is_dir && has_unique_file_icon(path)) {
            out.icon_url = hicon_to_png_data_url(shfi.hIcon);
        } else {
            unsafe {
                let _ = DestroyIcon(shfi.hIcon);
            }
        }
    }

    // 2. If Windows' 15-slot overlay table didn't apply an overlay, query registered
    //    IShellIconOverlayIdentifier handlers directly (covers TortoiseGit, OneDrive, Dropbox, etc. beyond slot 15!).
    //    Call the raw COM vtable directly so we distinguish exact S_OK (0) from S_FALSE (1).
    if !shell_applied_overlay && !handlers.is_empty() {
        for h in handlers {
            let hr = unsafe {
                (Interface::vtable(&h.handler).IsMemberOf)(
                    Interface::as_raw(&h.handler),
                    PCWSTR(wide.as_ptr()),
                    raw_attrs,
                )
            };
            if hr == S_OK {
                out.overlay_url = if large {
                    h.large_icon_url.clone().or_else(|| h.small_icon_url.clone())
                } else {
                    h.small_icon_url.clone().or_else(|| h.large_icon_url.clone())
                };
                if out.overlay_url.is_some() {
                    break;
                }
            }
        }
    }

    out
}

fn load_registered_overlay_handlers() -> Vec<LoadedOverlayHandler> {
    let subkey = to_wide_null(
        "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\ShellIconOverlayIdentifiers",
    );
    let mut root_key = HKEY::default();
    if unsafe {
        RegOpenKeyExW(
            HKEY_LOCAL_MACHINE,
            PCWSTR(subkey.as_ptr()),
            0,
            KEY_READ,
            &mut root_key,
        )
    }
    .is_err()
    {
        return Vec::new();
    }

    let mut entries: Vec<(String, String)> = Vec::new();
    let mut index: u32 = 0;

    loop {
        let mut name_buf = [0u16; 260];
        let mut name_len = name_buf.len() as u32;
        let enum_res = unsafe {
            RegEnumKeyExW(
                root_key,
                index,
                PWSTR(name_buf.as_mut_ptr()),
                &mut name_len,
                None,
                PWSTR::null(),
                None,
                None,
            )
        };
        if enum_res.is_err() {
            break;
        }
        index += 1;
        let sub_name = String::from_utf16_lossy(&name_buf[..name_len as usize]);

        let sub_wide = to_wide_null(&sub_name);
        let mut child_key = HKEY::default();
        if unsafe {
            RegOpenKeyExW(
                root_key,
                PCWSTR(sub_wide.as_ptr()),
                0,
                KEY_READ,
                &mut child_key,
            )
        }
        .is_ok()
        {
            let mut val_buf = [0u16; 128];
            let mut val_bytes = (val_buf.len() * 2) as u32;
            let q = unsafe {
                RegQueryValueExW(
                    child_key,
                    PCWSTR::null(),
                    None,
                    None,
                    Some(val_buf.as_mut_ptr().cast()),
                    Some(&mut val_bytes),
                )
            };
            unsafe {
                let _ = RegCloseKey(child_key);
            }
            if q.is_ok() && val_bytes >= 2 {
                let clsid_str = wide_buf_to_string(&val_buf);
                if clsid_str.starts_with('{') {
                    entries.push((sub_name, clsid_str));
                }
            }
        }
    }

    unsafe {
        let _ = RegCloseKey(root_key);
    }

    // Windows Explorer sorts overlay handler subkey names lexicographically
    entries.sort_by(|a, b| a.0.cmp(&b.0));

    let mut loaded = Vec::new();
    for (reg_order, (name, clsid_str)) in entries.into_iter().enumerate() {
        let clsid_wide = to_wide_null(&clsid_str);
        let Ok(clsid) = (unsafe { CLSIDFromString(PCWSTR(clsid_wide.as_ptr())) }) else {
            continue;
        };
        let Ok(handler) =
            (unsafe { CoCreateInstance::<_, IShellIconOverlayIdentifier>(&clsid, None, CLSCTX_INPROC_SERVER) })
        else {
            continue;
        };

        let mut icon_buf = [0u16; 520];
        let mut icon_index: i32 = 0;
        let mut icon_flags: u32 = 0;
        if unsafe {
            handler.GetOverlayInfo(
                &mut icon_buf,
                &mut icon_index,
                &mut icon_flags,
            )
        }
        .is_err()
        {
            continue;
        }

        let icon_file = wide_buf_to_string(&icon_buf);
        if icon_file.is_empty() || (icon_flags & ISIOI_ICONFILE) == 0 {
            continue;
        }
        let idx = if (icon_flags & ISIOI_ICONINDEX) != 0 {
            icon_index
        } else {
            0
        };

        let (small_icon_url, large_icon_url) = extract_overlay_icon_pair(&icon_file, idx);
        if small_icon_url.is_none() && large_icon_url.is_none() {
            continue;
        }

        let priority = unsafe { handler.GetPriority().unwrap_or(50) };

        loaded.push(LoadedOverlayHandler {
            _name: name,
            priority,
            reg_order,
            handler,
            small_icon_url,
            large_icon_url,
        });
    }

    // When several handlers claim a file, Windows prefers the lowest GetPriority() value and falls
    // back to registration order between equals
    loaded.sort_by_key(|h| (h.priority, h.reg_order));
    loaded
}

fn extract_overlay_icon_pair(icon_file: &str, index: i32) -> (Option<String>, Option<String>) {
    let wide = to_wide_null(icon_file);
    let mut large_h = HICON::default();
    let mut small_h = HICON::default();

    let count = unsafe {
        ExtractIconExW(
            PCWSTR(wide.as_ptr()),
            index,
            Some(&mut large_h),
            Some(&mut small_h),
            1,
        )
    };

    if count > 0 {
        let small_url = if !small_h.is_invalid() {
            hicon_to_png_data_url(small_h)
        } else {
            None
        };
        let large_url = if !large_h.is_invalid() {
            hicon_to_png_data_url(large_h)
        } else {
            None
        };
        if small_url.is_some() || large_url.is_some() {
            return (small_url, large_url);
        }
    }

    // Fallback for standalone .ico files via LoadImageW
    if icon_file.to_ascii_lowercase().ends_with(".ico") {
        let small_url = unsafe {
            LoadImageW(
                None,
                PCWSTR(wide.as_ptr()),
                IMAGE_ICON,
                16,
                16,
                LR_LOADFROMFILE,
            )
            .ok()
            .and_then(|h| hicon_to_png_data_url(HICON(h.0)))
        };
        let large_url = unsafe {
            LoadImageW(
                None,
                PCWSTR(wide.as_ptr()),
                IMAGE_ICON,
                32,
                32,
                LR_LOADFROMFILE | LR_DEFAULTSIZE,
            )
            .ok()
            .and_then(|h| hicon_to_png_data_url(HICON(h.0)))
        };
        return (small_url, large_url);
    }

    (None, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalidate_drops_descendants_and_ancestors_but_not_siblings() {
        let mgr = ShellOverlayManager::new();
        for p in ["C:\\W", "C:\\W\\Repo", "C:\\W\\Repo\\a.txt", "C:\\W\\Repo2"] {
            mgr.cache.insert(cache_key(p, false), ItemOverlayResult::default());
        }
        mgr.invalidate(&["c:\\w\\repo".to_string()]);
        let cached = |p: &str| mgr.cache.contains_key(&cache_key(p, false));
        assert!(!cached("C:\\W") && !cached("C:\\W\\Repo") && !cached("C:\\W\\Repo\\a.txt"));
        assert!(cached("C:\\W\\Repo2"));
    }
}
