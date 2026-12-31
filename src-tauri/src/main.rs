#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use std::ffi::c_void;
use std::fs;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const OFN_OVERWRITEPROMPT: u32 = 0x0000_0002;
const OFN_NOCHANGEDIR: u32 = 0x0000_0008;
const OFN_PATHMUSTEXIST: u32 = 0x0000_0800;
const OFN_EXPLORER: u32 = 0x0008_0000;
const BIF_RETURNONLYFSDIRS: u32 = 0x0000_0001;
const BIF_NEWDIALOGSTYLE: u32 = 0x0000_0040;
const COINIT_APARTMENTTHREADED: u32 = 0x0000_0002;

#[repr(C)]
struct OpenFileNameW {
  l_struct_size: u32,
  hwnd_owner: isize,
  h_instance: isize,
  lpstr_filter: *const u16,
  lpstr_custom_filter: *mut u16,
  n_max_cust_filter: u32,
  n_filter_index: u32,
  lpstr_file: *mut u16,
  n_max_file: u32,
  lpstr_file_title: *mut u16,
  n_max_file_title: u32,
  lpstr_initial_dir: *const u16,
  lpstr_title: *const u16,
  flags: u32,
  n_file_offset: u16,
  n_file_extension: u16,
  lpstr_def_ext: *const u16,
  l_cust_data: isize,
  lpfn_hook: isize,
  lp_template_name: *const u16,
  pv_reserved: *mut c_void,
  dw_reserved: u32,
  flags_ex: u32,
}

#[repr(C)]
struct BrowseInfoW {
  hwnd_owner: isize,
  pidl_root: *const c_void,
  psz_display_name: *mut u16,
  lpsz_title: *const u16,
  ul_flags: u32,
  lpfn: isize,
  l_param: isize,
  i_image: i32,
}

#[link(name = "comdlg32")]
extern "system" {
  fn GetSaveFileNameW(lpofn: *mut OpenFileNameW) -> i32;
}

#[link(name = "shell32")]
extern "system" {
  fn SHBrowseForFolderW(lpbi: *mut BrowseInfoW) -> *mut c_void;
  fn SHGetPathFromIDListW(pidl: *const c_void, psz_path: *mut u16) -> i32;
}

#[link(name = "ole32")]
extern "system" {
  fn CoInitializeEx(pv_reserved: *mut c_void, dw_coinit: u32) -> i32;
  fn CoUninitialize();
  fn CoTaskMemFree(pv: *mut c_void);
}

fn to_wide_null(s: &str) -> Vec<u16> {
  std::ffi::OsStr::new(s)
    .encode_wide()
    .chain(std::iter::once(0))
    .collect()
}

fn wide_buf_to_string(buf: &[u16]) -> String {
  let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
  std::ffi::OsString::from_wide(&buf[..end])
    .to_string_lossy()
    .into_owned()
}

fn url_decode(input: &str) -> String {
  let bytes = input.as_bytes();
  let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
  let mut i = 0;
  while i < bytes.len() {
    if bytes[i] == b'+' {
      out.push(b' ');
      i += 1;
    } else if bytes[i] == b'%' && i + 2 < bytes.len() {
      let hi = (bytes[i + 1] as char).to_digit(16);
      let lo = (bytes[i + 2] as char).to_digit(16);
      if let (Some(h), Some(l)) = (hi, lo) {
        out.push(((h * 16 + l) & 0xFF) as u8);
        i += 3;
        continue;
      }
      out.push(bytes[i]);
      i += 1;
    } else {
      out.push(bytes[i]);
      i += 1;
    }
  }
  String::from_utf8_lossy(&out).into_owned()
}

