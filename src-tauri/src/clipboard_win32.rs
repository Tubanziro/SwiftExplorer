use std::ffi::c_void;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;

use windows::core::{implement, HRESULT, PCWSTR};
use windows::Win32::Foundation::{
    GlobalFree, BOOL, DRAGDROP_S_CANCEL, DRAGDROP_S_DROP, DRAGDROP_S_USEDEFAULTCURSORS, HANDLE,
    HGLOBAL, HWND, S_OK,
};
use windows::Win32::System::Com::IDataObject;
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard,
    RegisterClipboardFormatW, SetClipboardData,
};
use windows::Win32::System::Memory::{
    GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE, GMEM_ZEROINIT,
};
use windows::Win32::System::Ole::{
    DoDragDrop, IDropSource, IDropSource_Impl, CF_HDROP, DROPEFFECT, DROPEFFECT_COPY,
    DROPEFFECT_LINK, DROPEFFECT_MOVE,
};
use windows::Win32::System::SystemServices::{MK_LBUTTON, MK_RBUTTON, MODIFIERKEYS_FLAGS};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, ReleaseCapture, VK_CONTROL, VK_LBUTTON, VK_RBUTTON, VK_SHIFT,
};
use windows::Win32::UI::Shell::Common::ITEMIDLIST;
use windows::Win32::UI::Shell::{
    BHID_DataObject, DragQueryFileW, IShellFolder, IShellItemArray, SHBindToParent,
    SHCreateShellItemArrayFromIDLists, SHParseDisplayName, DROPFILES, HDROP,
};
use windows::Win32::UI::WindowsAndMessaging::SetForegroundWindow;

use crate::models::ClipboardFilesResult;
use crate::win32_util::{path_eq_ignore_case, to_wide_null, OleGuard, OwnedPidl};

fn open_clipboard_with_retry() -> Result<(), String> {
    let mut last_err = String::new();
    for attempt in 0..5 {
        match unsafe { OpenClipboard(HWND::default()) } {
            Ok(()) => return Ok(()),
            Err(e) => {
                last_err = format!("{}", e);
                if attempt < 4 {
                    std::thread::sleep(std::time::Duration::from_millis(15));
                }
            }
        }
    }
    Err(format!("クリップボードを開けませんでした: {}", last_err))
}

fn preferred_drop_effect_format() -> u32 {
    let name = to_wide_null("Preferred DropEffect");
    unsafe { RegisterClipboardFormatW(PCWSTR(name.as_ptr())) }
}

/// Reads "Preferred DropEffect" from the (already open) clipboard and returns whether it denotes a
/// Cut. The data comes from arbitrary applications, so its size is verified before reading.
unsafe fn clipboard_effect_is_cut() -> bool {
    let format = preferred_drop_effect_format();
    if format == 0 || IsClipboardFormatAvailable(format).is_err() {
        return false;
    }
    let Ok(handle) = GetClipboardData(format) else {
        return false;
    };
    let hmem = HGLOBAL(handle.0);
    if handle.0.is_null() || GlobalSize(hmem) < std::mem::size_of::<u32>() {
        return false;
    }
    let ptr = GlobalLock(hmem) as *const u32;
    if ptr.is_null() {
        return false;
    }
    let effect = std::ptr::read_unaligned(ptr);
    let _ = GlobalUnlock(hmem);
    (effect & DROPEFFECT_MOVE.0) != 0 && (effect & DROPEFFECT_COPY.0) == 0
}

