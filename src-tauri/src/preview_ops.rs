use std::fs::{self, File};
use std::io::Read;
use std::path::Path;

use crate::models::{FilePreviewResult, ImageMetadataResult};
use crate::win32_util::{decode_cp932, to_win32_extended_path_buf};

fn decode_utf16(bytes: &[u8], little_endian: bool) -> Option<String> {
    if bytes.len() < 2 {
        return Some(String::new());
    }
    let pairs = bytes.len() / 2;
    let mut u16s = Vec::with_capacity(pairs);
    for i in 0..pairs {
        let b0 = bytes[i * 2];
        let b1 = bytes[i * 2 + 1];
        let unit = if little_endian {
            u16::from_le_bytes([b0, b1])
        } else {
            u16::from_be_bytes([b0, b1])
        };
        u16s.push(unit);
    }
    Some(String::from_utf16_lossy(&u16s))
}

fn looks_like_utf16_without_bom(sample: &[u8]) -> Option<bool> {
    if sample.len() < 8 {
        return None;
    }
    let pairs = (sample.len() / 2).min(512);
    let mut even_nul = 0usize;
    let mut odd_nul = 0usize;
    let mut printable_le = 0usize;
    let mut printable_be = 0usize;
    for i in 0..pairs {
        let b0 = sample[i * 2];
        let b1 = sample[i * 2 + 1];
        if b0 == 0 {
            even_nul += 1;
        }
        if b1 == 0 {
            odd_nul += 1;
        }
        if b1 == 0 && (b0 >= 0x20 || matches!(b0, 0x09 | 0x0A | 0x0D)) {
            printable_le += 1;
        }
        if b0 == 0 && (b1 >= 0x20 || matches!(b1, 0x09 | 0x0A | 0x0D)) {
            printable_be += 1;
        }
    }
    if odd_nul * 10 >= pairs * 4 && even_nul * 20 < pairs && printable_le * 10 >= pairs * 4 {
        return Some(true);
    }
    if even_nul * 10 >= pairs * 4 && odd_nul * 20 < pairs && printable_be * 10 >= pairs * 4 {
        return Some(false);
    }
    None
}

/// Reads the first `limit` bytes. A single `read` may legally return less (typical on SMB shares).
fn read_prefix(path: &Path, limit: usize) -> std::io::Result<Vec<u8>> {
    let mut buf = Vec::new();
    File::open(path)?.take(limit as u64).read_to_end(&mut buf)?;
    Ok(buf)
}

