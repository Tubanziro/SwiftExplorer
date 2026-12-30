use std::collections::{HashMap, HashSet};
use std::ffi::c_void;
use std::fs::{self, File, OpenOptions};
use std::io;
use std::os::windows::fs::FileTypeExt;
use std::os::windows::io::AsRawHandle;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant, UNIX_EPOCH};

use dashmap::DashMap;
use tauri::{AppHandle, Emitter};
use windows::core::PCWSTR;
use windows::Win32::Foundation::{FILETIME, HANDLE};
use windows::Win32::Storage::FileSystem::{
    CopyFileExW, GetDiskFreeSpaceExW, GetFileAttributesW, GetFileTime, SetFileAttributesW,
    SetFileTime, FILE_ATTRIBUTE_ARCHIVE, FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_READONLY,
    FILE_ATTRIBUTE_SYSTEM, FILE_FLAGS_AND_ATTRIBUTES, INVALID_FILE_ATTRIBUTES,
    LPPROGRESS_ROUTINE_CALLBACK_REASON,
};

use crate::models::{ConflictItem, OpResult, TransferProgressEvent};
use crate::win32_util::{
    clear_readonly, is_inside_real, normalize_win_path_key, path_eq_ignore_case, path_occupied,
    remove_dir_all_force, remove_file_or_link, rename_no_replace, replace_file_atomic,
    replace_file_atomic_io, resolve_item_location, resolve_real_path, to_wide_null,
    to_win32_extended_path, to_win32_extended_path_buf, unique_dest_path, unique_temp_token,
    ERROR_NOT_SAME_DEVICE,
};

const CANCELLED: &str = "キャンセルされました";
const MAX_COPY_DEPTH: u32 = 128;

// `CopyFileExW` flags and callback results (winbase.h)
const COPY_FILE_FAIL_IF_EXISTS: u32 = 0x1;
const COPY_FILE_ALLOW_DECRYPTED_DESTINATION: u32 = 0x8;
const PROGRESS_CONTINUE: u32 = 0;
const PROGRESS_CANCEL: u32 = 1;

pub struct JobControl {
    pub cancel: Arc<AtomicBool>,
    pub paused: Arc<AtomicBool>,
}

/// Serializes transfers so parallel jobs do not thrash the disk.
#[derive(Default)]
struct TransferQueue {
    busy: Mutex<bool>,
    freed: Condvar,
}

/// A place in the transfer queue. A paused job gives its slot back, so it never starves the jobs
/// waiting behind it.
struct QueueSlot<'a> {
    queue: &'a TransferQueue,
    held: bool,
}

impl QueueSlot<'_> {
    /// Waits for the slot. Returns `false` if `cancel` was raised first.
    fn acquire(&mut self, cancel: &AtomicBool) -> bool {
        if self.held {
            return true;
        }
        let mut busy = self.queue.busy.lock().unwrap_or_else(|p| p.into_inner());
        while *busy {
            if cancel.load(Ordering::Relaxed) {
                return false;
            }
            busy = self
                .queue
                .freed
                .wait_timeout(busy, Duration::from_millis(100))
                .unwrap_or_else(|p| p.into_inner())
                .0;
        }
        if cancel.load(Ordering::Relaxed) {
            return false;
        }
        *busy = true;
        self.held = true;
        true
    }

    fn release(&mut self) {
        if self.held {
            self.held = false;
            *self.queue.busy.lock().unwrap_or_else(|p| p.into_inner()) = false;
            self.queue.freed.notify_one();
        }
    }
}

impl Drop for QueueSlot<'_> {
    fn drop(&mut self) {
        self.release();
    }
}

pub struct TransferManager {
    jobs: Arc<DashMap<String, JobControl>>,
    queue: TransferQueue,
}

impl TransferManager {
    pub fn new() -> Self {
        Self {
            jobs: Arc::new(DashMap::new()),
            queue: TransferQueue::default(),
        }
    }

    pub fn cancel(&self, job_id: &str) {
        if let Some(ctrl) = self.jobs.get(job_id) {
            ctrl.cancel.store(true, Ordering::Relaxed);
            ctrl.paused.store(false, Ordering::Relaxed);
        }
    }

    pub fn pause(&self, job_id: &str) {
        if let Some(ctrl) = self.jobs.get(job_id) {
            ctrl.paused.store(true, Ordering::Relaxed);
        }
    }

    pub fn resume(&self, job_id: &str) {
        if let Some(ctrl) = self.jobs.get(job_id) {
            ctrl.paused.store(false, Ordering::Relaxed);
        }
    }

    pub fn register(&self, job_id: &str) -> (Arc<AtomicBool>, Arc<AtomicBool>) {
        let cancel = Arc::new(AtomicBool::new(false));
        let paused = Arc::new(AtomicBool::new(false));
        self.jobs.insert(
            job_id.to_string(),
            JobControl {
                cancel: cancel.clone(),
                paused: paused.clone(),
            },
        );
        (cancel, paused)
    }

    pub fn finish(&self, job_id: &str) {
        self.jobs.remove(job_id);
    }

    fn queue_slot(&self) -> QueueSlot<'_> {
        QueueSlot {
            queue: &self.queue,
            held: false,
        }
    }
}

