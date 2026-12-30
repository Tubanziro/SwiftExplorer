//! Long-lived STA threads with a real message pump.
//!
//! Shell verbs (`InvokeCommand`, the "properties" sheet, OLE delayed-rendering clipboard data,
//! `IFileOperation` dialogs...) keep using the calling apartment after the call returns, and
//! in-process shell extensions expect their STA to pump messages. Running them on a throw-away
//! thread tears the apartment down underneath them.

use std::cell::Cell;
use std::collections::VecDeque;
use std::ffi::c_void;
use std::sync::{mpsc, Arc, Mutex, Once, OnceLock};

use windows::core::PCWSTR;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, EndMenu, GetMessageW, GetWindowLongPtrW,
    PostMessageW, RegisterClassW, SetTimer, SetWindowLongPtrW, TranslateMessage, GWLP_USERDATA,
    HWND_MESSAGE, MSG, WINDOW_EX_STYLE, WINDOW_STYLE, WM_APP, WM_TIMER, WNDCLASSW,
};

use crate::win32_util::{to_wide_null, OleGuard};

type Job = Box<dyn FnOnce() + Send + 'static>;
type JobQueue = Arc<Mutex<VecDeque<Job>>>;

const WM_RUN_JOBS: u32 = WM_APP + 1;
const RETRY_TIMER_ID: usize = 1;
const CLASS_NAME: &str = "SwiftExplorerStaHost";
static REGISTER_CLASS: Once = Once::new();

thread_local! {
    /// Set while this thread is inside `TrackPopupMenuEx`.
    static MENU_ACTIVE: Cell<bool> = const { Cell::new(false) };
}

/// Marks a popup menu as open on the current STA thread for the guard's lifetime.
pub struct MenuActiveGuard;

impl MenuActiveGuard {
    pub fn enter() -> Self {
        MENU_ACTIVE.with(|m| m.set(true));
        Self
    }
}

impl Drop for MenuActiveGuard {
    fn drop(&mut self) {
        MENU_ACTIVE.with(|m| m.set(false));
    }
}

unsafe extern "system" fn host_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if msg == WM_RUN_JOBS || msg == WM_TIMER {
        if MENU_ACTIVE.with(|m| m.get()) {
            // A new request supersedes a menu that is still open: close it and run once it is gone.
            let _ = EndMenu();
            let _ = SetTimer(hwnd, RETRY_TIMER_ID, 20, None);
            return LRESULT(0);
        }
        if msg == WM_TIMER {
            let _ = windows::Win32::UI::WindowsAndMessaging::KillTimer(hwnd, RETRY_TIMER_ID);
        }
        let queue = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const Mutex<VecDeque<Job>>;
        if let Some(queue) = queue.as_ref() {
            loop {
                let job = queue.lock().unwrap_or_else(|p| p.into_inner()).pop_front();
                match job {
                    Some(job) => job(),
                    None => break,
                }
            }
        }
        return LRESULT(0);
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

fn create_host_window(queue: &JobQueue) -> Option<HWND> {
    let class_name = to_wide_null(CLASS_NAME);
    unsafe {
        let hinst = GetModuleHandleW(None).unwrap_or_default();
        REGISTER_CLASS.call_once(|| {
            let wc = WNDCLASSW {
                lpfnWndProc: Some(host_wnd_proc),
                hInstance: hinst.into(),
                lpszClassName: PCWSTR(class_name.as_ptr()),
                ..Default::default()
            };
            let _ = RegisterClassW(&wc);
        });
        let hwnd = CreateWindowExW(
            WINDOW_EX_STYLE(0),
            PCWSTR(class_name.as_ptr()),
            PCWSTR::null(),
            WINDOW_STYLE(0),
            0,
            0,
            0,
            0,
            HWND_MESSAGE,
            None,
            hinst,
            None,
        )
        .ok()?;
        // The queue outlives the window: `StaHost` lives in a process-wide static.
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, Arc::as_ptr(queue) as isize);
        Some(hwnd)
    }
}

pub struct StaHost {
    queue: JobQueue,
    hwnd: isize,
}

impl StaHost {
    fn start(name: &str) -> Self {
        let queue: JobQueue = Arc::new(Mutex::new(VecDeque::new()));
        let thread_queue = queue.clone();
        let (tx, rx) = mpsc::channel::<isize>();
        let spawned = std::thread::Builder::new()
            .name(name.to_string())
            .spawn(move || {
                let _ole = OleGuard::init();
                let hwnd = create_host_window(&thread_queue);
                let _ = tx.send(hwnd.map(|h| h.0 as isize).unwrap_or(0));
                if hwnd.is_none() {
                    return;
                }
                let mut msg = MSG::default();
                unsafe {
                    while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
                        let _ = TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    }
                }
            });
        let hwnd = if spawned.is_ok() {
            rx.recv().unwrap_or(0)
        } else {
            0
        };
        Self { queue, hwnd }
    }

    /// Queues `job` on the STA thread. Returns `false` if the thread is unavailable.
    pub fn post(&self, job: impl FnOnce() + Send + 'static) -> bool {
        if self.hwnd == 0 {
            return false;
        }
        self.queue
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .push_back(Box::new(job));
        unsafe {
            PostMessageW(
                HWND(self.hwnd as *mut c_void),
                WM_RUN_JOBS,
                WPARAM(0),
                LPARAM(0),
            )
        }
        .is_ok()
    }

    /// Runs `job` on the STA thread and blocks the (non-STA) caller until it finished.
    pub fn run<T: Send + 'static>(
        &self,
        job: impl FnOnce() -> T + Send + 'static,
    ) -> Result<T, String> {
        let (tx, rx) = mpsc::channel();
        if !self.post(move || {
            let _ = tx.send(job());
        }) {
            return Err("シェルスレッドを開始できませんでした".to_string());
        }
        rx.recv()
            .map_err(|_| "シェルスレッドが応答しませんでした".to_string())
    }
}

/// STA for user-facing shell verbs (context menu, property sheets).
pub fn shell_ui() -> &'static StaHost {
    static HOST: OnceLock<StaHost> = OnceLock::new();
    HOST.get_or_init(|| StaHost::start("swift-shell-ui"))
}

/// Separate STA for icon overlay handlers, so slow handlers never delay menus.
pub fn overlay() -> &'static StaHost {
    static HOST: OnceLock<StaHost> = OnceLock::new();
    HOST.get_or_init(|| StaHost::start("swift-overlay"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn jobs_run_in_order_on_one_thread() {
        let host = overlay();
        let a = host.run(|| std::thread::current().id()).unwrap();
        let b = host.run(|| std::thread::current().id()).unwrap();
        assert_eq!(a, b);
        assert_ne!(a, std::thread::current().id());
    }
}