/// Reads up to `max_bytes` from a file to render a fast text/code preview in DetailsPanel / QuickPreview.
/// Supports UTF-8 (with/without BOM), UTF-16 LE/BE, and Windows CP932 (Shift_JIS).
pub fn read_file_preview(path: &str, max_bytes: usize) -> Result<FilePreviewResult, String> {
    let limit = max_bytes.clamp(1024, 512 * 1024);
    let ext_path = to_win32_extended_path_buf(Path::new(path));
    let meta = fs::metadata(&ext_path).map_err(|e| format!("ファイル情報取得エラー: {}", e))?;
    if !meta.is_file() {
        return Err("ファイルではありません".to_string());
    }
    let total_bytes = meta.len();

    let buf = read_prefix(&ext_path, limit).map_err(|e| format!("読み込みエラー: {}", e))?;
    let truncated = total_bytes > buf.len() as u64;

    // 1. Check UTF-16 BOM or BOM-less UTF-16 heuristic BEFORE binary NUL check
    if buf.starts_with(&[0xFF, 0xFE]) {
        if let Some(text) = decode_utf16(&buf[2..], true) {
            let line_count = text.lines().count();
            return Ok(FilePreviewResult {
                kind: "text".to_string(),
                text: Some(text),
                total_bytes,
                truncated,
                line_count,
            });
        }
    } else if buf.starts_with(&[0xFE, 0xFF]) {
        if let Some(text) = decode_utf16(&buf[2..], false) {
            let line_count = text.lines().count();
            return Ok(FilePreviewResult {
                kind: "text".to_string(),
                text: Some(text),
                total_bytes,
                truncated,
                line_count,
            });
        }
    } else if let Some(is_le) = looks_like_utf16_without_bom(&buf[..buf.len().min(4096)]) {
        if let Some(text) = decode_utf16(&buf, is_le) {
            let line_count = text.lines().count();
            return Ok(FilePreviewResult {
                kind: "text".to_string(),
                text: Some(text),
                total_bytes,
                truncated,
                line_count,
            });
        }
    }

    // 2. Quick binary detection: NUL byte or high ratio of non-text control bytes
    let sample = &buf[..buf.len().min(4096)];
    let has_nul = sample.contains(&0);
    let ctrl_count = sample
        .iter()
        .filter(|&&b| b < 0x09 || (b > 0x0D && b < 0x20))
        .count();
    let is_binary = has_nul || (!sample.is_empty() && ctrl_count * 10 > sample.len());

    if is_binary {
        return Ok(FilePreviewResult {
            kind: "binary".to_string(),
            text: None,
            total_bytes,
            truncated,
            line_count: 0,
        });
    }

    // 3. Strip UTF-8 BOM if present; prefer strict UTF-8, then CP932 (Shift_JIS), then lossy UTF-8
    let slice = if buf.starts_with(&[0xEF, 0xBB, 0xBF]) {
        &buf[3..]
    } else {
        &buf[..]
    };

    // When truncated mid-character, trim up to 3 trailing bytes for strict UTF-8 / CP932 validation
    let text = if let Ok(s) = std::str::from_utf8(slice) {
        s.to_string()
    } else if truncated && slice.len() > 4 {
        let mut decoded = None;
        for trim in 1..=3 {
            if let Ok(s) = std::str::from_utf8(&slice[..slice.len() - trim]) {
                decoded = Some(s.to_string());
                break;
            }
        }
        decoded
            .or_else(|| decode_cp932(slice))
            .or_else(|| decode_cp932(&slice[..slice.len().saturating_sub(1)]))
            .unwrap_or_else(|| String::from_utf8_lossy(slice).into_owned())
    } else {
        decode_cp932(slice).unwrap_or_else(|| String::from_utf8_lossy(slice).into_owned())
    };

    let line_count = text.lines().count();

    Ok(FilePreviewResult {
        kind: "text".to_string(),
        text: Some(text),
        total_bytes,
        truncated,
        line_count,
    })
}

fn read_u16(buf: &[u8], off: usize, le: bool) -> Option<u16> {
    let b = buf.get(off..off + 2)?;
    Some(if le {
        u16::from_le_bytes([b[0], b[1]])
    } else {
        u16::from_be_bytes([b[0], b[1]])
    })
}

fn read_u32(buf: &[u8], off: usize, le: bool) -> Option<u32> {
    let b = buf.get(off..off + 4)?;
    Some(if le {
        u32::from_le_bytes([b[0], b[1], b[2], b[3]])
    } else {
        u32::from_be_bytes([b[0], b[1], b[2], b[3]])
    })
}

fn read_exif_ascii(tiff: &[u8], val_off: usize, count: usize) -> Option<String> {
    let slice = tiff.get(val_off..val_off.saturating_add(count))?;
    let end = slice.iter().position(|&b| b == 0).unwrap_or(slice.len());
    let s = String::from_utf8_lossy(&slice[..end]).trim().to_string();
    if s.is_empty() { None } else { Some(s) }
}

fn read_exif_rational(tiff: &[u8], off: usize, le: bool) -> Option<(u32, u32)> {
    let num = read_u32(tiff, off, le)?;
    let den = read_u32(tiff, off + 4, le)?;
    if den == 0 {
        None
    } else {
        Some((num, den))
    }
}

