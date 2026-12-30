use std::cell::{Cell, RefCell};
use std::path::Path;
use std::sync::Once;

use windows::core::{Interface, PCSTR, PCWSTR, PSTR};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Shell::Common::ITEMIDLIST;
use windows::Win32::UI::Shell::{
    IContextMenu, IContextMenu2, IContextMenu3, IShellFolder, SHBindToObject, SHBindToParent,
    SHParseDisplayName, CMF_EXPLORE, CMF_EXTENDEDVERBS, CMF_NORMAL, CMIC_MASK_PTINVOKE,
    CMINVOKECOMMANDINFO, CMINVOKECOMMANDINFOEX, GCS_VERBW, SEE_MASK_UNICODE,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreatePopupMenu, CreateWindowExW, DefWindowProcW, DestroyMenu, GetCursorPos, IsWindow,
    PostMessageW, RegisterClassW, SetForegroundWindow, SetWindowPos, TrackPopupMenuEx, HMENU,
    SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER, SW_SHOWNORMAL, TPM_LEFTALIGN, TPM_RETURNCMD,
    TPM_RIGHTBUTTON, TPM_TOPALIGN, WM_DRAWITEM, WM_INITMENUPOPUP, WM_MEASUREITEM, WM_MENUCHAR,
    WM_NULL, WNDCLASSW, WS_EX_TOOLWINDOW, WS_POPUP,
};

use crate::sta_host::MenuActiveGuard;
use crate::win32_util::{path_eq_ignore_case, to_ansi_null, to_wide_null, OwnedPidl};

struct ActiveMenuHandlers {
    cm2: Option<IContextMenu2>,
    cm3: Option<IContextMenu3>,
}

thread_local! {
    static ACTIVE_HANDLERS: RefCell<Option<ActiveMenuHandlers>> = const { RefCell::new(None) };
    static HELPER_HWND: Cell<isize> = const { Cell::new(0) };
}

static REGISTER_HELPER_CLASS: Once = Once::new();
/// First and last command ids handed to `QueryContextMenu`.
const CMD_FIRST: u32 = 1;
const CMD_LAST: u32 = 0x7FFF;
const HELPER_CLASS_NAME: &str = "SwiftExplorerShellCtxHost";