// FIX #4: Extract both `state` nonce and `gtoken` from loopback OAuth callback
fn extract_state_and_gtoken(req_text: &str) -> Option<(String, String)> {
  let first_line = req_text.lines().next()?;
  let mut parts = first_line.split_whitespace();
  let _method = parts.next()?;
  let path_and_query = parts.next()?;
  if !path_and_query.starts_with("/callback") {
    return None;
  }
  let q_idx = path_and_query.find('?')?;
  let query = &path_and_query[q_idx + 1..];
  let mut state_val = String::new();
  let mut token_val = String::new();

  for pair in query.split('&') {
    if let Some(val) = pair.strip_prefix("state=") {
      state_val = url_decode(val).trim().to_string();
    } else if let Some(val) = pair.strip_prefix("gtoken=") {
      token_val = url_decode(val).trim().to_string();
    }
  }

  if !token_val.is_empty() {
    Some((state_val, token_val))
  } else {
    None
  }
}

#[tauri::command]
async fn pv_google_oauth_start(
  relay_base: String,
  expected_state: String,
) -> Result<String, String> {
  let clean_state = expected_state.trim().to_string();
  if clean_state.len() < 16
    || !clean_state
      .chars()
      .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
  {
    return Err("Invalid OAuth state nonce.".into());
  }

  tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
      .map_err(|e| format!("Could not bind local loopback port: {}", e))?;
    let port = listener
      .local_addr()
      .map_err(|e| format!("Could not read local port: {}", e))?
      .port();
    listener
      .set_nonblocking(true)
      .map_err(|e| format!("Nonblocking socket setup failed: {}", e))?;

    let base = relay_base.trim();
    let sep = if base.contains('?') { "&" } else { "?" };
    let auth_url = format!(
      "{}{}relay=desktop&port={}&state={}",
      base, sep, port, clean_state
    );

    Command::new("C:\\Windows\\System32\\rundll32.exe")
      .args(["url.dll,FileProtocolHandler", &auth_url])
      .creation_flags(CREATE_NO_WINDOW)
      .spawn()
      .map_err(|e| format!("Could not launch system browser: {}", e))?;

    let deadline = Instant::now() + Duration::from_secs(180);
    while Instant::now() < deadline {
      match listener.accept() {
        Ok((mut stream, _addr)) => {
          let _ = stream.set_nonblocking(false);
          let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));

          let mut raw_buf: Vec<u8> = Vec::with_capacity(8192);
          let mut chunk = [0u8; 4096];
          let read_deadline = Instant::now() + Duration::from_secs(3);

          while Instant::now() < read_deadline && raw_buf.len() < 32768 {
            match stream.read(&mut chunk) {
              Ok(0) => break,
              Ok(n) => {
                raw_buf.extend_from_slice(&chunk[..n]);
                if raw_buf.windows(4).any(|w| w == b"\r\n\r\n") {
                  break;
                }
              }
              Err(_) => break,
            }
          }

          let req_str = String::from_utf8_lossy(&raw_buf);
          if let Some((got_state, token)) = extract_state_and_gtoken(&req_str) {
            if got_state != clean_state {
              let deny = "<!DOCTYPE html><html><head><meta charset='utf-8'><title>Blocked</title></head><body style='background:#0a0a0b;color:#fca5a5;font-family:Segoe UI,sans-serif;padding:32px;text-align:center;'><h3>Blocked Mismatched Login Link</h3><p>Start Sign in with Google from inside ProjectVault first.</p></body></html>";
              let resp = format!(
                "HTTP/1.1 403 Forbidden\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                deny.len(),
                deny
              );
              let _ = stream.write_all(resp.as_bytes());
              let _ = stream.flush();
              continue;
            }

            let body = "<!DOCTYPE html><html><head><meta charset='utf-8'><title>ProjectVault Linked</title></head><body style='background:#0a0a0b;color:#f4f4f6;font-family:Segoe UI,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;'><div style='background:#121316;border:1px solid #23262d;border-radius:10px;padding:24px 28px;text-align:center;'><h2 style='margin:0 0 8px;color:#22c55e;'>Google Account Verified</h2><p style='margin:0;color:#a1a6b3;font-size:14px;'>Return to ProjectVault to confirm account sync. You can close this tab.</p></div></body></html>";
            let resp = format!(
              "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
              body.len(),
              body
            );
            let _ = stream.write_all(resp.as_bytes());
            let _ = stream.flush();
            return Ok(format!("{}|{}", clean_state, token));
          } else {
            let _ = stream.write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n");
            let _ = stream.flush();
          }
        }
        Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
          thread::sleep(Duration::from_millis(80));
        }
        Err(e) => return Err(format!("Loopback listener error: {}", e)),
      }
    }

    Err("Timed out waiting for browser Google login (3 min).".into())
  })
  .await
  .map_err(|e| e.to_string())?
}

