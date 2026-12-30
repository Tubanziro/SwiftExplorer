use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, Position, Size, Window, WindowEvent};
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::WindowsAndMessaging::{
    GetWindowPlacement, IsIconic, IsZoomed, SW_SHOWMAXIMIZED, SW_SHOWMINIMIZED, WINDOWPLACEMENT,
    WPF_RESTORETOMAXIMIZED,
};

use crate::win32_util;

const WINDOW_STATE_FILE: &str = "window-state.json";
const DEFAULT_WIDTH: u32 = 1280;
const DEFAULT_HEIGHT: u32 = 760;
const MIN_WINDOW_WIDTH: u32 = 800;
const MIN_WINDOW_HEIGHT: u32 = 500;
const MIN_VISIBLE_OVERLAP_X: i32 = 100;
const MIN_VISIBLE_OVERLAP_Y: i32 = 40;
const TITLEBAR_TOP_MARGIN: i32 = 16;
const SAVE_DEBOUNCE_MS: u64 = 400;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SavedWindowState {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MonitorRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub is_primary: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WinShowKind {
    Normal,
    Maximized,
    Minimized { restore_to_maximized: bool },
}

struct TrackedState {
    current: Option<SavedWindowState>,
    last_saved: Option<SavedWindowState>,
    restoring: bool,
    save_generation: u64,
}

pub struct WindowStateManager {
    inner: Mutex<TrackedState>,
}

impl WindowStateManager {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(TrackedState {
                current: None,
                last_saved: None,
                restoring: false,
                save_generation: 0,
            }),
        }
    }

    fn lock_inner(&self) -> std::sync::MutexGuard<'_, TrackedState> {
        match self.inner.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        }
    }

    /// Restore the main window position, size, and maximized state from disk and show the window.
    pub fn restore_main_window(&self, app: &AppHandle, window: &Window) {
        let loaded = window_state_path(app).and_then(|p| load_state_from_path(&p));
        let monitors = collect_monitor_rects(window);
        let sanitized = loaded.and_then(|s| sanitize_window_state(&s, &monitors));

        {
            let mut guard = self.lock_inner();
            guard.restoring = true;
            if let Some(ref st) = sanitized {
                guard.current = Some(st.clone());
                guard.last_saved = Some(st.clone());
            }
        }

        if let Some(ref st) = sanitized {
            // Apply normal (restored) position and size while hidden so unmaximizing later
            // returns to the previous normal bounds, and so maximizing happens on the right monitor.
            let _ = window.set_position(Position::Physical(PhysicalPosition::new(st.x, st.y)));
            let _ = window.set_size(Size::Physical(PhysicalSize::new(st.width, st.height)));
            let _ = window.show();
            if st.maximized {
                let _ = window.maximize();
            }
        } else {
            let _ = window.show();
            if let Some(captured) = capture_normal_or_fallback(window, None) {
                let mut guard = self.lock_inner();
                guard.current = Some(captured);
            }
        }

        {
            let mut guard = self.lock_inner();
            guard.restoring = false;
        }
    }

    /// Handle window move, resize, close, and destroy events for the main window.
    pub fn handle_window_event(self: &Arc<Self>, window: &Window, event: &WindowEvent) {
        if window.label() != "main" {
            return;
        }

        match event {
            WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                self.on_bounds_or_state_changed(window);
            }
            WindowEvent::CloseRequested { .. } => {
                self.capture_and_save_sync(window);
            }
            WindowEvent::Destroyed => {
                self.flush_cached_sync(window.app_handle());
            }
            _ => {}
        }
    }

    fn on_bounds_or_state_changed(self: &Arc<Self>, window: &Window) {
        let generation_to_save = {
            let mut guard = self.lock_inner();
            if guard.restoring {
                return;
            }
            let next = match capture_normal_or_fallback(window, guard.current.as_ref()) {
                Some(st) => st,
                None => return,
            };
            if guard.current.as_ref() == Some(&next) {
                return;
            }
            guard.current = Some(next);
            guard.save_generation = guard.save_generation.wrapping_add(1);
            guard.save_generation
        };

        let manager = Arc::clone(self);
        let app = window.app_handle().clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(SAVE_DEBOUNCE_MS)).await;
            let state_to_write = {
                let guard = manager.lock_inner();
                if guard.save_generation != generation_to_save {
                    return;
                }
                match (&guard.current, &guard.last_saved) {
                    (Some(cur), Some(saved)) if cur == saved => return,
                    (Some(cur), _) => cur.clone(),
                    (None, _) => return,
                }
            };

            let Some(path) = window_state_path(&app) else {
                return;
            };
            let state_copy = state_to_write.clone();
            let write_ok = tauri::async_runtime::spawn_blocking(move || {
                save_state_to_path(&path, &state_copy).is_ok()
            })
            .await
            .unwrap_or(false);

            if write_ok {
                let mut guard = manager.lock_inner();
                if guard.save_generation == generation_to_save {
                    guard.last_saved = Some(state_to_write);
                }
            }
        });
    }

    fn capture_and_save_sync(&self, window: &Window) {
        let state_to_write = {
            let mut guard = self.lock_inner();
            if let Some(captured) = capture_normal_or_fallback(window, guard.current.as_ref()) {
                guard.current = Some(captured);
            }
            // Invalidate any pending debounced write so it cannot overwrite the close-time state.
            guard.save_generation = guard.save_generation.wrapping_add(1);
            guard.current.clone()
        };

        if let Some(st) = state_to_write {
            if let Some(path) = window_state_path(window.app_handle()) {
                if save_state_to_path(&path, &st).is_ok() {
                    let mut guard = self.lock_inner();
                    guard.last_saved = Some(st);
                }
            }
        }
    }

    fn flush_cached_sync(&self, app: &AppHandle) {
        let state_to_write = {
            let mut guard = self.lock_inner();
            guard.save_generation = guard.save_generation.wrapping_add(1);
            match (&guard.current, &guard.last_saved) {
                (Some(cur), Some(saved)) if cur == saved => None,
                (Some(cur), _) => Some(cur.clone()),
                (None, _) => None,
            }
        };

        if let Some(st) = state_to_write {
            if let Some(path) = window_state_path(app) {
                if save_state_to_path(&path, &st).is_ok() {
                    let mut guard = self.lock_inner();
                    guard.last_saved = Some(st);
                }
            }
        }
    }
}