unsafe extern "system" fn helper_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if matches!(
        msg,
        WM_INITMENUPOPUP | WM_DRAWITEM | WM_MEASUREITEM | WM_MENUCHAR
    ) {
        let handled = ACTIVE_HANDLERS.with(|cell| {
            let borrow = cell.borrow();
            let h = (*borrow).as_ref()?;
            if let Some(ref cm3) = h.cm3 {
                let mut lres = LRESULT(0);
                if cm3.HandleMenuMsg2(msg, wparam, lparam, Some(&mut lres)).is_ok() {
                    return Some(lres);
                }
            }
            if let Some(ref cm2) = h.cm2 {
                if cm2.HandleMenuMsg(msg, wparam, lparam).is_ok() {
                    return Some(LRESULT(0));
                }
            }
            None
        });
        if let Some(res) = handled {
            return res;
        }
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

fn ensure_helper_class_registered() {
    REGISTER_HELPER_CLASS.call_once(|| unsafe {
        let hinst = GetModuleHandleW(None).unwrap_or_default();
        let class_name = to_wide_null(HELPER_CLASS_NAME);
        let wc = WNDCLASSW {
            lpfnWndProc: Some(helper_wnd_proc),
            hInstance: hinst.into(),
            lpszClassName: PCWSTR(class_name.as_ptr()),
            ..Default::default()
        };
        let _ = RegisterClassW(&wc);
    });
}

/// Returns this STA thread's persistent hidden host window, moved to the cursor.
///
/// It deliberately has no owner: owning it by the main window (which lives on another thread)
/// would attach both input queues, so a hung shell extension would freeze the whole app. It is
/// never destroyed because modeless dialogs opened by verbs keep using it as their owner.
fn helper_window(x: i32, y: i32) -> Result<HWND, String> {
    let existing = HWND(HELPER_HWND.with(|h| h.get()) as *mut _);
    if unsafe { IsWindow(existing) }.as_bool() {
        unsafe {
            let _ = SetWindowPos(
                existing,
                None,
                x,
                y,
                0,
                0,
                SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
            );
        }
        return Ok(existing);
    }
    let created = create_helper_window(x, y)?;
    HELPER_HWND.with(|h| h.set(created.0 as isize));
    Ok(created)
}

fn create_helper_window(x: i32, y: i32) -> Result<HWND, String> {
    ensure_helper_class_registered();
    let hinst = unsafe { GetModuleHandleW(None).unwrap_or_default() };
    let class_name = to_wide_null(HELPER_CLASS_NAME);
    let title = to_wide_null("");
    let hwnd = unsafe {
        CreateWindowExW(
            WS_EX_TOOLWINDOW,
            PCWSTR(class_name.as_ptr()),
            PCWSTR(title.as_ptr()),
            WS_POPUP,
            x,
            y,
            1,
            1,
            None,
            None,
            hinst,
            None,
        )
    }
    .map_err(|e| format!("メニューホストウィンドウ作成エラー: {}", e))?;
    Ok(hwnd)
}

fn parse_pidl(path: &str) -> Result<OwnedPidl, String> {
    let wide = to_wide_null(path);
    let mut pidl: *mut ITEMIDLIST = std::ptr::null_mut();
    unsafe {
        SHParseDisplayName(PCWSTR(wide.as_ptr()), None, &mut pidl, 0, None)
            .map_err(|e| format!("パスの解析エラー ({}): {}", path, e))?;
    }
    if pidl.is_null() {
        return Err(format!("PIDL が空です: {}", path));
    }
    Ok(OwnedPidl(pidl))
}

fn get_canonical_verb(cm: &IContextMenu, id_offset: usize) -> Option<String> {
    let mut buf = [0u16; 128];
    let ok = unsafe {
        cm.GetCommandString(
            id_offset,
            GCS_VERBW,
            None,
            PSTR(buf.as_mut_ptr() as *mut u8),
            buf.len() as u32,
        )
        .is_ok()
    };
    if !ok {
        return None;
    }
    let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    let s = String::from_utf16_lossy(&buf[..len]).trim().to_ascii_lowercase();
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

/// Shows the genuine native Windows Shell context menu at the current mouse cursor.
/// Returns `Ok(Some(verb))` when an action was selected (`"rename"`, `"open"`, etc.),
/// or `Ok(None)` if the user dismissed the menu without selecting an item.
///
/// Must run on the persistent shell STA (`sta_host::shell_ui`): verbs such as Copy / Cut or
/// Properties keep using the apartment after this function returns.
pub fn show_native_context_menu(
    paths: Vec<String>,
    is_background: bool,
    extended: bool,
) -> Result<Option<String>, String> {
    if paths.is_empty() {
        return Ok(None);
    }

    let mut pt = POINT::default();
    unsafe {
        let _ = GetCursorPos(&mut pt);
    }

    let helper_hwnd = helper_window(pt.x, pt.y)?;

    // Keep owned PIDLs alive for the lifetime of `IContextMenu`
    let mut owned_pidls: Vec<OwnedPidl> = Vec::with_capacity(paths.len());

    let (context_menu, working_dir): (IContextMenu, String) = if is_background {
        let dir_path = &paths[0];
        let pidl = parse_pidl(dir_path)?;
        let folder: IShellFolder = unsafe {
            SHBindToObject(None, pidl.0, None)
                .map_err(|e| format!("フォルダーのバインドエラー: {}", e))?
        };
        let cm: IContextMenu = unsafe {
            folder
                .CreateViewObject(helper_hwnd)
                .map_err(|e| format!("背景コンテキストメニュー取得エラー: {}", e))?
        };
        owned_pidls.push(pidl);
        (cm, dir_path.clone())
    } else {
        if paths.len() > 1 {
            let first_parent = Path::new(&paths[0]).parent();
            let same_parent = paths.iter().skip(1).all(|p| match (first_parent, Path::new(p).parent()) {
                (Some(a), Some(b)) => path_eq_ignore_case(a, b),
                _ => false,
            });
            if !same_parent {
                return Err("MULTIPLE_PARENTS".to_string());
            }
        }

        let mut child_ptrs: Vec<*const ITEMIDLIST> = Vec::with_capacity(paths.len());
        let mut parent_folder: Option<IShellFolder> = None;

        for p in &paths {
            let pidl = parse_pidl(p)?;
            let mut rel_pidl: *mut ITEMIDLIST = std::ptr::null_mut();
            let pf: IShellFolder = unsafe {
                SHBindToParent(pidl.0, Some(&mut rel_pidl))
                    .map_err(|e| format!("親フォルダー取得エラー ({}): {}", p, e))?
            };
            if parent_folder.is_none() {
                parent_folder = Some(pf);
            }
            if !rel_pidl.is_null() {
                child_ptrs.push(rel_pidl as *const ITEMIDLIST);
            }
            owned_pidls.push(pidl);
        }

        let pf = parent_folder.ok_or("親フォルダーを取得できませんでした")?;
        if child_ptrs.is_empty() {
            return Err("対象アイテムの PIDL を取得できませんでした".to_string());
        }

        let cm: IContextMenu = unsafe {
            pf.GetUIObjectOf(helper_hwnd, &child_ptrs, None)
                .map_err(|e| format!("コンテキストメニュー取得エラー: {}", e))?
        };

        let wdir = Path::new(&paths[0])
            .parent()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|| paths[0].clone());
        (cm, wdir)
    };

    let cm2 = context_menu.cast::<IContextMenu2>().ok();
    let cm3 = context_menu.cast::<IContextMenu3>().ok();

    let hmenu: HMENU = unsafe {
        CreatePopupMenu().map_err(|e| format!("ポップアップメニュー作成エラー: {}", e))?
    };

    let mut flags = CMF_NORMAL | CMF_EXPLORE;
    if extended {
        flags |= CMF_EXTENDEDVERBS;
    }

    let query_hr = unsafe { context_menu.QueryContextMenu(hmenu, 0, CMD_FIRST, CMD_LAST, flags) };
    if query_hr.is_err() {
        unsafe {
            let _ = DestroyMenu(hmenu);
        }
        return Err("ネイティブメニュー構築エラー".to_string());
    }

    ACTIVE_HANDLERS.with(|cell| {
        *cell.borrow_mut() = Some(ActiveMenuHandlers { cm2, cm3 });
    });

    unsafe {
        let _ = SetForegroundWindow(helper_hwnd);
    }

    let menu_active = MenuActiveGuard::enter();
    let selected = unsafe {
        TrackPopupMenuEx(
            hmenu,
            (TPM_RETURNCMD | TPM_RIGHTBUTTON | TPM_LEFTALIGN | TPM_TOPALIGN).0,
            pt.x,
            pt.y,
            helper_hwnd,
            None,
        )
    };

    drop(menu_active);

    unsafe {
        let _ = PostMessageW(helper_hwnd, WM_NULL, WPARAM(0), LPARAM(0));
    }

    ACTIVE_HANDLERS.with(|cell| {
        *cell.borrow_mut() = None;
    });

    let cmd_id = selected.0 as u32;
    // Ids outside the range given to QueryContextMenu (added by a misbehaving extension) would turn
    // `lpVerb` into a wild string pointer, because only values below 0x10000 are offsets.
    if !(CMD_FIRST..=CMD_LAST).contains(&cmd_id) {
        unsafe {
            let _ = DestroyMenu(hmenu);
        }
        return Ok(None);
    }

    let id_offset = (cmd_id - CMD_FIRST) as usize;
    let verb = get_canonical_verb(&context_menu, id_offset);

    // Let SwiftExplorer handle inline rename directly, and open a single folder inside SwiftExplorer
    if verb.as_deref() == Some("rename") {
        unsafe {
            let _ = DestroyMenu(hmenu);
        }
        return Ok(Some("rename".to_string()));
    }

    let single_is_dir = !is_background && paths.len() == 1 && Path::new(&paths[0]).is_dir();
    if single_is_dir && matches!(verb.as_deref(), Some("open") | Some("explore")) {
        unsafe {
            let _ = DestroyMenu(hmenu);
        }
        return Ok(Some("open".to_string()));
    }

    // Invoke native Windows shell command!
    let wdir_wide = to_wide_null(&working_dir);
    let wdir_ansi = to_ansi_null(&working_dir);

    let ici = CMINVOKECOMMANDINFOEX {
        cbSize: std::mem::size_of::<CMINVOKECOMMANDINFOEX>() as u32,
        fMask: SEE_MASK_UNICODE | CMIC_MASK_PTINVOKE,
        hwnd: helper_hwnd,
        lpVerb: PCSTR(id_offset as *const u8),
        lpVerbW: PCWSTR(id_offset as *const u16),
        lpDirectory: PCSTR(wdir_ansi.as_ptr()),
        lpDirectoryW: PCWSTR(wdir_wide.as_ptr()),
        nShow: SW_SHOWNORMAL.0,
        ptInvoke: pt,
        ..Default::default()
    };

    let invoke_res = unsafe {
        context_menu.InvokeCommand(&ici as *const CMINVOKECOMMANDINFOEX as *const CMINVOKECOMMANDINFO)
    };

    unsafe {
        let _ = DestroyMenu(hmenu);
    }

    // Keep owned_pidls alive until after InvokeCommand completes
    drop(owned_pidls);

    if let Err(e) = invoke_res {
        // User cancelling a UAC/confirmation dialog (HRESULT_FROM_WIN32(ERROR_CANCELLED)) is not an error
        if e.code().0 as u32 != 0x8007_04C7 {
            return Err(format!("コマンド実行エラー: {}", e));
        }
    }

    Ok(Some(verb.unwrap_or_else(|| "invoked".to_string())))
}
