use std::cell::RefCell;
use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use dashmap::DashMap;
use rayon::prelude::*;
use tauri::{AppHandle, Emitter};
use windows::core::PCWSTR;
use windows::Win32::Foundation::{HANDLE, INVALID_HANDLE_VALUE};
use windows::Win32::Storage::FileSystem::{
    FindClose, FindFirstFileExW, FindNextFileW, FindExInfoBasic, FindExSearchNameMatch,
    FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_OFFLINE,
    FILE_ATTRIBUTE_SYSTEM, FIND_FIRST_EX_LARGE_FETCH,
    WIN32_FIND_DATAW,
};

use crate::fs_win32::normalize_dir_path;
use crate::models::{FileEntry, SearchBatchEvent};
use crate::win32_util::{
    decode_cp932, filetime_to_unix_ms, is_link_reparse, join_child_path as join_child, make_search_pattern,
    to_win32_extended_path_buf, wide_buf_to_string,
};

const FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS: u32 = 0x0040_0000;
const FILE_ATTRIBUTE_RECALL_ON_OPEN: u32 = 0x0004_0000;
const MAX_RESULTS: usize = 2000;
const MAX_CONTENT_SEARCH_BYTES: usize = 4 * 1024 * 1024;
const MAX_SEARCH_DEPTH: u32 = 64;
/// Capacity each search thread may keep between files
const RETAINED_READ_BUF_BYTES: usize = 256 * 1024;