// FIX #39: Single-dialog atomic guard + main window HWND owner so Win32 dialogs stay modal on top
static DIALOG_OPEN: AtomicBool = AtomicBool::new(false);

struct DialogGuard;

impl DialogGuard {
  fn try_acquire() -> Option<Self> {
    if DIALOG_OPEN
      .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
      .is_ok()
    {
      Some(DialogGuard)
    } else {
      None
    }
  }
}

impl Drop for DialogGuard {
  fn drop(&mut self) {
    DIALOG_OPEN.store(false, Ordering::SeqCst);
  }
}

fn get_owner_hwnd(window: &tauri::WebviewWindow) -> isize {
  window.hwnd().map(|h| h.0 as isize).unwrap_or(0)
}

// FIX #22, #24 & #39: Owned Win32 Save-As dialog supporting full Unicode/Arabic filenames
#[tauri::command]
async fn pv_save_export_file(
  window: tauri::WebviewWindow,
  default_name: String,
  content: String,
) -> Result<String, String> {
  let Some(dialog_guard) = DialogGuard::try_acquire() else {
    return Err("A file or folder dialog is already open.".into());
  };
  let owner_hwnd = get_owner_hwnd(&window);

  tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
    let _keep_guard = dialog_guard;
    unsafe {
      let hr = CoInitializeEx(null_mut(), COINIT_APARTMENTTHREADED);
      let should_uninit = hr >= 0;

      let is_md = default_name.to_ascii_lowercase().ends_with(".md");
      let filter_raw = if is_md {
        "Markdown Files (*.md)\0*.md\0All Files (*.*)\0*.*\0\0"
      } else {
        "JSON Files (*.json)\0*.json\0All Files (*.*)\0*.*\0\0"
      };
      let filter_wide: Vec<u16> = filter_raw.encode_utf16().collect();
      let def_ext = to_wide_null(if is_md { "md" } else { "json" });
      let title = to_wide_null("Export From ProjectVault");

      let mut file_buf = vec![0u16; 1024];
      let clean_default: String = default_name
        .chars()
        .filter(|&c| !matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*'))
        .collect();
      let init_wide: Vec<u16> = std::ffi::OsStr::new(&clean_default).encode_wide().collect();
      let copy_len = init_wide.len().min(file_buf.len() - 1);
      file_buf[..copy_len].copy_from_slice(&init_wide[..copy_len]);

      let mut ofn = OpenFileNameW {
        l_struct_size: std::mem::size_of::<OpenFileNameW>() as u32,
        hwnd_owner: owner_hwnd,
        h_instance: 0,
        lpstr_filter: filter_wide.as_ptr(),
        lpstr_custom_filter: null_mut(),
        n_max_cust_filter: 0,
        n_filter_index: 1,
        lpstr_file: file_buf.as_mut_ptr(),
        n_max_file: file_buf.len() as u32,
        lpstr_file_title: null_mut(),
        n_max_file_title: 0,
        lpstr_initial_dir: null(),
        lpstr_title: title.as_ptr(),
        flags: OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR | OFN_EXPLORER,
        n_file_offset: 0,
        n_file_extension: 0,
        lpstr_def_ext: def_ext.as_ptr(),
        l_cust_data: 0,
        lpfn_hook: 0,
        lp_template_name: null(),
        pv_reserved: null_mut(),
        dw_reserved: 0,
        flags_ex: 0,
      };

      let ok = GetSaveFileNameW(&mut ofn);
      if should_uninit {
        CoUninitialize();
      }
      if ok == 0 {
        return Ok(String::new());
      }

      let chosen_path = wide_buf_to_string(&file_buf);
      if chosen_path.trim().is_empty() {
        return Ok(String::new());
      }

      fs::write(&chosen_path, content.as_bytes())
        .map_err(|e| format!("Failed to save file: {}", e))?;
      Ok(chosen_path)
    }
  })
  .await
  .map_err(|e| e.to_string())?
}