fn window_state_path(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_config_dir().ok()?;
    Some(dir.join(WINDOW_STATE_FILE))
}

fn load_state_from_path(path: &Path) -> Option<SavedWindowState> {
    if !path.exists() {
        return None;
    }
    let content = fs::read_to_string(path).ok()?;
    serde_json::from_str::<SavedWindowState>(&content).ok()
}

fn save_state_to_path(path: &Path, state: &SavedWindowState) -> Result<(), String> {
    let json = serde_json::to_string_pretty(state)
        .map_err(|e| format!("Serialize window state error: {}", e))?;
    win32_util::atomic_write_file(path, json.as_bytes())
        .map_err(|e| format!("Write window state error: {}", e))
}

fn query_win_show_kind(hwnd: HWND) -> Option<WinShowKind> {
    let mut placement = WINDOWPLACEMENT {
        length: std::mem::size_of::<WINDOWPLACEMENT>() as u32,
        ..Default::default()
    };
    if unsafe { GetWindowPlacement(hwnd, &mut placement) }.is_err() {
        return None;
    }
    if placement.showCmd == SW_SHOWMAXIMIZED.0 as u32 {
        return Some(WinShowKind::Maximized);
    }
    if placement.showCmd == SW_SHOWMINIMIZED.0 as u32 {
        let restore_to_maximized = (placement.flags.0 & WPF_RESTORETOMAXIMIZED.0) != 0;
        return Some(WinShowKind::Minimized {
            restore_to_maximized,
        });
    }
    if unsafe { IsZoomed(hwnd) }.as_bool() {
        Some(WinShowKind::Maximized)
    } else if unsafe { IsIconic(hwnd) }.as_bool() {
        let restore_to_maximized = (placement.flags.0 & WPF_RESTORETOMAXIMIZED.0) != 0;
        Some(WinShowKind::Minimized {
            restore_to_maximized,
        })
    } else {
        Some(WinShowKind::Normal)
    }
}

