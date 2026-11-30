use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::sync::Mutex;
use tauri::Manager;

struct PersistentSecretStore {
    path: PathBuf,
    cache: Mutex<HashMap<String, String>>,
}

impl PersistentSecretStore {
    fn load(path: PathBuf) -> Self {
        let initial = fs::read_to_string(&path)
            .ok()
            .and_then(|raw| serde_json::from_str::<HashMap<String, String>>(&raw).ok())
            .unwrap_or_default();
        Self {
            path,
            cache: Mutex::new(initial),
        }
    }

    fn persist(&self, map: &HashMap<String, String>) -> Result<(), String> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let json = serde_json::to_string(map).map_err(|e| e.to_string())?;
        fs::write(&self.path, json).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&self.path, fs::Permissions::from_mode(0o600));
        }
        Ok(())
    }
}

#[tauri::command]
fn tampiloka_secure_get(
    state: tauri::State<'_, PersistentSecretStore>,
    key: String,
) -> Result<Option<String>, String> {
    let guard = state.cache.lock().map_err(|_| "LOCK_ERROR".to_string())?;
    Ok(guard.get(&key).cloned())
}

#[tauri::command]
fn tampiloka_secure_set(
    state: tauri::State<'_, PersistentSecretStore>,
    key: String,
    value: String,
) -> Result<(), String> {
    let mut guard = state.cache.lock().map_err(|_| "LOCK_ERROR".to_string())?;
    guard.insert(key, value);
    state.persist(&guard)
}

#[tauri::command]
fn tampiloka_secure_remove(
    state: tauri::State<'_, PersistentSecretStore>,
    key: String,
) -> Result<(), String> {
    let mut guard = state.cache.lock().map_err(|_| "LOCK_ERROR".to_string())?;
    guard.remove(&key);
    state.persist(&guard)
}

#[tauri::command]
fn tampiloka_open_auth_browser(url: String) -> Result<(), String> {
    if !url.starts_with("https://") && !url.starts_with("http://127.0.0.1") && !url.starts_with("http://localhost") {
        return Err("INVALID_AUTH_URL".to_string());
    }
    #[cfg(target_os = "macos")]
    let status = Command::new("open").arg(&url).status();
    #[cfg(target_os = "windows")]
    let status = Command::new("cmd").args(["/C", "start", "", &url]).status();
    #[cfg(all(unix, not(target_os = "macos")))]
    let status = Command::new("xdg-open").arg(&url).status();

    status
        .map_err(|e| format!("OPEN_BROWSER_FAILED: {e}"))
        .and_then(|s| {
            if s.success() {
                Ok(())
            } else {
                Err("OPEN_BROWSER_NONZERO_EXIT".to_string())
            }
        })
}

#[tauri::command]
fn tampiloka_print_receipt(payload: serde_json::Value) -> Result<(), String> {
    let title = payload
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("Struk Tampiloka");
    let total = payload
        .get("totalIdr")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let mut text = format!("=== {title} ===\n");
    if let Some(lines) = payload.get("lines").and_then(|v| v.as_array()) {
        for line in lines {
            let label = line.get("label").and_then(|v| v.as_str()).unwrap_or("");
            let amount = line.get("amountIdr").and_then(|v| v.as_i64()).unwrap_or(0);
            text.push_str(&format!("{label:<24} Rp {amount}\n"));
        }
    }
    text.push_str(&format!("------------------------\nTOTAL: Rp {total}\n"));

    let spool = std::env::temp_dir().join("tampiloka-receipt.txt");
    fs::write(&spool, &text).map_err(|e| format!("RECEIPT_WRITE_FAILED: {e}"))?;

    #[cfg(target_os = "windows")]
    let _ = Command::new("notepad").args(["/p", &spool.to_string_lossy()]).spawn();
    #[cfg(not(target_os = "windows"))]
    let _ = Command::new("lp").arg(&spool).spawn();

    Ok(())
}

#[tauri::command]
fn tampiloka_notify(payload: serde_json::Value) -> Result<(), String> {
    let title = payload
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("Tampiloka");
    let body = payload.get("body").and_then(|v| v.as_str()).unwrap_or("");

    #[cfg(target_os = "macos")]
    let _ = Command::new("osascript")
        .args(["-e", &format!("display notification \"{body}\" with title \"{title}\"")])
        .spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let _ = Command::new("notify-send").args([title, body]).spawn();

    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("tampiloka-app"));
            let store = PersistentSecretStore::load(data_dir.join("secrets.json"));
            app.manage(store);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            tampiloka_secure_get,
            tampiloka_secure_set,
            tampiloka_secure_remove,
            tampiloka_open_auth_browser,
            tampiloka_print_receipt,
            tampiloka_notify,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Tampiloka desktop application");
}
