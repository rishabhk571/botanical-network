//! Native side of Botanical Network.
//!
//! Deliberately tiny: the whole app lives in the webview. Rust only does the
//! things a webview cannot - read/write files the user picks, persist the
//! app state in the per-user app-data folder, and list / file away the
//! Instagram inbox files the webview imports.

use std::fs;
use std::path::{Path, PathBuf};
use tauri::Manager;

#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command]
fn write_text_file(path: String, contents: String) -> Result<(), String> {
    if let Some(parent) = Path::new(&path).parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(&path, contents).map_err(|e| format!("{path}: {e}"))
}

fn state_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("state.json"))
}

#[tauri::command]
fn state_file_path(app: tauri::AppHandle) -> Result<String, String> {
    Ok(state_path(&app)?.to_string_lossy().into_owned())
}

#[tauri::command]
fn load_state(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let p = state_path(&app)?;
    if !p.exists() {
        return Ok(None);
    }
    fs::read_to_string(&p).map(Some).map_err(|e| e.to_string())
}

/// Atomic-ish save: write to a temp file first so a crash mid-write never
/// leaves a truncated state file behind.
#[tauri::command]
fn save_state(app: tauri::AppHandle, contents: String) -> Result<(), String> {
    let p = state_path(&app)?;
    let tmp = p.with_extension("json.tmp");
    fs::write(&tmp, contents).map_err(|e| e.to_string())?;
    if p.exists() {
        fs::remove_file(&p).map_err(|e| e.to_string())?;
    }
    fs::rename(&tmp, &p).map_err(|e| e.to_string())
}

#[derive(serde::Serialize)]
struct InboxFile {
    name: String,
    path: String,
    done: bool,
}

#[derive(serde::Serialize)]
struct Inbox {
    dir: String,
    files: Vec<InboxFile>,
}

/// The Instagram inbox: `inbox/` next to state.json, or a folder the user picked (e.g. a
/// synced one shared by the Windows and Mac apps). Lists the `.json` files waiting in it and
/// those already in `done/`; the webview decides which ones this device has not imported yet.
/// Never touches state.json.
#[tauri::command]
fn inbox_list(app: tauri::AppHandle, dir: Option<String>) -> Result<Inbox, String> {
    let root = match dir.filter(|d| !d.trim().is_empty()) {
        Some(d) => PathBuf::from(d),
        None => state_path(&app)?.with_file_name("inbox"),
    };
    fs::create_dir_all(root.join("done")).map_err(|e| format!("{}: {e}", root.display()))?;
    let mut files = Vec::new();
    for (sub, done) in [(root.clone(), false), (root.join("done"), true)] {
        for entry in fs::read_dir(&sub).map_err(|e| e.to_string())?.flatten() {
            let path = entry.path();
            let is_json = path.extension().map_or(false, |x| x.eq_ignore_ascii_case("json"));
            if is_json && path.is_file() {
                files.push(InboxFile {
                    name: entry.file_name().to_string_lossy().into_owned(),
                    path: path.to_string_lossy().into_owned(),
                    done,
                });
            }
        }
    }
    files.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(Inbox { dir: root.to_string_lossy().into_owned(), files })
}

/// Move an imported inbox file into `done/` (or an unreadable one into `failed/`) beside it.
#[tauri::command]
fn inbox_move(path: String, to: String) -> Result<String, String> {
    if to != "done" && to != "failed" {
        return Err(format!("unknown inbox folder {to}"));
    }
    let src = PathBuf::from(&path);
    let (Some(parent), Some(name)) = (src.parent(), src.file_name()) else {
        return Err(format!("{path}: not a file path"));
    };
    let dest_dir = parent.join(&to);
    fs::create_dir_all(&dest_dir).map_err(|e| e.to_string())?;
    let dest = dest_dir.join(name);
    if dest.exists() {
        fs::remove_file(&dest).map_err(|e| e.to_string())?;
    }
    fs::rename(&src, &dest).map_err(|e| format!("{path}: {e}"))?;
    Ok(dest.to_string_lossy().into_owned())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            read_text_file,
            write_text_file,
            state_file_path,
            load_state,
            save_state,
            inbox_list,
            inbox_move
        ])
        .run(tauri::generate_context!())
        .expect("error while running Botanical Network");
}