fn detect_window_show_kind(window: &Window) -> WinShowKind {
    if let Ok(raw) = window.hwnd() {
        let hwnd = HWND(raw.0);
        if let Some(kind) = query_win_show_kind(hwnd) {
            return kind;
        }
    }
    if window.is_minimized().unwrap_or(false) {
        WinShowKind::Minimized {
            restore_to_maximized: false,
        }
    } else if window.is_maximized().unwrap_or(false) {
        WinShowKind::Maximized
    } else {
        WinShowKind::Normal
    }
}

fn monitor_to_rect(monitor: &tauri::Monitor, is_primary: bool) -> MonitorRect {
    let area = monitor.work_area();
    MonitorRect {
        x: area.position.x,
        y: area.position.y,
        width: area.size.width,
        height: area.size.height,
        is_primary,
    }
}

fn collect_monitor_rects(window: &Window) -> Vec<MonitorRect> {
    let primary_pos_size = window
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| (*m.position(), *m.size()));

    let Ok(monitors) = window.available_monitors() else {
        return Vec::new();
    };

    monitors
        .iter()
        .map(|m| {
            let is_primary = primary_pos_size
                .map(|(p, s)| *m.position() == p && *m.size() == s)
                .unwrap_or(false);
            monitor_to_rect(m, is_primary)
        })
        .collect()
}

fn current_monitor_rect(window: &Window) -> Option<MonitorRect> {
    let mon = window.current_monitor().ok().flatten()?;
    Some(monitor_to_rect(&mon, false))
}

fn capture_normal_or_fallback(
    window: &Window,
    previous: Option<&SavedWindowState>,
) -> Option<SavedWindowState> {
    match detect_window_show_kind(window) {
        WinShowKind::Normal => {
            let pos = window.outer_position().ok()?;
            let size = window.inner_size().ok()?;
            if size.width < 200 || size.height < 200 {
                return previous.cloned();
            }
            Some(SavedWindowState {
                x: pos.x,
                y: pos.y,
                width: size.width,
                height: size.height,
                maximized: false,
            })
        }
        WinShowKind::Maximized => {
            let mut st = match previous {
                Some(prev) => SavedWindowState {
                    maximized: true,
                    ..prev.clone()
                },
                None => fallback_state_for_monitor(current_monitor_rect(window), true),
            };
            if let Some(mon) = current_monitor_rect(window) {
                ensure_normal_rect_on_monitor(&mut st, mon);
            }
            Some(st)
        }
        WinShowKind::Minimized {
            restore_to_maximized,
        } => {
            let mut st = match previous {
                Some(prev) => prev.clone(),
                None => fallback_state_for_monitor(current_monitor_rect(window), restore_to_maximized),
            };
            st.maximized = restore_to_maximized;
            Some(st)
        }
    }
}

fn fallback_state_for_monitor(monitor: Option<MonitorRect>, maximized: bool) -> SavedWindowState {
    match monitor {
        Some(mon) => center_on_monitor(DEFAULT_WIDTH, DEFAULT_HEIGHT, mon, maximized),
        None => SavedWindowState {
            x: 100,
            y: 100,
            width: DEFAULT_WIDTH,
            height: DEFAULT_HEIGHT,
            maximized,
        },
    }
}

