fn main() {
    let manifest = std::path::Path::new("../target/release/html-host/manifest.json");
    println!("cargo:rerun-if-changed={}", manifest.display());
    if std::env::var_os("CARGO_FEATURE_HTML_VIEWER_CANDIDATE").is_some() {
        let manifest = manifest
            .canonicalize()
            .expect("Run build:html-host before building the candidate");
        println!(
            "cargo:rustc-env=EAGLECLONE_HTML_PACKAGE_MANIFEST={}",
            manifest.display()
        );
    }
    tauri_build::build()
}