/// Write file paths to the native Windows clipboard (CF_HDROP + Preferred DropEffect)
/// so files can be pasted in Windows Explorer, Desktop, VS Code, etc.
pub fn set_clipboard_files(paths: &[String], is_cut: bool) -> Result<(), String> {
    // An empty string would terminate the double-NUL list early and drop everything after it
    let paths: Vec<&String> = paths.iter().filter(|p| !p.is_empty()).collect();
    if paths.is_empty() {
        return Ok(());
    }

    let mut wide_chars: Vec<u16> = Vec::new();
    for p in paths {
        wide_chars.extend(std::ffi::OsStr::new(p).encode_wide());
        wide_chars.push(0);
    }
    wide_chars.push(0);

    let header_size = std::mem::size_of::<DROPFILES>();
    let data_bytes = wide_chars.len() * std::mem::size_of::<u16>();
    let total_size = header_size + data_bytes;

    open_clipboard_with_retry()?;

    let result = (|| -> Result<(), String> {
        unsafe {
            EmptyClipboard().map_err(|e| format!("クリップボードのクリア失敗: {}", e))?;

            let hmem: HGLOBAL = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, total_size)
                .map_err(|e| format!("メモリ確保エラー: {}", e))?;
            let ptr = GlobalLock(hmem) as *mut u8;
            if ptr.is_null() {
                let _ = GlobalFree(hmem);
                return Err("メモリロックエラー".to_string());
            }

            let df = DROPFILES {
                pFiles: header_size as u32,
                fWide: true.into(),
                ..Default::default()
            };
            std::ptr::copy_nonoverlapping(&df as *const DROPFILES as *const u8, ptr, header_size);
            std::ptr::copy_nonoverlapping(
                wide_chars.as_ptr() as *const u8,
                ptr.add(header_size),
                data_bytes,
            );
            let _ = GlobalUnlock(hmem);

            if let Err(e) = SetClipboardData(CF_HDROP.0 as u32, HANDLE(hmem.0)) {
                let _ = GlobalFree(hmem);
                return Err(format!("CF_HDROP 設定失敗: {}", e));
            }

            let fmt_effect = preferred_drop_effect_format();
            if fmt_effect != 0 {
                let heff = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, 4)
                    .map_err(|e| format!("DropEffect メモリ確保エラー: {}", e))?;
                let eptr = GlobalLock(heff) as *mut u32;
                if eptr.is_null() {
                    let _ = GlobalFree(heff);
                } else {
                    *eptr = if is_cut {
                        DROPEFFECT_MOVE.0
                    } else {
                        DROPEFFECT_COPY.0 | DROPEFFECT_LINK.0
                    };
                    let _ = GlobalUnlock(heff);
                    if SetClipboardData(fmt_effect, HANDLE(heff.0)).is_err() {
                        let _ = GlobalFree(heff);
                    }
                }
            }
        }
        Ok(())
    })();

    unsafe {
        let _ = CloseClipboard();
    }

    result
}

/// Clears the native Windows clipboard if it currently holds a Cut (`DROPEFFECT_MOVE`) `CF_HDROP`,
/// preventing a second Ctrl+V from re-reading already-moved paths.
pub fn clear_clipboard_if_cut() -> Result<(), String> {
    let is_cut = unsafe { IsClipboardFormatAvailable(CF_HDROP.0 as u32).is_ok() };
    if !is_cut {
        return Ok(());
    }
    if open_clipboard_with_retry().is_err() {
        return Ok(());
    }
    unsafe {
        if clipboard_effect_is_cut() {
            let _ = EmptyClipboard();
        }
        let _ = CloseClipboard();
    }
    Ok(())
}