// Idea r4 & FIX #39: Owned native folder picker for Watch Folder
#[tauri::command]
async fn pv_pick_folder(window: tauri::WebviewWindow) -> Result<String, String> {
  let Some(dialog_guard) = DialogGuard::try_acquire() else {
    return Err("A file or folder dialog is already open.".into());
  };
  let owner_hwnd = get_owner_hwnd(&window);

  tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
    let _keep_guard = dialog_guard;
    unsafe {
      let hr = CoInitializeEx(null_mut(), COINIT_APARTMENTTHREADED);
      let should_uninit = hr >= 0;

      let mut display_buf = vec![0u16; 260];
      let title = to_wide_null("Select Folder to Watch for ProjectVault JSON Updates");
      let mut bi = BrowseInfoW {
        hwnd_owner: owner_hwnd,
        pidl_root: null(),
        psz_display_name: display_buf.as_mut_ptr(),
        lpsz_title: title.as_ptr(),
        ul_flags: BIF_RETURNONLYFSDIRS | BIF_NEWDIALOGSTYLE,
        lpfn: 0,
        l_param: 0,
        i_image: 0,
      };

      let pidl = SHBrowseForFolderW(&mut bi);
      let mut result_path = String::new();
      if !pidl.is_null() {
        let mut path_buf = vec![0u16; 520];
        if SHGetPathFromIDListW(pidl, path_buf.as_mut_ptr()) != 0 {
          result_path = wide_buf_to_string(&path_buf);
        }
        CoTaskMemFree(pidl);
      }

      if should_uninit {
        CoUninitialize();
      }
      Ok(result_path)
    }
  })
  .await
  .map_err(|e| e.to_string())?
}

// Idea r4 & FIX #45: Metadata-only Watch Folder scan (zero multi-MB file reads during 45s polling)
const WATCH_SKIP_NAMES: [&str; 6] = [
  "package.json",
  "package-lock.json",
  "capacitor.config.json",
  "tauri.conf.json",
  "manifest.json",
  "tsconfig.json",
];
const MAX_WATCH_JSON_BYTES: u64 = 15 * 1024 * 1024;

#[derive(Serialize)]
struct WatchedJsonMeta {
  name: String,
  path: String,
  #[serde(rename = "modifiedMs")]
  modified_ms: u64,
  #[serde(rename = "sizeBytes")]
  size_bytes: u64,
}

#[tauri::command]
async fn pv_scan_watch_folder(folder: String) -> Result<Vec<WatchedJsonMeta>, String> {
  tauri::async_runtime::spawn_blocking(move || -> Result<Vec<WatchedJsonMeta>, String> {
    let dir = Path::new(folder.trim());
    if !dir.is_dir() {
      return Err("Watched folder does not exist.".into());
    }

    let mut out: Vec<WatchedJsonMeta> = Vec::new();
    let entries = fs::read_dir(dir).map_err(|e| format!("Cannot read folder: {}", e))?;

    for entry_res in entries {
      let Ok(entry) = entry_res else { continue };
      let path = entry.path();
      if !path.is_file() {
        continue;
      }
      let Some(fname) = path.file_name().and_then(|n| n.to_str()) else {
        continue;
      };
      let lower = fname.to_ascii_lowercase();
      if !lower.ends_with(".json") || WATCH_SKIP_NAMES.contains(&lower.as_str()) {
        continue;
      }
      let Ok(meta) = entry.metadata() else { continue };
      let len = meta.len();
      if len == 0 || len > MAX_WATCH_JSON_BYTES {
        continue;
      }
      let mod_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

      out.push(WatchedJsonMeta {
        name: fname.to_string(),
        path: path.to_string_lossy().into_owned(),
        modified_ms: mod_ms,
        size_bytes: len,
      });
    }

    out.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms));
    out.truncate(50);
    Ok(out)
  })
  .await
  .map_err(|e| e.to_string())?
}

