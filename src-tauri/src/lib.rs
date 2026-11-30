use keyring::Entry;
use std::fs;
use std::process::Command;
use std::sync::Mutex;

const KEYRING_SERVICE: &str = "site.tampiloka.app";

struct PendingDeepLink(Mutex<Option<String>>);

fn keyring_entry(key: &str) -> Result<Entry, String> {
    Entry::new(KEYRING_SERVICE, key).map_err(|e| format!("KEYRING_INIT_FAILED: {e}"))
}

/// OS-backed encrypted credential storage:
/// - Windows: Credential Manager (DPAPI)
/// - macOS: Keychain
/// - Linux: Secret Service (libsecret / KWallet)
#[tauri::command]
fn tampiloka_secure_get(key: String) -> Result<Option<String>, String> {
    let entry = keyring_entry(&key)?;
    match entry.get_password() {
        Ok(secret) => Ok(Some(secret)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("KEYRING_READ_FAILED: {e}")),
    }
}

#[tauri::command]
fn tampiloka_secure_set(key: String, value: String) -> Result<(), String> {
    let entry = keyring_entry(&key)?;
    entry
        .set_password(&value)
        .map_err(|e| format!("KEYRING_WRITE_FAILED: {e}"))
}

#[tauri::command]
fn tampiloka_secure_remove(key: String) -> Result<(), String> {
    let entry = keyring_entry(&key)?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("KEYRING_DELETE_FAILED: {e}")),
    }
}

/// Returns any cold-start `tampiloka://auth/callback?...` URL passed when launching the app.
#[tauri::command]
fn tampiloka_consume_pending_deep_link(
    state: tauri::State<'_, PendingDeepLink>,
) -> Option<String> {
    state.0.lock().ok().and_then(|mut guard| guard.take())
}

#[tauri::command]
fn tampiloka_open_auth_browser(url: String) -> Result<(), String> {
    if !url.starts_with("https://")
        && !url.starts_with("http://127.0.0.1")
        && !url.starts_with("http://localhost")
    {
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

/// Formats receipt for 58mm (32 cols) or 80mm (48 cols) thermal/OS printers and propagates print failures explicitly.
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
    let width = match payload.get("paperWidthMm").and_then(|v| v.as_u64()) {
        Some(58) => 32usize,
        _ => 48usize,
    };
    let divider = "-".repeat(width);
    let mut text = format!("{title}\n{divider}\n");
    if let Some(lines) = payload.get("lines").and_then(|v| v.as_array()) {
        for line in lines {
            let label = line.get("label").and_then(|v| v.as_str()).unwrap_or("");
            let amount = line.get("amountIdr").and_then(|v| v.as_i64()).unwrap_or(0);
            text.push_str(&format!("{label}  Rp {amount}\n"));
        }
    }
    text.push_str(&format!("{divider}\nTOTAL: Rp {total}\n\n\n"));

    // Optional explicit ESC/POS raw device path (e.g. /dev/usb/lp0) or OS print queue name
    if let Some(device_path) = payload.get("rawDevicePath").and_then(|v| v.as_str()) {
        let mut escpos = vec![0x1B, 0x40]; // ESC @ initialize
        escpos.extend_from_slice(text.as_bytes());
        escpos.extend_from_slice(&[0x1D, 0x56, 0x41, 0x10]); // GS V A partial cut
        return fs::write(device_path, escpos)
            .map_err(|e| format!("ESCPOS_WRITE_FAILED ({device_path}): {e}"));
    }

    let spool = std::env::temp_dir().join("tampiloka-receipt.txt");
    fs::write(&spool, &text).map_err(|e| format!("RECEIPT_SPOOL_FAILED: {e}"))?;

    #[cfg(target_os = "windows")]
    let status = Command::new("powershell")
        .args([
            "-NoProfile",
            "-Command",
            &format!("Get-Content -Raw '{}' | Out-Printer", spool.display()),
        ])
        .status();
    #[cfg(not(target_os = "windows"))]
    let status = {
        let mut cmd = Command::new("lp");
        if let Some(printer) = payload.get("printerName").and_then(|v| v.as_str()) {
            cmd.args(["-d", printer]);
        }
        cmd.arg(&spool).status()
    };

    match status {
        Ok(s) if s.success() => Ok(()),
        Ok(s) => Err(format!("PRINT_SPOOLER_FAILED (exit {:?})", s.code())),
        Err(e) => Err(format!("PRINT_COMMAND_UNAVAILABLE: {e}")),
    }
}

#[tauri::command]
fn tampiloka_notify(payload: serde_json::Value) -> Result<(), String> {
    let title = payload
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("Tampiloka");
    let body = payload.get("body").and_then(|v| v.as_str()).unwrap_or("");

    #[cfg(target_os = "windows")]
    let status = Command::new("powershell")
        .args([
            "-NoProfile",
            "-Command",
            &format!(
                "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null; $t=[Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02); $t.GetElementsByTagName('text')[0].AppendChild($t.CreateTextNode('{}')) | Out-Null; $t.GetElementsByTagName('text')[1].AppendChild($t.CreateTextNode('{}')) | Out-Null; [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Tampiloka').Show([Windows.UI.Notifications.ToastNotification]::new($t))",
                title.replace('\'', "''"),
                body.replace('\'', "''")
            ),
        ])
        .status();
    #[cfg(target_os = "macos")]
    let status = Command::new("osascript")
        .args([
            "-e",
            &format!("display notification \"{body}\" with title \"{title}\""),
        ])
        .status();
    #[cfg(all(unix, not(target_os = "macos")))]
    let status = Command::new("notify-send").args([title, body]).status();

    match status {
        Ok(s) if s.success() => Ok(()),
        Ok(s) => Err(format!("NOTIFY_FAILED (exit {:?})", s.code())),
        Err(e) => Err(format!("NOTIFY_UNAVAILABLE: {e}")),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let cold_start_deep_link = std::env::args()
        .skip(1)
        .find(|arg| arg.starts_with("tampiloka://"));

    tauri::Builder::default()
        .manage(PendingDeepLink(Mutex::new(cold_start_deep_link)))
        .invoke_handler(tauri::generate_handler![
            tampiloka_secure_get,
            tampiloka_secure_set,
            tampiloka_secure_remove,
            tampiloka_consume_pending_deep_link,
            tampiloka_open_auth_browser,
            tampiloka_print_receipt,
            tampiloka_notify,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Tampiloka desktop application");
}
