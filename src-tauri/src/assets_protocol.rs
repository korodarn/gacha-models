use std::fs;
use std::path::{Path, PathBuf};

use tauri::http::{header, Request, Response, StatusCode};

pub fn resolve_assets_root() -> PathBuf {
    if let Ok(env_root) = std::env::var("GACHA_ASSETS_ROOT") {
        let trimmed = env_root.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.exists() {
                return p.canonicalize().unwrap_or(p);
            }
        }
    }

    let cwd_assets = PathBuf::from("assets");
    if cwd_assets.exists() {
        return cwd_assets.canonicalize().unwrap_or(cwd_assets);
    }

    let parent_assets = PathBuf::from("../assets");
    if parent_assets.exists() {
        return parent_assets.canonicalize().unwrap_or(parent_assets);
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let exe_assets = dir.join("assets");
            if exe_assets.exists() {
                return exe_assets.canonicalize().unwrap_or(exe_assets);
            }
        }
    }

    cwd_assets
}

fn percent_decode(input: &str) -> Result<String, ()> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err(());
            }
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).map_err(|_| ())?;
            let val = u8::from_str_radix(hex, 16).map_err(|_| ())?;
            out.push(val);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| ())
}

fn resolve_case_insensitive(root: &Path, parts: &[&str]) -> Option<PathBuf> {
    let mut current = root.to_path_buf();
    for part in parts {
        if part.is_empty() || *part == "." {
            continue;
        }
        if *part == ".." {
            return None;
        }

        let direct = current.join(part);
        if direct.exists() {
            current = direct;
            continue;
        }

        let target_lower = part.to_lowercase();
        let entries = fs::read_dir(&current).ok()?;
        let mut matched: Option<PathBuf> = None;
        for entry in entries.flatten() {
            if let Some(name) = entry.file_name().to_str() {
                if name.to_lowercase() == target_lower {
                    matched = Some(entry.path());
                    break;
                }
            }
        }
        current = matched?;
    }
    Some(current)
}

fn mime_for_ext(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_lowercase())
        .as_deref()
    {
        Some("json") => "application/json; charset=utf-8",
        Some("png") | Some("spa") | Some("sph") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("bmp") => "image/bmp",
        Some("tga") => "image/x-tga",
        Some("webp") => "image/webp",
        Some("svg") => "image/svg+xml",
        Some("txt") => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn error_response(status: StatusCode, msg: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(msg.as_bytes().to_vec())
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

pub fn handle_assets_request(assets_root: &Path, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let raw_path = request.uri().path();
    let trimmed = raw_path.trim_start_matches('/');

    let Ok(decoded) = percent_decode(trimmed) else {
        return error_response(StatusCode::BAD_REQUEST, "Malformed URI");
    };

    let normalized = decoded.replace('\\', "/");
    let parts: Vec<&str> = normalized.split('/').filter(|s| !s.is_empty()).collect();

    if parts.contains(&"..") {
        return error_response(StatusCode::FORBIDDEN, "Forbidden");
    }

    let candidate = parts.iter().fold(assets_root.to_path_buf(), |acc, p| acc.join(p));
    let resolved = if candidate.is_file() {
        Some(candidate)
    } else {
        resolve_case_insensitive(assets_root, &parts).filter(|p| p.is_file())
    };

    let Some(file_path) = resolved else {
        return error_response(StatusCode::NOT_FOUND, "Not Found");
    };

    match fs::read(&file_path) {
        Ok(bytes) => Response::builder()
            .status(StatusCode::OK)
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(header::CONTENT_TYPE, mime_for_ext(&file_path))
            .header(header::CONTENT_LENGTH, bytes.len().to_string())
            .body(bytes)
            .unwrap_or_else(|_| error_response(StatusCode::INTERNAL_SERVER_ERROR, "Build error")),
        Err(_) => error_response(StatusCode::INTERNAL_SERVER_ERROR, "Read error"),
    }
}