fn parse_exif_block(tiff: &[u8], out: &mut ImageMetadataResult) {
    let Some(order) = tiff.get(0..2) else { return };
    let le = match order {
        b"II" => true,
        b"MM" => false,
        _ => return,
    };
    let Some(ifd0_off) = read_u32(tiff, 4, le).map(|v| v as usize) else { return };
    let Some(count) = read_u16(tiff, ifd0_off, le).map(|v| v as usize) else { return };

    let mut exif_ifd_off: Option<usize> = None;
    for i in 0..count.min(128) {
        let entry_off = ifd0_off + 2 + i * 12;
        let Some(tag) = read_u16(tiff, entry_off, le) else { break };
        let Some(typ) = read_u16(tiff, entry_off + 2, le) else { break };
        let Some(cnt) = read_u32(tiff, entry_off + 4, le).map(|v| v as usize) else { break };
        let val_field = entry_off + 8;
        match tag {
            0x010F if typ == 2 => {
                let off = if cnt <= 4 { val_field } else { read_u32(tiff, val_field, le).unwrap_or(0) as usize };
                out.camera_make = read_exif_ascii(tiff, off, cnt);
            }
            0x0110 if typ == 2 => {
                let off = if cnt <= 4 { val_field } else { read_u32(tiff, val_field, le).unwrap_or(0) as usize };
                out.camera_model = read_exif_ascii(tiff, off, cnt);
            }
            0x0132 if typ == 2 && out.date_taken.is_none() => {
                let off = if cnt <= 4 { val_field } else { read_u32(tiff, val_field, le).unwrap_or(0) as usize };
                out.date_taken = read_exif_ascii(tiff, off, cnt);
            }
            0x8769 => {
                exif_ifd_off = read_u32(tiff, val_field, le).map(|v| v as usize);
            }
            _ => {}
        }
    }

    if let Some(sub_off) = exif_ifd_off {
        let Some(sub_cnt) = read_u16(tiff, sub_off, le).map(|v| v as usize) else { return };
        for i in 0..sub_cnt.min(128) {
            let entry_off = sub_off + 2 + i * 12;
            let Some(tag) = read_u16(tiff, entry_off, le) else { break };
            let Some(typ) = read_u16(tiff, entry_off + 2, le) else { break };
            let Some(cnt) = read_u32(tiff, entry_off + 4, le).map(|v| v as usize) else { break };
            let val_field = entry_off + 8;
            match tag {
                0x9003 if typ == 2 => {
                    let off = if cnt <= 4 { val_field } else { read_u32(tiff, val_field, le).unwrap_or(0) as usize };
                    if let Some(dt) = read_exif_ascii(tiff, off, cnt) {
                        out.date_taken = Some(dt);
                    }
                }
                0x8827 if typ == 3 => {
                    out.iso = read_u16(tiff, val_field, le).map(|v| v as u32);
                }
                0x829D if typ == 5 => {
                    if let Some(off) = read_u32(tiff, val_field, le).map(|v| v as usize) {
                        if let Some((num, den)) = read_exif_rational(tiff, off, le) {
                            let val = num as f64 / den as f64;
                            out.f_number = Some(format!("f/{:.1}", val));
                        }
                    }
                }
                0x829A if typ == 5 => {
                    if let Some(off) = read_u32(tiff, val_field, le).map(|v| v as usize) {
                        if let Some((num, den)) = read_exif_rational(tiff, off, le) {
                            if num > 0 && num < den && den % num == 0 {
                                out.exposure_time = Some(format!("1/{} s", den / num));
                            } else if num > 0 && num < den {
                                out.exposure_time = Some(format!("1/{:.0} s", den as f64 / num as f64));
                            } else {
                                out.exposure_time = Some(format!("{:.2} s", num as f64 / den as f64));
                            }
                        }
                    }
                }
                0x920A if typ == 5 => {
                    if let Some(off) = read_u32(tiff, val_field, le).map(|v| v as usize) {
                        if let Some((num, den)) = read_exif_rational(tiff, off, le) {
                            out.focal_length = Some(format!("{:.0} mm", num as f64 / den as f64));
                        }
                    }
                }
                _ => {}
            }
        }
    }
}