// FIX #45: Path-confined on-demand JSON reader called ONLY for unseen file signatures
#[tauri::command]
async fn pv_read_watched_file(folder: String, file_path: String) -> Result<String, String> {
  tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
    let canon_dir = fs::canonicalize(folder.trim())
      .map_err(|e| format!("Watched folder inaccessible: {}", e))?;
    if !canon_dir.is_dir() {
      return Err("Watched folder is not a directory.".into());
    }
    let canon_file = fs::canonicalize(file_path.trim())
      .map_err(|e| format!("Watched file inaccessible: {}", e))?;
    if !canon_file.is_file() || canon_file.parent() != Some(canon_dir.as_path()) {
      return Err("Blocked file read outside watched folder.".into());
    }
    let Some(fname) = canon_file.file_name().and_then(|n| n.to_str()) else {
      return Err("Invalid watched filename.".into());
    };
    let lower = fname.to_ascii_lowercase();
    if !lower.ends_with(".json") || WATCH_SKIP_NAMES.contains(&lower.as_str()) {
      return Err("Unsupported watched file type.".into());
    }
    let meta = fs::metadata(&canon_file)
      .map_err(|e| format!("Cannot inspect watched file: {}", e))?;
    if meta.len() == 0 || meta.len() > MAX_WATCH_JSON_BYTES {
      return Err("Watched file is empty or exceeds 15 MB limit.".into());
    }
    fs::read_to_string(&canon_file)
      .map_err(|e| format!("Failed reading watched JSON: {}", e))
  })
  .await
  .map_err(|e| e.to_string())?
}

// Idea r9: Save private vault snapshot in %LOCALAPPDATA%\ProjectVault\Backups and keep newest 8 copies
#[tauri::command]
async fn pv_write_weekly_backup(vault_json: String, max_copies: usize) -> Result<String, String> {
  tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
    let base_local = std::env::var("LOCALAPPDATA")
      .or_else(|_| std::env::var("APPDATA"))
      .map_err(|_| "Could not locate LOCALAPPDATA directory.".to_string())?;

    let backup_dir = PathBuf::from(base_local).join("ProjectVault").join("Backups");
    fs::create_dir_all(&backup_dir)
      .map_err(|e| format!("Could not create private backup folder: {}", e))?;

    let now_sec = SystemTime::now()
      .duration_since(UNIX_EPOCH)
      .map(|d| d.as_secs())
      .unwrap_or(0);

    let file_name = format!("projectvault_auto_{}.json", now_sec);
    let final_path = backup_dir.join(&file_name);
    let tmp_path = backup_dir.join(format!("{}.tmp", file_name));

    fs::write(&tmp_path, vault_json.as_bytes())
      .map_err(|e| format!("Failed writing temp backup: {}", e))?;
    fs::rename(&tmp_path, &final_path)
      .map_err(|e| format!("Failed finalizing backup: {}", e))?;

    let keep = max_copies.clamp(1, 30);
    if let Ok(rd) = fs::read_dir(&backup_dir) {
      let mut backups: Vec<PathBuf> = rd
        .filter_map(|e| e.ok().map(|x| x.path()))
        .filter(|p| {
          p.is_file()
            && p
              .file_name()
              .and_then(|n| n.to_str())
              .map(|s| s.starts_with("projectvault_auto_") && s.ends_with(".json"))
              .unwrap_or(false)
        })
        .collect();

      backups.sort();
      if backups.len() > keep {
        let remove_count = backups.len() - keep;
        for old_p in backups.into_iter().take(remove_count) {
          let _ = fs::remove_file(old_p);
        }
      }
    }

    Ok(final_path.to_string_lossy().into_owned())
  })
  .await
  .map_err(|e| e.to_string())?
}

fn main() {
  tauri::Builder::default()
    .invoke_handler(tauri::generate_handler![
      pv_google_oauth_start,
      pv_save_export_file,
      pv_pick_folder,
      pv_scan_watch_folder,
      pv_read_watched_file,
      pv_write_weekly_backup
    ])
    .run(tauri::generate_context!())
    .expect("error while running ProjectVault");
}