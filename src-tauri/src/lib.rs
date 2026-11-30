use std::collections::HashMap;
use std::sync::Mutex;

struct SecretStore(Mutex<HashMap<String, String>>);

#[tauri::command]
fn tampiloka_secure_get(state: tauri::State<'_, SecretStore>, key: String) -> Option<String> {
    state.0.lock().ok()?.get(&key).cloned()
}

#[tauri::command]
fn tampiloka_secure_set(state: tauri::State<'_, SecretStore>, key: String, value: String) {
    if let Ok(mut map) = state.0.lock() {
        map.insert(key, value);
    }
}

#[tauri::command]
fn tampiloka_secure_remove(state: tauri::State<'_, SecretStore>, key: String) {
    if let Ok(mut map) = state.0.lock() {
        map.remove(&key);
    }
}

#[tauri::command]
fn tampiloka_open_auth_browser(url: String) -> Result<(), String> {
    // Delegates to system browser (replace with tauri-plugin-opener when building native installers)
    println!("[tampiloka-app] open auth browser: {url}");
    Ok(())
}

#[tauri::command]
fn tampiloka_print_receipt(payload: serde_json::Value) -> Result<(), String> {
    println!("[tampiloka-app] print receipt: {payload}");
    Ok(())
}

#[tauri::command]
fn tampiloka_notify(payload: serde_json::Value) -> Result<(), String> {
    println!("[tampiloka-app] notify: {payload}");
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(SecretStore(Mutex::new(HashMap::new())))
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
