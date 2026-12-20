use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Command,
};

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=migrations");
    println!("cargo:rerun-if-changed=web/dist");
    println!("cargo:rerun-if-env-changed=GIT_COMMIT");

    let manifest_dir =
        PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap_or_else(|_| ".".to_owned()));

    // Ensure `web/dist` exists so `#[derive(rust_embed::Embed)]` compiles cleanly on a fresh
    // checkout when running `cargo check` / `cargo clippy` / `cargo test` prior to `npm run build`.
    let dist_dir = manifest_dir.join("web").join("dist");
    let index_html = dist_dir.join("index.html");
    if !index_html.exists() {
        let _ = fs::create_dir_all(&dist_dir);
        let placeholder = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Raddy Panel (build web/ first)</title></head><body>Raddy Panel placeholder — run <code>cd web &amp;&amp; npm ci &amp;&amp; npm run build</code>.</body></html>\n";
        let _ = fs::write(&index_html, placeholder);
    }

    let git_dir = manifest_dir.join(".git");
    if git_dir.exists() {
        println!("cargo:rerun-if-changed=.git/HEAD");
        println!("cargo:rerun-if-changed=.git/index");
    }

    let git_commit = detect_git_revision(&manifest_dir);
    let pkg_version = env::var("CARGO_PKG_VERSION").unwrap_or_else(|_| "0.0.0".to_owned());
    let long_version = if git_commit.is_empty() || git_commit == "unknown" {
        pkg_version
    } else {
        format!("{pkg_version} ({git_commit})")
    };

    println!("cargo:rustc-env=RADDY_PANEL_GIT_COMMIT={git_commit}");
    println!("cargo:rustc-env=RADDY_PANEL_LONG_VERSION={long_version}");
}

fn detect_git_revision(manifest_dir: &Path) -> String {
    if let Ok(explicit) = env::var("GIT_COMMIT") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() && trimmed != "unknown" {
            return trimmed.to_owned();
        }
    }

    let sha = Command::new("git")
        .args(["rev-parse", "--short=9", "HEAD"])
        .current_dir(manifest_dir)
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned())
        .filter(|s| !s.is_empty());

    let Some(sha) = sha else {
        return "unknown".to_owned();
    };

    let dirty = Command::new("git")
        .args(["status", "--porcelain", "--untracked-files=normal"])
        .current_dir(manifest_dir)
        .output()
        .ok()
        .filter(|o| o.status.success())
        .is_some_and(|o| !String::from_utf8_lossy(&o.stdout).trim().is_empty());

    if dirty { format!("{sha}-dirty") } else { sha }
}