/// Reads lightweight image dimensions (PNG/JPEG/GIF/WebP/BMP) and JPEG EXIF metadata without extra crates.
pub fn read_image_metadata(path: &str) -> Result<Option<ImageMetadataResult>, String> {
    let ext_path = to_win32_extended_path_buf(Path::new(path));
    let buf = read_prefix(&ext_path, 128 * 1024).map_err(|e| format!("画像読込エラー: {}", e))?;
    Ok(parse_image_metadata(&buf))
}

fn parse_image_metadata(buf: &[u8]) -> Option<ImageMetadataResult> {

    // PNG
    if buf.len() >= 24 && buf.starts_with(b"\x89PNG\r\n\x1a\n") {
        let w = read_u32(buf, 16, false).unwrap_or(0);
        let h = read_u32(buf, 20, false).unwrap_or(0);
        return Some(ImageMetadataResult {
            width: w,
            height: h,
            format: "PNG".to_string(),
            camera_make: None,
            camera_model: None,
            date_taken: None,
            iso: None,
            f_number: None,
            exposure_time: None,
            focal_length: None,
        });
    }

    // GIF
    if buf.len() >= 10 && (buf.starts_with(b"GIF87a") || buf.starts_with(b"GIF89a")) {
        let w = read_u16(buf, 6, true).unwrap_or(0) as u32;
        let h = read_u16(buf, 8, true).unwrap_or(0) as u32;
        return Some(ImageMetadataResult {
            width: w,
            height: h,
            format: "GIF".to_string(),
            camera_make: None,
            camera_model: None,
            date_taken: None,
            iso: None,
            f_number: None,
            exposure_time: None,
            focal_length: None,
        });
    }

    // BMP
    if buf.len() >= 26 && buf.starts_with(b"BM") {
        let w = read_u32(buf, 18, true).unwrap_or(0);
        let h_raw = read_u32(buf, 22, true).unwrap_or(0) as i32;
        return Some(ImageMetadataResult {
            width: w,
            height: h_raw.unsigned_abs(),
            format: "BMP".to_string(),
            camera_make: None,
            camera_model: None,
            date_taken: None,
            iso: None,
            f_number: None,
            exposure_time: None,
            focal_length: None,
        });
    }

    // WebP
    if buf.len() >= 30 && buf.starts_with(b"RIFF") && &buf[8..12] == b"WEBP" {
        let chunk = &buf[12..16];
        let (w, h) = if chunk == b"VP8X" {
            let w1 = (buf[24] as u32) | ((buf[25] as u32) << 8) | ((buf[26] as u32) << 16);
            let h1 = (buf[27] as u32) | ((buf[28] as u32) << 8) | ((buf[29] as u32) << 16);
            (w1 + 1, h1 + 1)
        } else if chunk == b"VP8L" && buf.len() >= 25 {
            let bits = read_u32(buf, 21, true).unwrap_or(0);
            ((bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1)
        } else if chunk == b"VP8 " && buf.len() >= 30 {
            let w = (read_u16(buf, 26, true).unwrap_or(0) & 0x3FFF) as u32;
            let h = (read_u16(buf, 28, true).unwrap_or(0) & 0x3FFF) as u32;
            (w, h)
        } else {
            (0, 0)
        };
        if w > 0 && h > 0 {
            return Some(ImageMetadataResult {
                width: w,
                height: h,
                format: "WebP".to_string(),
                camera_make: None,
                camera_model: None,
                date_taken: None,
                iso: None,
                f_number: None,
                exposure_time: None,
                focal_length: None,
            });
        }
    }

    // JPEG (SOF0/SOF2 dimensions + APP1 EXIF)
    if buf.len() >= 4 && buf[0] == 0xFF && buf[1] == 0xD8 {
        let mut out = ImageMetadataResult {
            width: 0,
            height: 0,
            format: "JPEG".to_string(),
            camera_make: None,
            camera_model: None,
            date_taken: None,
            iso: None,
            f_number: None,
            exposure_time: None,
            focal_length: None,
        };
        let mut pos = 2usize;
        while pos + 4 <= buf.len() {
            if buf[pos] != 0xFF {
                pos += 1;
                continue;
            }
            while pos < buf.len() && buf[pos] == 0xFF {
                pos += 1;
            }
            if pos >= buf.len() {
                break;
            }
            let marker = buf[pos];
            pos += 1;
            if marker == 0xD9 || marker == 0xDA {
                break;
            }
            // Standalone markers (stuffed zero, TEM, RSTn, SOI) carry no length field
            if matches!(marker, 0x00 | 0x01 | 0xD0..=0xD8) {
                continue;
            }
            let Some(seg_len) = read_u16(buf, pos, false).map(|v| v as usize) else {
                break;
            };
            if seg_len < 2 || pos + seg_len > buf.len() {
                break;
            }
            let seg = &buf[pos + 2..pos + seg_len];
            if marker == 0xE1 && seg.len() > 6 && seg.starts_with(b"Exif\0\0") {
                parse_exif_block(&seg[6..], &mut out);
            } else if matches!(marker, 0xC0..=0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF) && seg.len() >= 5 {
                out.height = read_u16(seg, 1, false).unwrap_or(0) as u32;
                out.width = read_u16(seg, 3, false).unwrap_or(0) as u32;
            }
            pos += seg_len;
        }
        if out.width > 0 && out.height > 0 {
            return Some(out);
        }
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_file_preview_distinguishes_text_utf16_cp932_and_binary() {
        let base = std::env::temp_dir().join(format!(
            "swift_explorer_preview_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();

        let txt = base.join("hello.rs");
        fs::write(&txt, "fn main() {\n    println!(\"hi\");\n}\n").unwrap();
        let res = read_file_preview(&txt.to_string_lossy(), 4096).expect("text preview");
        assert_eq!(res.kind, "text");
        assert_eq!(res.line_count, 3);
        assert!(!res.truncated);

        // UTF-16 LE with BOM
        let utf16 = base.join("wide.txt");
        let mut utf16_bytes = vec![0xFFu8, 0xFEu8];
        for unit in "こんにちは\nUTF16".encode_utf16() {
            utf16_bytes.extend_from_slice(&unit.to_le_bytes());
        }
        fs::write(&utf16, &utf16_bytes).unwrap();
        let ures = read_file_preview(&utf16.to_string_lossy(), 4096).expect("utf16 preview");
        assert_eq!(ures.kind, "text");
        assert_eq!(ures.text.as_deref(), Some("こんにちは\nUTF16"));

        // Shift_JIS (CP932): "日本語\r\n"
        let sjis = base.join("sjis.txt");
        fs::write(&sjis, [0x93u8, 0xFA, 0x96, 0x7B, 0x8C, 0xEA, b'\r', b'\n']).unwrap();
        let sres = read_file_preview(&sjis.to_string_lossy(), 4096).expect("sjis preview");
        assert_eq!(sres.kind, "text");
        assert_eq!(sres.text.as_deref(), Some("日本語\r\n"));

        let bin = base.join("raw.bin");
        fs::write(&bin, [0u8, 1, 2, 0, 255, 128]).unwrap();
        let bres = read_file_preview(&bin.to_string_lossy(), 4096).expect("bin preview");
        assert_eq!(bres.kind, "binary");
        assert!(bres.text.is_none());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn jpeg_dimensions_are_found_after_standalone_markers() {
        let mut jpeg = vec![0xFF, 0xD8, 0xFF, 0x01, 0xFF, 0xD0]; // SOI, TEM, RST0
        jpeg.extend_from_slice(&[0xFF, 0xC0, 0x00, 0x11, 8, 0x01, 0x00, 0x02, 0x00, 3]);
        jpeg.extend_from_slice(&[0; 9]);
        let meta = parse_image_metadata(&jpeg).expect("jpeg metadata");
        assert_eq!((meta.width, meta.height), (512, 256));
    }
}