fn center_on_monitor(width: u32, height: u32, mon: MonitorRect, maximized: bool) -> SavedWindowState {
    let clamped_w = if mon.width > 0 {
        width.min(mon.width).max(MIN_WINDOW_WIDTH.min(mon.width))
    } else {
        width.max(MIN_WINDOW_WIDTH)
    };
    let clamped_h = if mon.height > 0 {
        height.min(mon.height).max(MIN_WINDOW_HEIGHT.min(mon.height))
    } else {
        height.max(MIN_WINDOW_HEIGHT)
    };
    let x = mon.x + ((mon.width as i64 - clamped_w as i64).max(0) / 2) as i32;
    let y = mon.y + ((mon.height as i64 - clamped_h as i64).max(0) / 2) as i32;
    SavedWindowState {
        x,
        y,
        width: clamped_w,
        height: clamped_h,
        maximized,
    }
}

fn point_in_monitor(px: i64, py: i64, mon: MonitorRect) -> bool {
    let left = mon.x as i64;
    let top = mon.y as i64;
    let right = left + mon.width as i64;
    let bottom = top + mon.height as i64;
    px >= left && px < right && py >= top && py < bottom
}

/// If a maximized window was moved to another monitor (e.g. via Win+Shift+Arrow),
/// relocate its stored normal bounds onto that monitor so restoring + maximizing
/// reopens on the same monitor.
pub fn ensure_normal_rect_on_monitor(state: &mut SavedWindowState, mon: MonitorRect) {
    if mon.width == 0 || mon.height == 0 {
        return;
    }
    let center_x = state.x as i64 + (state.width as i64) / 2;
    let center_y = state.y as i64 + (state.height as i64) / 2;
    if !point_in_monitor(center_x, center_y, mon) {
        *state = center_on_monitor(state.width, state.height, mon, state.maximized);
    }
}

fn overlaps_monitor_visibly(state: &SavedWindowState, mon: MonitorRect) -> bool {
    if mon.width == 0 || mon.height == 0 {
        return false;
    }
    let win_left = state.x as i64;
    let win_top = state.y as i64;
    let win_right = win_left + state.width as i64;
    let win_bottom = win_top + state.height as i64;

    let mon_left = mon.x as i64;
    let mon_top = mon.y as i64;
    let mon_right = mon_left + mon.width as i64;
    let mon_bottom = mon_top + mon.height as i64;

    // Ensure the title bar isn't completely above the monitor's top edge.
    if win_top < mon_top - TITLEBAR_TOP_MARGIN as i64 {
        return false;
    }

    let overlap_x = win_right.min(mon_right) - win_left.max(mon_left);
    let overlap_y = win_bottom.min(mon_bottom) - win_top.max(mon_top);
    let req_x = (MIN_VISIBLE_OVERLAP_X as i64).min(mon.width as i64);
    let req_y = (MIN_VISIBLE_OVERLAP_Y as i64).min(mon.height as i64);

    overlap_x >= req_x && overlap_y >= req_y
}

