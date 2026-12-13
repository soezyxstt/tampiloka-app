use keyring::Entry;
use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
#[cfg(desktop)]
use tauri::Emitter;
use tauri::Manager;
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;
#[cfg(desktop)]
use tauri_plugin_updater::UpdaterExt;

const KEYRING_SERVICE: &str = "site.tampiloka.app";
const PRINT_TIMEOUT: Duration = Duration::from_secs(30);
static SPOOL_COUNTER: AtomicU64 = AtomicU64::new(0);

fn keyring_entry(key: &str) -> Result<Entry, String> {
    Entry::new(KEYRING_SERVICE, key).map_err(|e| format!("KEYRING_INIT_FAILED: {e}"))
}

/// OS-backed encrypted credential storage:
/// - Windows: Credential Manager (DPAPI)
/// - macOS: Keychain
/// - Linux: Secret Service (libsecret / KWallet)
#[tauri::command]
async fn tampiloka_secure_get(key: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let entry = keyring_entry(&key)?;
        match entry.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(format!("KEYRING_READ_FAILED: {e}")),
        }
    })
    .await
    .map_err(|e| format!("KEYRING_TASK_FAILED: {e}"))?
}

#[tauri::command]
async fn tampiloka_secure_set(key: String, value: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let entry = keyring_entry(&key)?;
        entry
            .set_password(&value)
            .map_err(|e| format!("KEYRING_WRITE_FAILED: {e}"))
    })
    .await
    .map_err(|e| format!("KEYRING_TASK_FAILED: {e}"))?
}

#[tauri::command]
async fn tampiloka_secure_remove(key: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let entry = keyring_entry(&key)?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(format!("KEYRING_DELETE_FAILED: {e}")),
        }
    })
    .await
    .map_err(|e| format!("KEYRING_TASK_FAILED: {e}"))?
}

#[tauri::command]
fn tampiloka_open_auth_browser(app: tauri::AppHandle, url: String) -> Result<(), String> {
    let parsed = tauri::Url::parse(&url).map_err(|_| "INVALID_AUTH_URL".to_string())?;
    let loopback = matches!(parsed.host_str(), Some("localhost" | "127.0.0.1"));
    if (parsed.scheme() != "https" && !(parsed.scheme() == "http" && loopback))
        || parsed.path() != "/api/auth/oauth2/authorize"
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err("INVALID_AUTH_URL".to_string());
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| format!("OPEN_BROWSER_FAILED: {e}"))
}

fn is_allowed_printer_device(path: &str) -> bool {
    if path.is_empty() || path.contains('\0') || path.contains("..") {
        return false;
    }
    #[cfg(unix)]
    {
        if let Some(suffix) = path
            .strip_prefix("/dev/usb/lp")
            .or_else(|| path.strip_prefix("/dev/lp"))
        {
            return !suffix.is_empty() && suffix.bytes().all(|b| b.is_ascii_digit());
        }
        false
    }
    #[cfg(windows)]
    {
        if let Some(rest) = path.strip_prefix(r"\\.\") {
            let upper = rest.to_ascii_uppercase();
            for prefix in ["USB", "LPT", "COM"] {
                if let Some(suffix) = upper.strip_prefix(prefix) {
                    return !suffix.is_empty() && suffix.bytes().all(|b| b.is_ascii_digit());
                }
            }
        }
        false
    }
    #[cfg(not(any(unix, windows)))]
    {
        false
    }
}

fn unique_spool_path() -> PathBuf {
    let seq = SPOOL_COUNTER.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    std::env::temp_dir().join(format!("tampiloka-receipt-{pid}-{nanos}-{seq}.txt"))
}

struct TempFileGuard(PathBuf);

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn run_command_with_timeout(
    mut cmd: Command,
    timeout: Duration,
) -> Result<std::process::ExitStatus, String> {
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("PRINT_COMMAND_UNAVAILABLE: {e}"))?;
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("PRINT_SPOOLER_TIMEOUT".to_string());
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("PRINT_SPOOLER_WAIT_FAILED: {e}"));
            }
        }
    }
}

