use std::{env, fs, path::PathBuf};

fn main() {
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    println!("cargo:rustc-check-cfg=cfg(wifi_diagnostic)");
    println!("cargo:rerun-if-env-changed=PICO_WIFI_DIAGNOSTIC_CONFIG");
    if let Some(path) = env::var_os("PICO_WIFI_DIAGNOSTIC_CONFIG") {
        assert!(
            env::var_os("CARGO_FEATURE_DEFMT").is_some(),
            "Diagnostic Wi-Fi requires defmt to report its DHCP address"
        );
        let path = PathBuf::from(path);
        println!("cargo:rerun-if-changed={}", path.display());
        let bytes = fs::read(path).expect("Cannot read diagnostic Wi-Fi credential file");
        // Never include the input or parser error in build output: either can contain secrets.
        let value: serde_json::Value = serde_json::from_slice(&bytes)
            .unwrap_or_else(|_| panic!("Invalid diagnostic Wi-Fi JSON"));
        let ssid = value
            .get("ssid")
            .and_then(|v| v.as_str())
            .expect("Missing Wi-Fi SSID");
        let password = value
            .get("password")
            .and_then(|v| v.as_str())
            .expect("Missing Wi-Fi password");
        assert!(
            (1..=32).contains(&ssid.len()) && (8..=63).contains(&password.len()),
            "Invalid diagnostic Wi-Fi credential lengths"
        );
        fs::write(
            out.join("wifi-diagnostic.rs"),
            format!("pub const SSID: &str = {ssid:?};\npub const PASSWORD: &str = {password:?};\n"),
        )
        .unwrap();
        println!("cargo:rustc-cfg=wifi_diagnostic");
    }
    fs::write(out.join("memory.x"), include_bytes!("memory.x")).unwrap();
    println!("cargo:rustc-link-search={}", out.display());
    println!("cargo:rerun-if-changed=memory.x");
    // No-default-features builds omit defmt; its linker script must be omitted too.
    if env::var_os("CARGO_FEATURE_DEFMT").is_some() {
        println!("cargo:rustc-link-arg=-Tdefmt.x");
    }
}