thread_local! {
    static CONTENT_READ_BUF: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

fn build_search_pool() -> Option<Arc<rayon::ThreadPool>> {
    let threads = std::thread::available_parallelism()
        .map(|n| (n.get() / 2).clamp(2, 4))
        .unwrap_or(2);
    rayon::ThreadPoolBuilder::new()
        .num_threads(threads)
        .thread_name(|idx| format!("swift-search-{}", idx))
        .build()
        .ok()
        .map(Arc::new)
}

pub struct SearchManager {
    pane_cancels: Arc<DashMap<String, Arc<AtomicBool>>>,
    pool: Option<Arc<rayon::ThreadPool>>,
}

impl SearchManager {
    pub fn new() -> Self {
        Self {
            pane_cancels: Arc::new(DashMap::new()),
            pool: build_search_pool(),
        }
    }

    pub fn cancel_pane(&self, pane_id: &str) {
        if let Some((_, flag)) = self.pane_cancels.remove(pane_id) {
            flag.store(true, Ordering::Relaxed);
        }
    }

    pub fn start_search(
        &self,
        app: AppHandle,
        pane_id: String,
        search_id: u64,
        root_dir: String,
        query: String,
        show_hidden: bool,
    ) {
        let cancel = Arc::new(AtomicBool::new(false));
        // One atomic swap: with separate remove + insert, two concurrent starts could overwrite each
        // other's flag and leave the older search running uncancellably
        if let Some(previous) = self.pane_cancels.insert(pane_id.clone(), cancel.clone()) {
            previous.store(true, Ordering::Relaxed);
        }
        let pane_cancels = self.pane_cancels.clone();

        let parsed = ParsedQuery::parse(&query);
        let root_norm = normalize_dir_path(&root_dir);
        let pool = self.pool.clone();

        tauri::async_runtime::spawn_blocking(move || {
            let emit = |entries: Vec<FileEntry>, scanned_dirs: u64, done: bool, truncated: bool| {
                let _ = app.emit(
                    "search-result-batch",
                    SearchBatchEvent {
                        pane_id: pane_id.clone(),
                        search_id,
                        entries,
                        scanned_dirs,
                        done,
                        truncated,
                    },
                );
            };
            let walk = SearchWalk {
                query: &parsed,
                show_hidden,
                cancel: &cancel,
                limit_reached: AtomicBool::new(false),
                too_deep: AtomicBool::new(false),
                scanned_dirs: AtomicU64::new(0),
                found_count: AtomicU64::new(0),
                batch: Mutex::new(Vec::with_capacity(64)),
                emit_batch: &|entries, scanned| emit(entries, scanned, false, false),
            };
            match pool {
                Some(ref p) => p.install(|| walk.visit(&root_norm, 0)),
                None => walk.visit(&root_norm, 0),
            }

            pane_cancels.remove_if(&pane_id, |_, flag| Arc::ptr_eq(flag, &cancel));
            if cancel.load(Ordering::Relaxed) {
                return;
            }
            let remaining = walk.take_batch();
            emit(
                remaining,
                walk.scanned_dirs.load(Ordering::Relaxed),
                true,
                walk.is_truncated(),
            );
        });
    }
}

struct ParsedQuery {
    name_terms: Vec<String>,
    wildcards: Vec<String>,
    ext_filter: Option<String>,
    min_size: Option<u64>,
    max_size: Option<u64>,
    modified_after_ms: Option<i64>,
    modified_before_ms: Option<i64>,
    content_terms: Vec<String>,
    only_dirs: bool,
    only_files: bool,
}

impl ParsedQuery {
    fn parse(raw: &str) -> Self {
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let mut q = Self {
            name_terms: Vec::new(),
            wildcards: Vec::new(),
            ext_filter: None,
            min_size: None,
            max_size: None,
            modified_after_ms: None,
            modified_before_ms: None,
            content_terms: Vec::new(),
            only_dirs: false,
            only_files: false,
        };
        for token in raw.split_whitespace() {
            let low = token.to_lowercase();
            if let Some(ext) = low.strip_prefix("ext:") {
                let clean = ext.trim_start_matches('.');
                if !clean.is_empty() {
                    q.ext_filter = Some(clean.to_string());
                }
            } else if let Some(sz) = low.strip_prefix("size:>") {
                q.min_size = parse_size_spec(sz);
            } else if let Some(sz) = low.strip_prefix("size:<") {
                q.max_size = parse_size_spec(sz);
            } else if let Some(dt) = low.strip_prefix("modified:>") {
                q.modified_after_ms = parse_date_spec(dt, now_ms);
            } else if let Some(dt) = low.strip_prefix("modified:<") {
                q.modified_before_ms = parse_date_spec(dt, now_ms);
            } else if let Some(dt) = low.strip_prefix("date:>") {
                q.modified_after_ms = parse_date_spec(dt, now_ms);
            } else if let Some(dt) = low.strip_prefix("date:<") {
                q.modified_before_ms = parse_date_spec(dt, now_ms);
            } else if let Some(ct) = low.strip_prefix("content:") {
                if !ct.is_empty() {
                    q.content_terms.push(ct.to_string());
                    q.only_files = true;
                }
            } else if let Some(ct) = low.strip_prefix("text:") {
                if !ct.is_empty() {
                    q.content_terms.push(ct.to_string());
                    q.only_files = true;
                }
            } else if low == "type:dir" || low == "type:folder" {
                q.only_dirs = true;
            } else if low == "type:file" {
                q.only_files = true;
            } else if low.contains('*') || low.contains('?') {
                q.wildcards.push(low);
            } else {
                q.name_terms.push(low);
            }
        }
        q
    }

    fn matches(&self, entry: &FileEntry) -> bool {
        if self.only_dirs && !entry.is_dir {
            return false;
        }
        if self.only_files && entry.is_dir {
            return false;
        }
        if let Some(ref ext) = self.ext_filter {
            if entry.is_dir || entry.extension != *ext {
                return false;
            }
        }
        if let Some(min_sz) = self.min_size {
            if entry.is_dir || entry.size < min_sz {
                return false;
            }
        }
        if let Some(max_sz) = self.max_size {
            if entry.is_dir || entry.size > max_sz {
                return false;
            }
        }
        if let Some(after) = self.modified_after_ms {
            if entry.modified_ms < after {
                return false;
            }
        }
        if let Some(before) = self.modified_before_ms {
            if entry.modified_ms > before {
                return false;
            }
        }
        let lower_name = entry.name.to_lowercase();
        for term in &self.name_terms {
            if !lower_name.contains(term) {
                return false;
            }
        }
        for pat in &self.wildcards {
            if !wildcard_match(pat, &lower_name) {
                return false;
            }
        }
        if !self.content_terms.is_empty() {
            if entry.is_dir
                || entry.is_cloud_only
                || entry.size == 0
                || entry.size > MAX_CONTENT_SEARCH_BYTES as u64
            {
                return false;
            }
            if !file_contains_all_terms(&entry.path, entry.size as usize, &self.content_terms) {
                return false;
            }
        }
        true
    }
}

fn parse_date_spec(raw: &str, now_ms: i64) -> Option<i64> {
    let s = raw.trim().to_ascii_lowercase();
    if let Some(n) = s.strip_suffix('d') {
        let days = n.parse::<i64>().ok()?;
        return Some(now_ms.saturating_sub(days.saturating_mul(86_400_000)));
    }
    if let Some(n) = s.strip_suffix('h') {
        let hours = n.parse::<i64>().ok()?;
        return Some(now_ms.saturating_sub(hours.saturating_mul(3_600_000)));
    }
    if let Some(n) = s.strip_suffix('w') {
        let weeks = n.parse::<i64>().ok()?;
        return Some(now_ms.saturating_sub(weeks.saturating_mul(7 * 86_400_000)));
    }
    // Parse YYYY-MM-DD
    let parts: Vec<&str> = s.split(['-', '/']).collect();
    if parts.len() == 3 {
        let y = parts[0].parse::<i64>().ok()?;
        let m = parts[1].parse::<i64>().ok()?;
        let d = parts[2].parse::<i64>().ok()?;
        if !(1970..=2200).contains(&y) || !(1..=12).contains(&m) || !(1..=31).contains(&d) {
            return None;
        }
        let y_adj = y - if m <= 2 { 1 } else { 0 };
        let era = if y_adj >= 0 { y_adj } else { y_adj - 399 } / 400;
        let yoe = y_adj - era * 400;
        let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
        let days = era * 146097 + doe - 719468;
        return Some(days.saturating_mul(86_400_000));
    }
    None
}

fn file_contains_all_terms(path: &str, expected_size: usize, terms: &[String]) -> bool {
    let ext_path = to_win32_extended_path_buf(Path::new(path));
    let Ok(mut f) = File::open(&ext_path) else {
        return false;
    };
    let read_cap = expected_size.clamp(1, MAX_CONTENT_SEARCH_BYTES) as u64;
    CONTENT_READ_BUF.with(|cell| {
        let mut buf = cell.borrow_mut();
        buf.clear();
        let found = read_text_and_match(&mut f, read_cap, &mut buf, terms);
        buf.clear();
        buf.shrink_to(RETAINED_READ_BUF_BYTES);
        found
    })
}

fn read_text_and_match(f: &mut File, read_cap: u64, buf: &mut Vec<u8>, terms: &[String]) -> bool {
    const SAMPLE_BYTES: u64 = 2048;
    // Look at the head first so binary files are skipped without reading megabytes
    if f.by_ref()
        .take(SAMPLE_BYTES.min(read_cap))
        .read_to_end(buf)
        .is_err()
        || buf.contains(&0)
    {
        return false;
    }
    if f.take(read_cap.saturating_sub(buf.len() as u64))
        .read_to_end(buf)
        .is_err()
    {
        return false;
    }
    let text = if let Ok(s) = std::str::from_utf8(buf) {
        s.to_lowercase()
    } else if let Some(s) = decode_cp932(buf) {
        s.to_lowercase()
    } else {
        String::from_utf8_lossy(buf).to_lowercase()
    };
    terms.iter().all(|t| text.contains(t))
}

fn parse_size_spec(raw: &str) -> Option<u64> {
    let s = raw.trim().to_ascii_lowercase();
    let (num_part, mult): (&str, u64) = if let Some(n) = s.strip_suffix("gb") {
        (n, 1024 * 1024 * 1024)
    } else if let Some(n) = s.strip_suffix("mb") {
        (n, 1024 * 1024)
    } else if let Some(n) = s.strip_suffix("kb") {
        (n, 1024)
    } else if let Some(n) = s.strip_suffix('g') {
        (n, 1024 * 1024 * 1024)
    } else if let Some(n) = s.strip_suffix('m') {
        (n, 1024 * 1024)
    } else if let Some(n) = s.strip_suffix('k') {
        (n, 1024)
    } else if let Some(n) = s.strip_suffix('b') {
        (n, 1)
    } else {
        (s.as_str(), 1)
    };
    num_part.trim().parse::<f64>().ok().map(|v| (v * mult as f64) as u64)
}

fn wildcard_match(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let mut star_pi: Option<usize> = None;
    let mut star_ti: usize = 0;

    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_pi = Some(pi);
            star_ti = ti;
            pi += 1;
        } else if let Some(sp) = star_pi {
            pi = sp + 1;
            star_ti += 1;
            ti = star_ti;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

struct SearchWalk<'a> {
    query: &'a ParsedQuery,
    show_hidden: bool,
    cancel: &'a AtomicBool,
    limit_reached: AtomicBool,
    too_deep: AtomicBool,
    scanned_dirs: AtomicU64,
    found_count: AtomicU64,
    batch: Mutex<Vec<FileEntry>>,
    emit_batch: &'a (dyn Fn(Vec<FileEntry>, u64) + Sync),
}

impl SearchWalk<'_> {
    fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }

    fn should_stop(&self) -> bool {
        self.cancelled() || self.limit_reached.load(Ordering::Relaxed)
    }

    fn is_truncated(&self) -> bool {
        self.limit_reached.load(Ordering::Relaxed) || self.too_deep.load(Ordering::Relaxed)
    }

    fn take_batch(&self) -> Vec<FileEntry> {
        std::mem::take(&mut *self.batch.lock().unwrap_or_else(|p| p.into_inner()))
    }

    fn add_hits(&self, hits: Vec<FileEntry>) {
        if hits.is_empty() {
            return;
        }
        let full = {
            let mut batch = self.batch.lock().unwrap_or_else(|p| p.into_inner());
            batch.extend(hits);
            (batch.len() >= 32).then(|| std::mem::take(&mut *batch))
        };
        if let Some(entries) = full {
            (self.emit_batch)(entries, self.scanned_dirs.load(Ordering::Relaxed));
        }
    }

    fn visit(&self, dir: &str, depth: u32) {
        if self.should_stop() {
            return;
        }
        if depth > MAX_SEARCH_DEPTH {
            self.too_deep.store(true, Ordering::Relaxed);
            return;
        }
        self.scanned_dirs.fetch_add(1, Ordering::Relaxed);

        let mut hits = Vec::new();
        let mut subdirs = Vec::new();
        self.scan_dir(dir, &mut hits, &mut subdirs);
        // Reaching the result limit ends the walk, but everything found so far must still be shown
        if !self.cancelled() {
            self.add_hits(hits);
        }

        if self.should_stop() {
            return;
        }
        if depth < 3 && subdirs.len() > 1 {
            subdirs
                .par_iter()
                .for_each(|sub| self.visit(sub, depth + 1));
        } else {
            for sub in &subdirs {
                if self.should_stop() {
                    break;
                }
                self.visit(sub, depth + 1);
            }
        }
    }

    fn scan_dir(&self, dir: &str, hits: &mut Vec<FileEntry>, subdirs: &mut Vec<String>) {
        let search_wide = make_search_pattern(dir);
        let mut find_data = WIN32_FIND_DATAW::default();
        let handle: HANDLE = match unsafe {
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
            _ => return,
        };

        while !self.should_stop() {
            if let Some(entry) = self.to_visible_entry(dir, &find_data) {
                if entry.is_dir && !entry.is_symlink {
                    subdirs.push(entry.path.clone());
                }
                if self.query.matches(&entry) {
                    let found_before = self.found_count.fetch_add(1, Ordering::Relaxed) as usize;
                    if found_before < MAX_RESULTS {
                        hits.push(entry);
                    } else {
                        self.limit_reached.store(true, Ordering::Relaxed);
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
    }

    fn to_visible_entry(&self, dir: &str, find_data: &WIN32_FIND_DATAW) -> Option<FileEntry> {
        let name = wide_buf_to_string(&find_data.cFileName);
        if name == "." || name == ".." {
            return None;
        }
        let attrs = find_data.dwFileAttributes;
        let is_hidden = (attrs & FILE_ATTRIBUTE_HIDDEN.0) != 0;
        let is_system = (attrs & FILE_ATTRIBUTE_SYSTEM.0) != 0;
        if !self.show_hidden && (is_hidden || is_system) {
            return None;
        }
        let is_dir = (attrs & FILE_ATTRIBUTE_DIRECTORY.0) != 0;
        let is_cloud_only = (attrs
            & (FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS
                | FILE_ATTRIBUTE_RECALL_ON_OPEN
                | FILE_ATTRIBUTE_OFFLINE.0))
            != 0;
        let extension = if is_dir {
            String::new()
        } else {
            Path::new(&name)
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_ascii_lowercase())
                .unwrap_or_default()
        };
        Some(FileEntry {
            path: join_child(dir, &name),
            name,
            is_dir,
            is_hidden,
            is_system,
            is_symlink: is_link_reparse(attrs, find_data.dwReserved0),
            is_cloud_only,
            size: if is_dir {
                0
            } else {
                ((find_data.nFileSizeHigh as u64) << 32) | (find_data.nFileSizeLow as u64)
            },
            modified_ms: filetime_to_unix_ms(find_data.ftLastWriteTime),
            created_ms: filetime_to_unix_ms(find_data.ftCreationTime),
            extension,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_wildcard_and_size_parser() {
        assert!(wildcard_match("*.png", "photo.png"));
        assert!(!wildcard_match("*.png", "photo.jpg"));
        assert!(wildcard_match("foo*bar?.txt", "foo123barx.txt"));
        assert_eq!(parse_size_spec("10mb"), Some(10 * 1024 * 1024));
        assert_eq!(parse_size_spec("2kb"), Some(2048));
        let now = 1_700_000_000_000i64;
        assert_eq!(parse_date_spec("7d", now), Some(now - 7 * 86_400_000));
        assert!(parse_date_spec("2026-01-15", now).is_some());
    }

    fn run_walk(root: &Path, query: &str) -> (usize, bool) {
        let parsed = ParsedQuery::parse(query);
        let cancel = AtomicBool::new(false);
        let emitted = AtomicU64::new(0);
        let walk = SearchWalk {
            query: &parsed,
            show_hidden: true,
            cancel: &cancel,
            limit_reached: AtomicBool::new(false),
            too_deep: AtomicBool::new(false),
            scanned_dirs: AtomicU64::new(0),
            found_count: AtomicU64::new(0),
            batch: Mutex::new(Vec::new()),
            emit_batch: &|entries, _| {
                emitted.fetch_add(entries.len() as u64, Ordering::Relaxed);
            },
        };
        walk.visit(&root.to_string_lossy(), 0);
        let total = emitted.load(Ordering::Relaxed) as usize + walk.take_batch().len();
        (total, walk.is_truncated())
    }

    #[test]
    fn hits_are_kept_when_one_folder_exceeds_the_result_limit() {
        let base = std::env::temp_dir().join(format!(
            "swift_search_{}",
            crate::win32_util::unique_temp_token()
        ));
        std::fs::create_dir_all(&base).unwrap();
        for i in 0..MAX_RESULTS {
            std::fs::write(base.join(format!("hit_{i}.txt")), b"").unwrap();
        }
        assert_eq!(run_walk(&base, "hit_"), (MAX_RESULTS, false));
        std::fs::write(base.join("hit_extra.txt"), b"needle").unwrap();
        assert_eq!(run_walk(&base, "hit_"), (MAX_RESULTS, true));
        assert_eq!(run_walk(&base, "content:needle"), (1, false));
        std::fs::remove_dir_all(&base).unwrap();
    }
}
