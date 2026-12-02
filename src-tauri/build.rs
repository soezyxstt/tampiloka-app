fn main() {
    println!("cargo:rerun-if-env-changed=TAMPILOKA_UPDATER_PUBLIC_KEY");
    tauri_build::build()
}