/// Read file paths + copy/cut mode from the native Windows clipboard (CF_HDROP).
pub fn get_clipboard_files() -> Result<Option<ClipboardFilesResult>, String> {
    unsafe {
        if IsClipboardFormatAvailable(CF_HDROP.0 as u32).is_err() {
            return Ok(None);
        }
    }
    if open_clipboard_with_retry().is_err() {
        return Ok(None);
    }

    let result = (|| -> Result<Option<ClipboardFilesResult>, String> {
        unsafe {
            let Ok(handle) = GetClipboardData(CF_HDROP.0 as u32) else {
                return Ok(None);
            };
            if handle.0.is_null() {
                return Ok(None);
            }
            let hdrop = HDROP(handle.0);
            let count = DragQueryFileW(hdrop, 0xFFFF_FFFF, None);
            if count == 0 {
                return Ok(None);
            }

            let mut paths = Vec::with_capacity(count as usize);
            for i in 0..count {
                let len = DragQueryFileW(hdrop, i, None);
                if len == 0 {
                    continue;
                }
                let mut buf = vec![0u16; (len + 1) as usize];
                let got = DragQueryFileW(hdrop, i, Some(&mut buf));
                if got > 0 {
                    let s = String::from_utf16_lossy(&buf[..got as usize]);
                    if !s.is_empty() {
                        paths.push(s);
                    }
                }
            }

            if paths.is_empty() {
                return Ok(None);
            }

            let is_cut = clipboard_effect_is_cut();
            Ok(Some(ClipboardFilesResult {
                mode: if is_cut { "cut" } else { "copy" }.to_string(),
                paths,
            }))
        }
    })();

    unsafe {
        let _ = CloseClipboard();
    }

    result
}

// =========================================================================
// Native OLE DoDragDrop (Drag files OUT of SwiftExplorer to external apps)
// =========================================================================

#[implement(IDropSource)]
struct SimpleDropSource;

impl IDropSource_Impl for SimpleDropSource_Impl {
    fn QueryContinueDrag(
        &self,
        fescapepressed: BOOL,
        grfkeystate: MODIFIERKEYS_FLAGS,
    ) -> HRESULT {
        if fescapepressed.as_bool() {
            return DRAGDROP_S_CANCEL;
        }
        // Check both OLE key state and live async mouse button state so handing off from
        // WebView2's child process never falsely drops on the very first tick.
        let button_down = (grfkeystate.0 & (MK_LBUTTON.0 | MK_RBUTTON.0)) != 0
            || unsafe {
                ((GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16) & 0x8000) != 0
                    || ((GetAsyncKeyState(VK_RBUTTON.0 as i32) as u16) & 0x8000) != 0
            };
        if !button_down {
            return DRAGDROP_S_DROP;
        }
        S_OK
    }

    fn GiveFeedback(&self, _dweffect: DROPEFFECT) -> HRESULT {
        DRAGDROP_S_USEDEFAULTCURSORS
    }
}

/// Ctrl / Shift as pressed right now: (ctrl, shift). While another application drags files over the
/// window it keeps the keyboard focus, so the page never sees those keys itself.
pub fn drag_modifiers() -> (bool, bool) {
    let pressed = |vk: i32| unsafe { (GetAsyncKeyState(vk) as u16) & 0x8000 != 0 };
    (pressed(VK_CONTROL.0 as i32), pressed(VK_SHIFT.0 as i32))
}