fn metadata_modified_ms(meta: &fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn get_available_disk_bytes(dir: &Path) -> Option<u64> {
    let wide = to_wide_null(&to_win32_extended_path(&dir.to_string_lossy()));
    let mut free_avail: u64 = 0;
    let mut total: u64 = 0;
    let mut total_free: u64 = 0;
    unsafe {
        GetDiskFreeSpaceExW(
            PCWSTR(wide.as_ptr()),
            Some(&mut free_avail),
            Some(&mut total),
            Some(&mut total_free),
        )
        .ok()?;
    }
    Some(free_avail)
}

fn volume_prefix(p: &Path) -> Option<String> {
    let s = p.to_string_lossy().replace('/', "\\");
    let stripped = s
        .strip_prefix("\\\\?\\UNC\\")
        .map(|r| format!("\\\\{}", r))
        .or_else(|| s.strip_prefix("\\\\?\\").map(|r| r.to_string()))
        .unwrap_or(s);
    if stripped.starts_with("\\\\") {
        let parts: Vec<&str> = stripped
            .trim_start_matches('\\')
            .split('\\')
            .filter(|x| !x.is_empty())
            .collect();
        if parts.len() >= 2 {
            return Some(format!("\\\\{}\\{}", parts[0], parts[1]).to_lowercase());
        }
    } else if stripped.len() >= 2 && stripped.as_bytes()[1] == b':' {
        return Some(stripped[..2].to_ascii_lowercase());
    }
    None
}

fn preserve_file_times_and_attrs(src: &Path, dst: &Path) {
    let src_ext = to_win32_extended_path_buf(src);
    let dst_ext = to_win32_extended_path_buf(dst);
    if let (Ok(src_file), Ok(dst_file)) = (
        File::open(&src_ext),
        OpenOptions::new().write(true).open(&dst_ext),
    ) {
        let mut created = FILETIME::default();
        let mut accessed = FILETIME::default();
        let mut written = FILETIME::default();
        let src_h = HANDLE(src_file.as_raw_handle());
        let dst_h = HANDLE(dst_file.as_raw_handle());
        unsafe {
            if GetFileTime(src_h, Some(&mut created), Some(&mut accessed), Some(&mut written))
                .is_ok()
            {
                let _ = SetFileTime(dst_h, Some(&created), Some(&accessed), Some(&written));
            }
        }
    }

    let src_w = to_wide_null(&src_ext.to_string_lossy());
    let src_attrs = unsafe { GetFileAttributesW(PCWSTR(src_w.as_ptr())) };
    if src_attrs != INVALID_FILE_ATTRIBUTES {
        let keep_mask = FILE_ATTRIBUTE_READONLY.0
            | FILE_ATTRIBUTE_HIDDEN.0
            | FILE_ATTRIBUTE_SYSTEM.0
            | FILE_ATTRIBUTE_ARCHIVE.0;
        let preserved = src_attrs & keep_mask;
        if preserved != 0 {
            let dst_w = to_wide_null(&dst_ext.to_string_lossy());
            unsafe {
                let _ = SetFileAttributesW(
                    PCWSTR(dst_w.as_ptr()),
                    FILE_FLAGS_AND_ATTRIBUTES(preserved),
                );
            }
        }
    }
}

/// True if `direct` (= `dest_root` + name of `src`) IS `src`, even when the destination folder is
/// reached through a junction, a subst drive or a differently cased path.
fn is_same_item(src: &Path, dest_root: &Path, direct: &Path) -> bool {
    path_eq_ignore_case(direct, src)
        || match src.file_name() {
            Some(name) => path_eq_ignore_case(
                &resolve_real_path(dest_root).join(name),
                &resolve_item_location(src),
            ),
            None => false,
        }
}

pub fn check_transfer_conflicts(sources: &[String], dest_dir: &str) -> Vec<ConflictItem> {
    let dest_root = Path::new(dest_dir);
    if !dest_root.is_dir() {
        return Vec::new();
    }
    let mut conflicts = Vec::new();
    for s in sources {
        let src = Path::new(s);
        let Some(fname) = src.file_name() else {
            continue;
        };
        let dst = dest_root.join(fname);
        if is_same_item(src, dest_root, &dst) || !path_occupied(&dst) {
            continue;
        }
        let src_meta = fs::metadata(to_win32_extended_path_buf(src)).ok();
        let dst_meta = fs::metadata(to_win32_extended_path_buf(&dst)).ok();
        conflicts.push(ConflictItem {
            name: fname.to_string_lossy().to_string(),
            src_path: s.clone(),
            dst_path: dst.to_string_lossy().to_string(),
            is_dir: src_meta.as_ref().is_some_and(|m| m.is_dir())
                || dst_meta.as_ref().is_some_and(|m| m.is_dir()),
            src_size: src_meta
                .as_ref()
                .map(|m| if m.is_dir() { 0 } else { m.len() })
                .unwrap_or(0),
            dst_size: dst_meta
                .as_ref()
                .map(|m| if m.is_dir() { 0 } else { m.len() })
                .unwrap_or(0),
            src_modified_ms: src_meta.as_ref().map(metadata_modified_ms).unwrap_or(0),
            dst_modified_ms: dst_meta.as_ref().map(metadata_modified_ms).unwrap_or(0),
        });
    }
    conflicts
}

type ProgressSink<'a> = &'a dyn Fn(TransferProgressEvent);

struct ProgressCtx<'a> {
    emit: ProgressSink<'a>,
    job_id: &'a str,
    is_move: bool,
    total_files: u64,
    total_bytes: u64,
    done_files: u64,
    done_bytes: u64,
    started_at: Instant,
    paused_duration: Duration,
    last_emit: Option<Instant>,
    cancel: &'a AtomicBool,
    paused: &'a AtomicBool,
    slot: QueueSlot<'a>,
}

impl<'a> ProgressCtx<'a> {
    fn maybe_emit(&mut self, current_file: &str, force: bool, status: &str) {
        if !force
            && self
                .last_emit
                .is_some_and(|t| t.elapsed() < Duration::from_millis(75))
        {
            return;
        }
        self.last_emit = Some(Instant::now());
        let active_elapsed = self
            .started_at
            .elapsed()
            .saturating_sub(self.paused_duration)
            .as_secs_f64()
            .max(0.001);
        let speed_bps = if status == "paused" || status == "queued" {
            0
        } else {
            (self.done_bytes as f64 / active_elapsed) as u64
        };
        (self.emit)(TransferProgressEvent {
            job_id: self.job_id.to_string(),
            is_move: self.is_move,
            current_file: current_file.to_string(),
            done_bytes: self.done_bytes,
            total_bytes: self.total_bytes,
            done_files: self.done_files,
            total_files: self.total_files,
            speed_bps,
            status: status.to_string(),
        });
    }