/// Formats receipt for 58mm (32 cols) or 80mm (48 cols) thermal/OS printers and propagates print failures explicitly.
#[tauri::command]
async fn tampiloka_print_receipt(payload: serde_json::Value) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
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

        // Optional explicit ESC/POS raw device path (strictly allowlisted printer device prefixes only)
        if let Some(device_path) = payload.get("rawDevicePath").and_then(|v| v.as_str()) {
            if !is_allowed_printer_device(device_path) {
                return Err("INVALID_PRINTER_DEVICE".to_string());
            }
            let mut escpos = vec![0x1B, 0x40]; // ESC @ initialize
            escpos.extend_from_slice(text.as_bytes());
            escpos.extend_from_slice(&[0x1D, 0x56, 0x41, 0x10]); // GS V A partial cut
            return fs::write(device_path, escpos)
                .map_err(|e| format!("ESCPOS_WRITE_FAILED ({device_path}): {e}"));
        }

        let spool = unique_spool_path();
        fs::write(&spool, &text).map_err(|e| format!("RECEIPT_SPOOL_FAILED: {e}"))?;
        let _spool_guard = TempFileGuard(spool.clone());

        let printer_name = payload
            .get("printerName")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|name| !name.is_empty());
        if let Some(printer) = printer_name {
            if printer.starts_with('-') || printer.chars().any(|c| c.is_control()) {
                return Err("INVALID_PRINTER_NAME".to_string());
            }
        }

        #[cfg(target_os = "windows")]
        let status = {
            let mut cmd = Command::new("powershell");
            cmd.args(["-NoProfile", "-NonInteractive", "-Command"])
                .env("TAMPILOKA_RECEIPT_SPOOL", &spool);
            if let Some(printer) = printer_name {
                cmd.env("TAMPILOKA_PRINTER_NAME", printer).arg(
                    "Get-Content -LiteralPath $env:TAMPILOKA_RECEIPT_SPOOL -Raw | Out-Printer -Name $env:TAMPILOKA_PRINTER_NAME",
                );
            } else {
                cmd.arg("Get-Content -LiteralPath $env:TAMPILOKA_RECEIPT_SPOOL -Raw | Out-Printer");
            }
            run_command_with_timeout(cmd, PRINT_TIMEOUT)?
        };
        #[cfg(not(target_os = "windows"))]
        let status = {
            let mut cmd = Command::new("lp");
            if let Some(printer) = printer_name {
                cmd.args(["-d", printer]);
            }
            cmd.arg("--").arg(&spool);
            run_command_with_timeout(cmd, PRINT_TIMEOUT)?
        };

        if status.success() {
            Ok(())
        } else {
            Err(format!("PRINT_SPOOLER_FAILED (exit {:?})", status.code()))
        }
    })
    .await
    .map_err(|e| format!("PRINT_TASK_FAILED: {e}"))?
}

#[derive(serde::Deserialize)]
struct NotificationPayload {
    title: String,
    body: String,
}

#[tauri::command]
fn tampiloka_notify(app: tauri::AppHandle, payload: NotificationPayload) -> Result<(), String> {
    app.notification()
        .builder()
        .title(payload.title)
        .body(payload.body)
        .show()
        .map_err(|_| "NOTIFY_UNAVAILABLE".into())
}

#[cfg(desktop)]
async fn check_update(app: &tauri::AppHandle) -> Result<Option<tauri_plugin_updater::Update>, String> {
    if option_env!("TAMPILOKA_UPDATER_PUBLIC_KEY").filter(|key| !key.trim().is_empty()).is_none() {
        return Err("Kanal pembaruan bertanda tangan belum dikonfigurasi.".into());
    }
    let updater = app.updater_builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|_| "Kanal pembaruan tidak valid.".to_owned())?;
    updater.check().await.map_err(|_| "Pembaruan belum dapat diperiksa.".into())
}

#[cfg(desktop)]
#[tauri::command]
async fn tampiloka_check_update(app: tauri::AppHandle) -> Result<Option<String>, String> {
    Ok(check_update(&app).await?.map(|release| release.version))
}

#[cfg(desktop)]
#[tauri::command]
async fn tampiloka_install_update(app: tauri::AppHandle, version: String) -> Result<(), String> {
    let update = check_update(&app).await?
        .filter(|release| release.version == version)
        .ok_or_else(|| "Versi pembaruan telah berubah. Periksa ulang.".to_owned())?;
    update.download_and_install(|_, _| {}, || {}).await
        .map_err(|_| "Pembaruan bertanda tangan belum dapat dipasang.".to_owned())?;
    app.request_restart();
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
        let deep_links: Vec<String> = argv
            .into_iter()
            .filter(|arg| arg.starts_with("tampiloka://"))
            .collect();
        if !deep_links.is_empty() {
            let _ = app.emit("deep-link://new-url", deep_links);
        }
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.show();
            let _ = window.set_focus();
        }
    }));
    #[cfg(desktop)]
    let builder = if let Some(key) = option_env!("TAMPILOKA_UPDATER_PUBLIC_KEY").filter(|key| !key.trim().is_empty()) {
        builder.plugin(tauri_plugin_updater::Builder::new().pubkey(key).build())
    } else {
        builder
    };

    if let Err(err) = builder
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![
            tampiloka_secure_get,
            tampiloka_secure_set,
            tampiloka_secure_remove,
            tampiloka_open_auth_browser,
            tampiloka_print_receipt,
            tampiloka_notify,
            tampiloka_check_update,
            tampiloka_install_update,
        ])
        .run(tauri::generate_context!())
    {
        eprintln!("Tampiloka desktop application failed to start: {err}");
        std::process::exit(1);
    }
}