/// Initiates a native Windows OLE file drag operation.
/// MUST be invoked on the main UI thread (STA) so Win32 mouse capture & modal loop work properly.
pub fn start_native_file_drag(owner_hwnd_raw: isize, paths: Vec<String>) -> Result<String, String> {
    let existing: Vec<String> = paths
        .into_iter()
        .filter(|p| Path::new(p).exists())
        .collect();
    if existing.is_empty() {
        return Ok("none".to_string());
    }

    // If the user already released the mouse button before the IPC reached the main thread, abort cleanly.
    // GetAsyncKeyState reports PHYSICAL buttons, so with swapped (left-handed) buttons the primary
    // button is VK_RBUTTON.
    let still_pressed = unsafe {
        ((GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16) & 0x8000) != 0
            || ((GetAsyncKeyState(VK_RBUTTON.0 as i32) as u16) & 0x8000) != 0
    };
    if !still_pressed {
        return Ok("cancel".to_string());
    }

    let owner_hwnd = HWND(owner_hwnd_raw as *mut c_void);
    let _ole = OleGuard::init();

    (|| -> Result<String, String> {
        // Release any stale capture & ensure our main window owns foreground input before DoDragDrop
        unsafe {
            let _ = ReleaseCapture();
            if !owner_hwnd.0.is_null() {
                let _ = SetForegroundWindow(owner_hwnd);
            }
        }

        // Check whether all items share the same parent folder
        let first_parent = Path::new(&existing[0]).parent();
        let same_parent = existing
            .iter()
            .all(|p| match (first_parent, Path::new(p).parent()) {
                (Some(a), Some(b)) => path_eq_ignore_case(a, b),
                (None, None) => true,
                _ => false,
            });

        let mut owned_pidls: Vec<OwnedPidl> = Vec::with_capacity(existing.len());
        let data_obj: IDataObject = if same_parent {
            let mut child_ptrs: Vec<*const ITEMIDLIST> = Vec::with_capacity(existing.len());
            let mut parent_folder: Option<IShellFolder> = None;

            for p in &existing {
                let wide = to_wide_null(p);
                let mut pidl: *mut ITEMIDLIST = std::ptr::null_mut();
                unsafe {
                    SHParseDisplayName(PCWSTR(wide.as_ptr()), None, &mut pidl, 0, None)
                        .map_err(|e| format!("PIDL解析エラー: {}", e))?;
                }
                if pidl.is_null() {
                    continue;
                }
                let owned = OwnedPidl(pidl);
                let mut rel: *mut ITEMIDLIST = std::ptr::null_mut();
                let pf: IShellFolder = unsafe {
                    SHBindToParent(owned.0, Some(&mut rel))
                        .map_err(|e| format!("親フォルダーバインドエラー: {}", e))?
                };
                if parent_folder.is_none() {
                    parent_folder = Some(pf);
                }
                if !rel.is_null() {
                    child_ptrs.push(rel as *const ITEMIDLIST);
                }
                owned_pidls.push(owned);
            }

            let Some(pf) = parent_folder else {
                return Ok("none".to_string());
            };
            if child_ptrs.is_empty() {
                return Ok("none".to_string());
            }

            unsafe {
                pf.GetUIObjectOf(owner_hwnd, &child_ptrs, None)
                    .map_err(|e| format!("IDataObject取得エラー: {}", e))?
            }
        } else {
            // Multiple parents (e.g. recursive search results): SHCreateDataObject / GetUIObjectOf only
            // accept children of one folder, a shell item array accepts absolute PIDLs from anywhere
            let mut abs_ptrs: Vec<*const ITEMIDLIST> = Vec::with_capacity(existing.len());
            for p in &existing {
                let wide = to_wide_null(p);
                let mut pidl: *mut ITEMIDLIST = std::ptr::null_mut();
                unsafe {
                    if SHParseDisplayName(PCWSTR(wide.as_ptr()), None, &mut pidl, 0, None).is_ok()
                        && !pidl.is_null()
                    {
                        abs_ptrs.push(pidl as *const ITEMIDLIST);
                        owned_pidls.push(OwnedPidl(pidl));
                    }
                }
            }
            if abs_ptrs.is_empty() {
                return Ok("none".to_string());
            }
            unsafe {
                let items: IShellItemArray = SHCreateShellItemArrayFromIDLists(&abs_ptrs)
                    .map_err(|e| format!("ドラッグ対象の作成エラー: {}", e))?;
                items
                    .BindToHandler(None, &BHID_DataObject)
                    .map_err(|e| format!("IDataObject取得エラー: {}", e))?
            }
        };

        let drop_source: IDropSource = SimpleDropSource.into();
        let allowed = DROPEFFECT_COPY | DROPEFFECT_MOVE | DROPEFFECT_LINK;
        let mut effect = DROPEFFECT(0);

        let hr = unsafe { DoDragDrop(&data_obj, &drop_source, allowed, &mut effect) };
        drop(owned_pidls);

        if hr == DRAGDROP_S_DROP {
            if (effect.0 & DROPEFFECT_MOVE.0) != 0 {
                return Ok("move".to_string());
            }
            if (effect.0 & DROPEFFECT_COPY.0) != 0 {
                return Ok("copy".to_string());
            }
            return Ok("drop".to_string());
        }
        Ok("cancel".to_string())
    })()
}