    /// Adds everything below `path` to the totals.
    fn measure(&mut self, path: &Path, depth: u32) -> Result<(), String> {
        const MEASURING: &str = "サイズを計算中...";
        if self.cancel.load(Ordering::Relaxed) {
            return Err(CANCELLED.to_string());
        }
        self.wait_while_paused(MEASURING)?;
        self.maybe_emit(MEASURING, false, "running");
        if depth > MAX_COPY_DEPTH {
            return Ok(());
        }
        let path = to_win32_extended_path_buf(path);
        // Whatever cannot be read here is reported when it is its turn to be copied
        let Ok(meta) = fs::symlink_metadata(&path) else {
            return Ok(());
        };
        if meta.is_file() {
            self.total_files += 1;
            self.total_bytes = self.total_bytes.saturating_add(meta.len());
        } else if meta.is_dir() {
            for entry in fs::read_dir(&path).into_iter().flatten().flatten() {
                self.measure(&entry.path(), depth + 1)?;
            }
        }
        Ok(())
    }

    /// Ends a job that has not transferred anything. The progress display needs a final event.
    fn abort(mut self, manager: &TransferManager, error: String) -> Result<OpResult, String> {
        let cancelled = self.cancel.load(Ordering::Relaxed);
        self.maybe_emit(&error, true, if cancelled { "cancelled" } else { "error" });
        manager.finish(self.job_id);
        Err(error)
    }

    fn wait_while_paused(&mut self, current_file: &str) -> Result<(), String> {
        let mut pause_started: Option<Instant> = None;
        while self.paused.load(Ordering::Relaxed) {
            if self.cancel.load(Ordering::Relaxed) {
                return Err(CANCELLED.to_string());
            }
            if pause_started.is_none() {
                pause_started = Some(Instant::now());
                self.maybe_emit(current_file, true, "paused");
                self.slot.release();
            }
            std::thread::sleep(Duration::from_millis(60));
        }
        if let Some(started) = pause_started {
            self.maybe_emit(current_file, true, "queued");
            if !self.slot.acquire(self.cancel) {
                return Err(CANCELLED.to_string());
            }
            self.paused_duration += started.elapsed();
            self.maybe_emit(current_file, true, "running");
        }
        Ok(())
    }
}

fn copy_file_chunked(src: &Path, dst: &Path, ctx: &mut ProgressCtx<'_>) -> Result<(), String> {
    let fname = src
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    ctx.maybe_emit(&fname, false, "running");

    // Write into a sibling temp file when overwriting an existing file so a mid-copy failure or
    // cancellation never destroys the existing destination file. The temp name is independent of
    // the original name, which may already use all 255 characters.
    let overwriting = path_occupied(dst);
    let stage_path = if overwriting {
        sibling_temp_path(dst)
    } else {
        dst.to_path_buf()
    };

    copy_all_streams(src, &stage_path, &fname, ctx)?;
    // Otherwise the times of a copied read-only file could not be set
    clear_readonly(&stage_path);
    preserve_file_times_and_attrs(src, &stage_path);
    if overwriting {
        clear_readonly(dst);
        if let Err(e) = replace_file_atomic(&stage_path, dst) {
            // The attributes copied from a read-only source would otherwise block the cleanup
            let _ = remove_file_or_link(&stage_path);
            return Err(format!("上書き置換エラー ({}): {}", fname, e));
        }
    }

    ctx.done_files += 1;
    ctx.maybe_emit(&fname, false, "running");
    Ok(())
}

/// What the `CopyFileExW` callback works with.
struct CopyCallback<'c, 'a> {
    ctx: &'c mut ProgressCtx<'a>,
    fname: &'c str,
    /// Bytes of the files copied before this one
    base_bytes: u64,
    /// Set as soon as the destination file is ours
    started: bool,
}

#[allow(clippy::too_many_arguments)]
unsafe extern "system" fn on_copy_progress(
    _total_size: i64,
    _total_transferred: i64,
    _stream_size: i64,
    stream_transferred: i64,
    stream_number: u32,
    _reason: LPPROGRESS_ROUTINE_CALLBACK_REASON,
    _src: HANDLE,
    _dst: HANDLE,
    data: *const c_void,
) -> u32 {
    let state = &mut *(data as *mut CopyCallback<'_, '_>);
    state.started = true;
    // The announced total only covers the main stream, which always comes first
    if stream_number == 1 {
        state.ctx.done_bytes = state
            .base_bytes
            .saturating_add(u64::try_from(stream_transferred).unwrap_or(0));
    }
    if state.ctx.cancel.load(Ordering::Relaxed)
        || state.ctx.wait_while_paused(state.fname).is_err()
    {
        return PROGRESS_CANCEL;
    }
    state.ctx.maybe_emit(state.fname, false, "running");
    PROGRESS_CONTINUE
}

/// Copies `src` to the unoccupied path `dst` together with its alternate data streams, such as the
/// `Zone.Identifier` mark of downloaded files. Leaves nothing behind on failure.
fn copy_all_streams(
    src: &Path,
    dst: &Path,
    fname: &str,
    ctx: &mut ProgressCtx<'_>,
) -> Result<(), String> {
    let src_w = to_wide_null(&to_win32_extended_path(&src.to_string_lossy()));
    let dst_w = to_wide_null(&to_win32_extended_path(&dst.to_string_lossy()));
    let base_bytes = ctx.done_bytes;
    let mut state = CopyCallback {
        ctx,
        fname,
        base_bytes,
        started: false,
    };
    let copied = unsafe {
        CopyFileExW(
            PCWSTR(src_w.as_ptr()),
            PCWSTR(dst_w.as_ptr()),
            Some(on_copy_progress),
            Some(&mut state as *mut CopyCallback<'_, '_> as *const c_void),
            None,
            // If another program created the file in the meantime, fail instead of truncating it
            COPY_FILE_FAIL_IF_EXISTS | COPY_FILE_ALLOW_DECRYPTED_DESTINATION,
        )
    };
    let started = state.started;
    copied.map_err(|e| {
        // Never touch a file that somebody else created under this name
        if started && path_occupied(dst) {
            let _ = remove_file_or_link(dst);
        }
        if ctx.cancel.load(Ordering::Relaxed) {
            CANCELLED.to_string()
        } else {
            format!("コピーエラー ({}): {}", fname, e.message())
        }
    })
}

fn sibling_temp_path(path: &Path) -> PathBuf {
    path.parent()
        .unwrap_or_else(|| Path::new(""))
        .join(format!(".swiftcopy_{}.tmp", unique_temp_token()))
}