/// Validate and clamp a loaded window state against available monitors.
pub fn sanitize_window_state(
    saved: &SavedWindowState,
    monitors: &[MonitorRect],
) -> Option<SavedWindowState> {
    let valid_dimensions = saved.width >= 200 && saved.height >= 200;
    if !valid_dimensions && !saved.maximized {
        return None;
    }

    let width = if valid_dimensions {
        saved.width.max(MIN_WINDOW_WIDTH)
    } else {
        DEFAULT_WIDTH
    };
    let height = if valid_dimensions {
        saved.height.max(MIN_WINDOW_HEIGHT)
    } else {
        DEFAULT_HEIGHT
    };

    let candidate = SavedWindowState {
        x: saved.x,
        y: saved.y,
        width,
        height,
        maximized: saved.maximized,
    };

    if monitors.is_empty() {
        return Some(candidate);
    }

    if valid_dimensions && monitors.iter().any(|m| overlaps_monitor_visibly(&candidate, *m)) {
        return Some(candidate);
    }

    let fallback_mon = monitors
        .iter()
        .copied()
        .find(|m| m.is_primary)
        .or_else(|| monitors.first().copied())?;

    Some(center_on_monitor(width, height, fallback_mon, saved.maximized))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn primary_1080p() -> MonitorRect {
        MonitorRect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
            is_primary: true,
        }
    }

    fn secondary_right() -> MonitorRect {
        MonitorRect {
            x: 1920,
            y: 0,
            width: 2560,
            height: 1400,
            is_primary: false,
        }
    }

    #[test]
    fn sanitize_keeps_valid_maximized_state_on_primary_monitor() {
        let saved = SavedWindowState {
            x: 120,
            y: 80,
            width: 1280,
            height: 760,
            maximized: true,
        };
        let result = sanitize_window_state(&saved, &[primary_1080p()]).unwrap();
        assert_eq!(result, saved);
    }

    #[test]
    fn sanitize_keeps_valid_state_on_secondary_monitor() {
        let saved = SavedWindowState {
            x: 2100,
            y: 100,
            width: 1400,
            height: 900,
            maximized: true,
        };
        let result = sanitize_window_state(&saved, &[primary_1080p(), secondary_right()]).unwrap();
        assert_eq!(result, saved);
    }

    #[test]
    fn sanitize_recenters_when_secondary_monitor_disconnected_preserving_maximized() {
        let saved = SavedWindowState {
            x: 2100,
            y: 100,
            width: 1400,
            height: 900,
            maximized: true,
        };
        let result = sanitize_window_state(&saved, &[primary_1080p()]).unwrap();
        assert!(result.maximized);
        assert_eq!(result.width, 1400);
        assert_eq!(result.height, 900);
        assert_eq!(result.x, (1920 - 1400) / 2);
        assert_eq!(result.y, (1040 - 900) / 2);
    }

    #[test]
    fn sanitize_preserves_maximized_even_if_dimensions_corrupted() {
        let saved = SavedWindowState {
            x: -32000,
            y: -32000,
            width: 0,
            height: 0,
            maximized: true,
        };
        let result = sanitize_window_state(&saved, &[primary_1080p()]).unwrap();
        assert!(result.maximized);
        assert_eq!(result.width, DEFAULT_WIDTH);
        assert_eq!(result.height, DEFAULT_HEIGHT);
        assert!(result.x >= 0 && result.y >= 0);
    }

    #[test]
    fn sanitize_rejects_corrupted_non_maximized_state() {
        let saved = SavedWindowState {
            x: 0,
            y: 0,
            width: 0,
            height: 0,
            maximized: false,
        };
        assert_eq!(sanitize_window_state(&saved, &[primary_1080p()]), None);
    }

    #[test]
    fn ensure_normal_rect_follows_maximized_window_to_other_monitor() {
        let mut st = SavedWindowState {
            x: 100,
            y: 100,
            width: 1280,
            height: 760,
            maximized: true,
        };
        ensure_normal_rect_on_monitor(&mut st, secondary_right());
        assert!(st.maximized);
        assert!(st.x >= 1920);
        assert_eq!(st.width, 1280);
        assert_eq!(st.height, 760);
    }

    #[test]
    fn roundtrip_save_and_load_state_file() {
        let temp_dir = std::env::temp_dir().join(format!(
            "swiftexplorer_winstate_test_{}",
            std::process::id()
        ));
        let path = temp_dir.join(WINDOW_STATE_FILE);
        let original = SavedWindowState {
            x: 240,
            y: 120,
            width: 1360,
            height: 820,
            maximized: true,
        };
        save_state_to_path(&path, &original).unwrap();
        let loaded = load_state_from_path(&path).unwrap();
        assert_eq!(loaded, original);
        let _ = fs::remove_dir_all(&temp_dir);
    }
}