/// Runs `produce`, which must create `dst`, while any existing `dst` is parked under a temporary
/// name. The original is deleted only after `produce` succeeded and is put back otherwise.
fn replace_with(dst: &Path, produce: impl FnOnce() -> io::Result<()>) -> io::Result<()> {
    if !path_occupied(dst) {
        return produce();
    }
    let parked = sibling_temp_path(dst);
    rename_no_replace(dst, &parked)?;
    match produce() {
        Ok(()) => {
            let _ = remove_file_or_link(&parked);
            Ok(())
        }
        Err(e) => {
            // `produce` may have created `dst` and failed afterwards
            if path_occupied(dst) {
                let _ = remove_file_or_link(dst);
            }
            let _ = rename_no_replace(&parked, dst);
            Err(e)
        }
    }
}

/// Recreates the link `src` at the unoccupied path `dst`. Fails with `ERROR_PRIVILEGE_NOT_HELD`
/// for users without Developer Mode or administrator rights.
pub fn copy_symlink(src: &Path, dst: &Path) -> io::Result<()> {
    let src_ext = to_win32_extended_path_buf(src);
    let dst_ext = to_win32_extended_path_buf(dst);
    let target = fs::read_link(&src_ext)?;
    // Look at the link itself: its target may be missing
    if fs::symlink_metadata(&src_ext)?.file_type().is_symlink_dir() {
        std::os::windows::fs::symlink_dir(&target, &dst_ext)
    } else {
        std::os::windows::fs::symlink_file(&target, &dst_ext)
    }
}

fn move_symlink(src: &Path, dst: &Path) -> io::Result<()> {
    match rename_no_replace(src, dst) {
        Err(e) if e.raw_os_error() == Some(ERROR_NOT_SAME_DEVICE) => {
            copy_symlink(src, dst)?;
            remove_file_or_link(src)
        }
        other => other,
    }
}

/// How files that already exist in a merged destination folder are treated.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum MergeMode {
    Overwrite,
    OverwriteNewer,
    KeepExisting,
}

fn is_newer(src: &Path, dst: &Path) -> bool {
    let mtime = |p: &Path| {
        fs::metadata(to_win32_extended_path_buf(p))
            .map(|m| metadata_modified_ms(&m))
            .unwrap_or(0)
    };
    mtime(src) > mtime(dst)
}

#[derive(Default)]
struct DirCopyStats {
    /// Links that could not be recreated (missing privilege)
    untransferred_symlinks: usize,
    /// Items left alone because the destination won the conflict
    kept: usize,
    /// Source items that now exist at the destination
    transferred: Vec<PathBuf>,
}

fn copy_dir_chunked(
    src: &Path,
    dst: &Path,
    mode: MergeMode,
    ctx: &mut ProgressCtx<'_>,
    stats: &mut DirCopyStats,
    depth: u32,
) -> Result<(), String> {
    if ctx.cancel.load(Ordering::Relaxed) {
        return Err(CANCELLED.to_string());
    }
    if depth > MAX_COPY_DEPTH {
        return Err(format!("フォルダの階層が深すぎます: {}", src.display()));
    }
    let src = &to_win32_extended_path_buf(src);
    fs::create_dir_all(to_win32_extended_path_buf(dst))
        .map_err(|e| format!("フォルダ作成エラー: {}", e))?;
    for entry in fs::read_dir(src).map_err(|e| format!("フォルダ読込エラー: {}", e))? {
        if ctx.cancel.load(Ordering::Relaxed) {
            return Err(CANCELLED.to_string());
        }
        let entry = entry.map_err(|e| format!("エントリエラー: {}", e))?;
        let ty = entry.file_type().map_err(|e| format!("属性エラー: {}", e))?;
        let from = entry.path();
        let target = dst.join(entry.file_name());
        if ty.is_dir() {
            copy_dir_chunked(&from, &target, mode, ctx, stats, depth + 1)?;
            continue;
        }
        if path_occupied(&target) {
            let replace = match mode {
                MergeMode::Overwrite => true,
                MergeMode::OverwriteNewer => is_newer(&from, &target),
                MergeMode::KeepExisting => false,
            };
            if !replace {
                stats.kept += 1;
                continue;
            }
            if fs::symlink_metadata(to_win32_extended_path_buf(&target)).is_ok_and(|m| m.is_dir()) {
                return Err(format!(
                    "ファイルとフォルダの種別が異なるため上書きできません: {}",
                    target.display()
                ));
            }
        }
        if ty.is_symlink() {
            if replace_with(&target, || copy_symlink(&from, &target)).is_err() {
                stats.untransferred_symlinks += 1;
                continue;
            }
        } else {
            copy_file_chunked(&from, &target, ctx)?;
        }
        if ctx.is_move {
            stats.transferred.push(from);
        }
    }
    Ok(())
}

/// Moves a folder by copy + delete (cross-volume, or merging into an existing folder). The source
/// is deleted only after the whole copy succeeded, and only the items that really arrived.
fn move_dir_by_copy(
    src: &Path,
    dst: &Path,
    mode: MergeMode,
    ctx: &mut ProgressCtx<'_>,
) -> Result<usize, String> {
    let mut stats = DirCopyStats::default();
    copy_dir_chunked(src, dst, mode, ctx, &mut stats, 0)?;
    if stats.untransferred_symlinks > 0 {
        return Err(format!(
            "シンボリックリンク ({} 件) を複製できなかったため移動元フォルダを保護しました: {}",
            stats.untransferred_symlinks,
            src.display()
        ));
    }
    if stats.kept == 0 {
        remove_dir_all_force(src).map_err(|e| format!("移動元削除エラー: {}", e))?;
        return Ok(0);
    }
    for item in &stats.transferred {
        remove_file_or_link(item).map_err(|e| format!("移動元削除エラー: {}", e))?;
    }
    remove_empty_dirs(&to_win32_extended_path_buf(src));
    Ok(stats.kept)
}

/// Removes `dir` and its subfolders as far as they are empty.
fn remove_empty_dirs(dir: &Path) {
    if let Ok(rd) = fs::read_dir(dir) {
        for entry in rd.flatten() {
            if entry.file_type().is_ok_and(|t| t.is_dir()) {
                remove_empty_dirs(&entry.path());
            }
        }
    }
    clear_readonly(dir);
    let _ = fs::remove_dir(dir);
}

/// Execute file copy or move with serialized transfer queue, streaming progress,
/// pause/resume, cancellation, and per-item or global conflict resolution.
/// `conflict_policy`: "rename" | "overwrite" | "skip" | "overwrite_newer"
///
/// If the job stops halfway the result has `ok == false` and still lists the finished items, so
/// that they can be undone. `Err` means nothing was transferred.
#[allow(clippy::too_many_arguments)]
pub fn run_file_transfer(
    app: &AppHandle,
    manager: &TransferManager,
    job_id: &str,
    sources: Vec<String>,
    dest_dir: &str,
    is_move: bool,
    conflict_policy: &str,
    item_policies: Option<HashMap<String, String>>,
) -> Result<OpResult, String> {
    let emit = |ev: TransferProgressEvent| {
        let _ = app.emit("file-transfer-progress", ev);
    };
    transfer_files(
        &emit,
        manager,
        job_id,
        sources,
        dest_dir,
        is_move,
        conflict_policy,
        item_policies,
    )
}

#[allow(clippy::too_many_arguments)]
fn transfer_files(
    emit: ProgressSink<'_>,
    manager: &TransferManager,
    job_id: &str,
    sources: Vec<String>,
    dest_dir: &str,
    is_move: bool,
    conflict_policy: &str,
    item_policies: Option<HashMap<String, String>>,
) -> Result<OpResult, String> {
    let dest_root = Path::new(dest_dir);
    if !dest_root.is_dir() {
        return Err(format!("コピー先フォルダが存在しません: {}", dest_dir));
    }

    let (cancel, paused) = manager.register(job_id);
    let mut ctx = ProgressCtx {
        emit,
        job_id,
        is_move,
        total_files: 0,
        total_bytes: 0,
        done_files: 0,
        done_bytes: 0,
        started_at: Instant::now(),
        paused_duration: Duration::ZERO,
        last_emit: None,
        cancel: &cancel,
        paused: &paused,
        slot: manager.queue_slot(),
    };
    ctx.maybe_emit("準備中...", true, "running");

    // Moving within a volume is a mere rename, however much a folder contains: only what has to be
    // copied is measured
    let dest_vol = volume_prefix(dest_root);
    let is_rename = |src: &Path| is_move && volume_prefix(src) == dest_vol;
    for src in sources.iter().map(Path::new).filter(|s| !is_rename(s)) {
        if let Err(e) = ctx.measure(src, 0) {
            return ctx.abort(manager, e);
        }
    }

    // Pre-flight disk space check when copying or moving across volumes
    let bytes_needed = ctx.total_bytes;
    if bytes_needed > 0 {
        if let Some(avail) = get_available_disk_bytes(dest_root) {
            if bytes_needed > avail {
                let error = format!(
                    "宛先ドライブの空き容量が不足しています（必要: {} MB / 空き: {} MB）",
                    bytes_needed / (1024 * 1024),
                    avail / (1024 * 1024)
                );
                return ctx.abort(manager, error);
            }
        }
    }
    ctx.total_files += sources.iter().filter(|s| is_rename(Path::new(s))).count() as u64;
    ctx.total_files = ctx.total_files.max(1);

    // Emit "queued" while waiting for an active transfer to finish (avoids disk thrashing)
    ctx.maybe_emit("待機中...", true, "queued");
    if !ctx.slot.acquire(&cancel) {
        return ctx.abort(manager, CANCELLED.to_string());
    }
    ctx.started_at = Instant::now();
    ctx.paused_duration = Duration::ZERO;
    ctx.maybe_emit("準備中...", true, "running");

    let item_policy_map: HashMap<String, String> = item_policies
        .unwrap_or_default()
        .into_iter()
        .map(|(k, v)| (normalize_win_path_key(Path::new(&k)), v))
        .collect();

    let mut affected = Vec::new();
    let mut pairs = Vec::new();
    let mut skipped = 0usize;
    let mut kept_in_merge = 0usize;
    let mut untransferred_links = 0usize;
    let mut completed = 0usize;
    let mut had_overwrite = false;
    // Destinations written by THIS job. Two sources with the same name (e.g. search results from
    // different folders) must not overwrite each other, whatever policy was chosen.
    let mut written: HashSet<String> = HashSet::new();

    let res: Result<(), String> = (|| {
        for src_str in &sources {
            if cancel.load(Ordering::Relaxed) {
                return Err(CANCELLED.to_string());
            }
            ctx.wait_while_paused(src_str)?;
            let src = Path::new(src_str);
            let src_ext = to_win32_extended_path_buf(src);
            let Ok(src_lmeta) = fs::symlink_metadata(&src_ext) else {
                continue;
            };
            let src_is_symlink = src_lmeta.file_type().is_symlink();
            let src_is_dir = src_lmeta.is_dir();
            let file_name = src.file_name().ok_or("ファイル名を取得できません")?;
            let fname_str = file_name.to_string_lossy().to_string();

            // Resolved through junctions and `..`: copying a folder into itself never terminates
            if src_is_dir && is_inside_real(dest_root, src) {
                return Err(format!(
                    "フォルダを自分自身の中に移動/コピーできません: {}",
                    src_str
                ));
            }

            let direct = dest_root.join(file_name);
            let same_path = is_same_item(src, dest_root, &direct);
            let direct_lmeta = fs::symlink_metadata(to_win32_extended_path_buf(&direct)).ok();
            let exists_conflict = direct_lmeta.is_some() && !same_path;

            if is_move && same_path {
                continue;
            }

            let direct_key = normalize_win_path_key(&direct);
            let policy = if written.contains(&direct_key) {
                "rename"
            } else {
                item_policy_map
                    .get(&normalize_win_path_key(src))
                    .or_else(|| item_policy_map.get(&direct_key))
                    .map(|s| s.as_str())
                    .unwrap_or(conflict_policy)
            };
            let direct_is_real_dir = direct_lmeta.as_ref().is_some_and(|m| m.is_dir());
            // `overwrite_newer` compares file by file when both sides are folders
            let merge_mode = match policy {
                "overwrite" => MergeMode::Overwrite,
                "overwrite_newer" => MergeMode::OverwriteNewer,
                _ => MergeMode::KeepExisting,
            };
            let overwrite = match policy {
                "overwrite" => true,
                "overwrite_newer" => {
                    (src_is_dir && direct_is_real_dir) || is_newer(src, &direct)
                }
                _ => false,
            };

            let (target, replacing) = if same_path {
                // Copy into the same directory always produces a unique copy name
                (unique_dest_path(dest_root, file_name), false)
            } else if !exists_conflict {
                (direct, false)
            } else if overwrite {
                if src_is_dir != direct_is_real_dir {
                    return Err(format!(
                        "ファイルとフォルダの種別が異なるため上書きできません: {}",
                        fname_str
                    ));
                }
                // A file is replaced in one step at the very end, a merge changes things on the way
                had_overwrite |= src_is_dir;
                (direct, true)
            } else if policy == "skip" || policy == "overwrite_newer" {
                skipped += 1;
                continue;
            } else {
                (unique_dest_path(dest_root, file_name), false)
            };

            if src_is_symlink {
                let done = if is_move {
                    replace_with(&target, || move_symlink(src, &target))
                } else {
                    replace_with(&target, || copy_symlink(src, &target))
                };
                done.map_err(|e| {
                    format!(
                        "シンボリックリンクの{}に失敗しました: {} ({})",
                        if is_move { "移動" } else { "コピー" },
                        fname_str,
                        e
                    )
                })?;
                ctx.done_files += 1;
                ctx.maybe_emit(&fname_str, false, "running");
            } else if is_move {
                // A merge into an existing folder always goes through copy + delete
                let renamed = if replacing && src_is_dir {
                    false
                } else {
                    let attempt = if replacing {
                        clear_readonly(&target);
                        replace_file_atomic_io(src, &target)
                    } else {
                        rename_no_replace(src, &target)
                    };
                    match attempt {
                        Ok(()) => true,
                        // Only a volume change justifies copy + delete. For a locked or protected
                        // source that fallback would delete whatever is not locked.
                        Err(e) if e.raw_os_error() == Some(ERROR_NOT_SAME_DEVICE) => false,
                        Err(e) => return Err(format!("移動エラー ({}): {}", fname_str, e)),
                    }
                };
                if !renamed && is_rename(src) {
                    // Merging folders, or a drive mounted in a folder: there is more to do than
                    // the one step that was announced
                    ctx.total_files = ctx.total_files.saturating_sub(1);
                    ctx.measure(src, 0)?;
                }
                if renamed {
                    ctx.done_files += 1;
                    ctx.maybe_emit(&fname_str, false, "running");
                } else if src_is_dir {
                    kept_in_merge += move_dir_by_copy(src, &target, merge_mode, &mut ctx)?;
                } else {
                    copy_file_chunked(src, &target, &mut ctx)?;
                    remove_file_or_link(src).map_err(|e| format!("移動元削除エラー: {}", e))?;
                }
            } else if src_is_dir {
                let mut stats = DirCopyStats::default();
                let copied = copy_dir_chunked(src, &target, merge_mode, &mut ctx, &mut stats, 0);
                if copied.is_err() && !replacing && path_occupied(&target) {
                    // Undo should also remove the part that was copied
                    let partial = target.to_string_lossy().to_string();
                    affected.push(partial.clone());
                    pairs.push((src_str.clone(), partial));
                }
                copied?;
                kept_in_merge += stats.kept;
                untransferred_links += stats.untransferred_symlinks;
            } else {
                copy_file_chunked(src, &target, &mut ctx)?;
            }

            had_overwrite |= replacing;
            completed += 1;
            written.insert(normalize_win_path_key(&target));
            let dst_s = target.to_string_lossy().to_string();
            affected.push(dst_s.clone());
            pairs.push((src_str.clone(), dst_s));
        }
        Ok(())
    })();

    let cancelled = cancel.load(Ordering::Relaxed);
    manager.finish(job_id);

    let verb = if is_move { "移動" } else { "コピー" };
    match res {
        Ok(()) => {
            ctx.maybe_emit("完了", true, "done");
            let mut notes = Vec::new();
            if skipped + kept_in_merge > 0 {
                notes.push(format!("{} 件スキップ", skipped + kept_in_merge));
            }
            if untransferred_links > 0 {
                notes.push(format!("リンク {} 件は複製できませんでした", untransferred_links));
            }
            let mut msg = format!("{} 件を{}しました", affected.len(), verb);
            if !notes.is_empty() {
                msg.push_str(&format!("（{}）", notes.join("、")));
            }
            Ok(OpResult {
                ok: true,
                message: msg,
                affected,
                pairs,
                had_overwrite,
            })
        }
        Err(e) => {
            ctx.maybe_emit(&e, true, if cancelled { "cancelled" } else { "error" });
            let message = if completed == 0 {
                e
            } else {
                format!("{}（{} 件は{}済み）", e, completed, verb)
            };
            Ok(OpResult {
                ok: false,
                message,
                affected,
                pairs,
                had_overwrite,
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::SystemTime;

    #[test]
    fn check_transfer_conflicts_detects_existing_targets_case_insensitively() {
        let base = std::env::temp_dir().join(format!(
            "swift_explorer_conflict_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base);
        let src = base.join("src");
        let dst = base.join("dst");
        fs::create_dir_all(&src).unwrap();
        fs::create_dir_all(&dst).unwrap();

        let a_src = src.join("a.txt");
        let b_src = src.join("b.txt");
        fs::write(&a_src, b"12345").unwrap();
        fs::write(&b_src, b"hello").unwrap();
        fs::write(dst.join("a.txt"), b"old").unwrap();

        let conflicts = check_transfer_conflicts(
            &[
                a_src.to_string_lossy().to_string(),
                b_src.to_string_lossy().to_string(),
            ],
            &dst.to_string_lossy(),
        );
        assert_eq!(conflicts.len(), 1);
        assert_eq!(conflicts[0].name, "a.txt");
        assert_eq!(conflicts[0].src_size, 5);
        assert_eq!(conflicts[0].dst_size, 3);

        // Copying into the same directory with different casing is NOT treated as an overwrite conflict
        let same_dir_upper = src.to_string_lossy().to_uppercase();
        let self_conflicts = check_transfer_conflicts(
            &[a_src.to_string_lossy().to_string()],
            &same_dir_upper,
        );
        assert!(self_conflicts.is_empty());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn preserve_file_times_keeps_original_mtime() {
        let base = std::env::temp_dir().join(format!(
            "swift_explorer_mtime_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();

        let src = base.join("src.txt");
        let dst = base.join("dst.txt");
        fs::write(&src, b"abc").unwrap();
        fs::write(&dst, b"abc").unwrap();

        // Set src mtime to a fixed historical timestamp (2020-01-01)
        let old_ft = FILETIME {
            dwLowDateTime: 0x0000_0000,
            dwHighDateTime: 0x01D5_C030,
        };
        {
            let f = OpenOptions::new().write(true).open(&src).unwrap();
            unsafe {
                let _ = SetFileTime(HANDLE(f.as_raw_handle()), None, None, Some(&old_ft));
            }
        }

        preserve_file_times_and_attrs(&src, &dst);

        let src_m = metadata_modified_ms(&fs::metadata(&src).unwrap());
        let dst_m = metadata_modified_ms(&fs::metadata(&dst).unwrap());
        assert!((src_m - dst_m).abs() < 100);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn atomic_replace_preserves_existing_target_when_source_fails() {
        let base = std::env::temp_dir().join(format!(
            "swift_explorer_atomic_replace_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();

        let missing_src = base.join("does_not_exist.txt");
        let existing_dst = base.join("precious.txt");
        fs::write(&existing_dst, b"keep-me").unwrap();

        assert!(replace_file_atomic(&missing_src, &existing_dst).is_err());
        assert_eq!(fs::read_to_string(&existing_dst).unwrap(), "keep-me");

        let _ = fs::remove_dir_all(&base);
    }

    fn temp_base(label: &str) -> PathBuf {
        let base = std::env::temp_dir().join(format!("swift_{}_{}", label, unique_temp_token()));
        fs::create_dir_all(&base).unwrap();
        base
    }

    #[test]
    fn failed_link_creation_keeps_the_existing_destination() {
        let base = temp_base("replace_with");
        let dst = base.join("precious.txt");
        fs::write(&dst, b"keep-me").unwrap();

        // ERROR_PRIVILEGE_NOT_HELD, as raised by symlink creation for ordinary users
        let res = replace_with(&dst, || Err(io::Error::from_raw_os_error(1314)));
        assert!(res.is_err());
        assert_eq!(fs::read_to_string(&dst).unwrap(), "keep-me");

        replace_with(&dst, || fs::write(&dst, b"new")).unwrap();
        assert_eq!(fs::read_to_string(&dst).unwrap(), "new");
        assert_eq!(fs::read_dir(&base).unwrap().count(), 1, "no temp files left behind");
        remove_dir_all_force(&base).unwrap();
    }

    #[test]
    fn paused_job_hands_its_slot_to_the_next_one() {
        let mgr = TransferManager::new();
        let never = AtomicBool::new(false);
        let mut first = mgr.queue_slot();
        let mut second = mgr.queue_slot();
        assert!(first.acquire(&never));
        assert!(!second.acquire(&AtomicBool::new(true)), "busy + cancelled");
        first.release(); // paused
        assert!(second.acquire(&never));
        drop(second);
        assert!(first.acquire(&never)); // resumed
    }

    fn path_str(p: &Path) -> String {
        p.to_string_lossy().to_string()
    }

    fn transfer(
        emit: ProgressSink<'_>,
        manager: &TransferManager,
        sources: &[&Path],
        dest: &Path,
        is_move: bool,
        policy: &str,
    ) -> OpResult {
        let sources = sources.iter().map(|p| path_str(p)).collect();
        transfer_files(emit, manager, "job", sources, &path_str(dest), is_move, policy, None)
            .unwrap()
    }

    /// `x\a.txt`, `x\b.txt`, `x\c.txt` and an empty folder `dst`
    fn three_files(label: &str) -> (PathBuf, [PathBuf; 3], PathBuf) {
        let base = temp_base(label);
        let dst = base.join("dst");
        fs::create_dir_all(&dst).unwrap();
        fs::create_dir_all(base.join("x")).unwrap();
        let files = ["a.txt", "b.txt", "c.txt"].map(|n| base.join("x").join(n));
        for f in &files {
            fs::write(f, b"data").unwrap();
        }
        (base, files, dst)
    }

    #[test]
    fn a_failed_move_still_reports_the_items_already_moved() {
        use std::os::windows::fs::OpenOptionsExt;
        let (base, [a, b, c], dst) = three_files("partial_move");
        let lock = OpenOptions::new().read(true).share_mode(0).open(&b).unwrap();

        let res = transfer(&|_| {}, &TransferManager::new(), &[&a, &b, &c], &dst, true, "rename");
        drop(lock);
        assert!(!res.ok);
        assert_eq!(res.pairs, [(path_str(&a), path_str(&dst.join("a.txt")))]);
        assert_eq!(res.affected, [path_str(&dst.join("a.txt"))]);
        assert!(!a.exists() && b.exists() && c.exists());

        // The reported pairs are all that is needed to undo it
        let back = res.pairs.into_iter().map(|(from, to)| (to, from)).collect();
        crate::shell_ops::move_exact_pairs(back).unwrap();
        assert!(a.exists());
        remove_dir_all_force(&base).unwrap();
    }

    #[test]
    fn a_cancelled_copy_reports_finished_items_and_leaves_no_partial_file() {
        let (base, [a, b, c], dst) = three_files("partial_copy");
        let manager = TransferManager::new();
        let cancel_at_b = |ev: TransferProgressEvent| {
            // Slower than the throttling, so that every step is announced
            std::thread::sleep(Duration::from_millis(80));
            if ev.current_file == "b.txt" {
                manager.cancel("job");
            }
        };
        let res = transfer(&cancel_at_b, &manager, &[&a, &b, &c], &dst, false, "rename");
        assert!(!res.ok);
        assert!(res.message.starts_with(CANCELLED), "{}", res.message);
        assert_eq!(res.affected, [path_str(&dst.join("a.txt"))]);
        assert_eq!(fs::read_dir(&dst).unwrap().count(), 1);

        // A folder that was only partly copied can be undone as well
        let sub = base.join("dst2");
        fs::create_dir_all(&sub).unwrap();
        let res = transfer(&cancel_at_b, &manager, &[&base.join("x")], &sub, false, "rename");
        assert!(!res.ok);
        assert_eq!(res.affected, [path_str(&sub.join("x"))]);
        remove_dir_all_force(&base).unwrap();
    }

    #[test]
    fn moving_a_folder_within_a_drive_does_not_look_at_its_contents() {
        let (base, [a, ..], dst) = three_files("rename_move");
        let folder = base.join("x");
        let events = std::cell::RefCell::new(Vec::new());
        let record = |ev| events.borrow_mut().push(ev);
        let manager = TransferManager::new();
        assert!(transfer(&record, &manager, &[&folder], &dst, true, "rename").ok);
        assert!(!folder.exists() && dst.join("x").join("a.txt").exists());
        for ev in events.take() {
            assert!(ev.total_files <= 1 && ev.total_bytes == 0, "{ev:?}");
        }

        // Merging into an existing folder copies file by file, so there the contents count
        fs::create_dir_all(&folder).unwrap();
        for name in ["a.txt", "new.txt"] {
            fs::write(folder.join(name), b"newer").unwrap();
        }
        assert!(transfer(&record, &manager, &[&folder], &dst, true, "overwrite").ok);
        let events = events.take();
        let last = events.last().unwrap();
        assert_eq!(last.status, "done");
        assert_eq!((last.done_files, last.total_files), (2, 2));
        assert_eq!((last.done_bytes, last.total_bytes), (10, 10));
        assert!(!a.exists());
        remove_dir_all_force(&base).unwrap();
    }

    #[test]
    fn a_copy_shows_up_at_once_and_can_be_cancelled_while_measuring() {
        let (base, _, dst) = three_files("cancel_measure");
        let manager = TransferManager::new();
        let events = std::cell::RefCell::new(Vec::new());
        let cancel_when_counting = |ev: TransferProgressEvent| {
            std::thread::sleep(Duration::from_millis(80)); // longer than the throttling
            if ev.total_files == 1 {
                manager.cancel("job");
            }
            events.borrow_mut().push(ev);
        };
        let res = transfer_files(
            &cancel_when_counting,
            &manager,
            "job",
            vec![path_str(&base.join("x"))],
            &path_str(&dst),
            false,
            "rename",
            None,
        );
        assert_eq!(res.unwrap_err(), CANCELLED);
        let events = events.take();
        assert_eq!((events[0].total_files, events[0].status.as_str()), (0, "running"));
        let last = events.last().unwrap();
        assert_eq!(last.status, "cancelled");
        assert!(last.total_files < 3, "stopped before everything was counted");
        assert_eq!(fs::read_dir(&dst).unwrap().count(), 0);
        remove_dir_all_force(&base).unwrap();
    }

    #[test]
    fn a_failed_overwrite_does_not_block_undoing_the_rest() {
        use std::os::windows::fs::OpenOptionsExt;
        let (base, [a, b, _], dst) = three_files("partial_overwrite");
        fs::write(dst.join("b.txt"), b"old").unwrap();
        let lock = OpenOptions::new().read(true).share_mode(0).open(&b).unwrap();
        let res = transfer(&|_| {}, &TransferManager::new(), &[&a, &b], &dst, true, "overwrite");
        drop(lock);
        assert!(!res.ok && !res.had_overwrite);
        assert_eq!(fs::read(dst.join("b.txt")).unwrap(), b"old");

        let res = transfer(&|_| {}, &TransferManager::new(), &[&b], &dst, true, "overwrite");
        assert!(res.ok && res.had_overwrite);
        remove_dir_all_force(&base).unwrap();
    }

    #[test]
    fn alternate_data_streams_survive_copying_and_moving() {
        const MARK: &str = "[ZoneTransfer]\r\nZoneId=3\r\n";
        let mark_of = |p: &Path| fs::read_to_string(format!("{}:Zone.Identifier", p.display()));
        let (base, [a, b, c], dst) = three_files("streams");
        for f in [&a, &b, &c] {
            fs::write(format!("{}:Zone.Identifier", f.display()), MARK).unwrap();
        }
        // A read-only source must not get in the way of times and attributes
        let old = SystemTime::UNIX_EPOCH + Duration::from_secs(1_500_000_000);
        File::options().write(true).open(&a).unwrap().set_modified(old).unwrap();
        let mut perms = fs::metadata(&a).unwrap().permissions();
        perms.set_readonly(true);
        fs::set_permissions(&a, perms).unwrap();

        let manager = TransferManager::new();
        assert!(transfer(&|_| {}, &manager, &[&a], &dst, false, "rename").ok);
        let copy = dst.join("a.txt");
        assert_eq!(fs::read(&copy).unwrap(), b"data");
        assert_eq!(mark_of(&copy).unwrap(), MARK);
        let meta = fs::metadata(&copy).unwrap();
        assert!(meta.permissions().readonly());
        assert_eq!(meta.modified().unwrap(), old);
        assert_eq!(meta.created().unwrap(), fs::metadata(&a).unwrap().created().unwrap());

        // Overwriting goes through a temporary file
        fs::write(dst.join("b.txt"), b"old").unwrap();
        assert!(transfer(&|_| {}, &manager, &[&b], &dst, false, "overwrite").ok);
        assert_eq!(mark_of(&dst.join("b.txt")).unwrap(), MARK);

        // Merging folders copies and then deletes the source, like a move to another drive
        fs::create_dir_all(dst.join("x")).unwrap();
        let folder = base.join("x");
        assert!(transfer(&|_| {}, &manager, &[&folder], &dst, true, "overwrite").ok);
        assert!(!folder.exists());
        assert_eq!(mark_of(&dst.join("x").join("c.txt")).unwrap(), MARK);
        remove_dir_all_force(&base).unwrap();
    }

    #[test]
    fn same_item_is_recognized_through_dotdot() {
        let base = temp_base("same_item");
        fs::create_dir_all(base.join("sub")).unwrap();
        let file = base.join("a.txt");
        fs::write(&file, b"a").unwrap();
        let alias = base.join("sub").join("..");
        assert!(is_same_item(&file, &alias, &alias.join("a.txt")));
        assert!(is_inside_real(&base.join("sub").join("..").join("sub"), &base.join("sub")));
        remove_dir_all_force(&base).unwrap();
    }
}
