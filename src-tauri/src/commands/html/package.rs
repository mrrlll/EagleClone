use anyhow::{ensure, Context, Result};
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    fs::{self, File, OpenOptions},
    io::Read,
    os::windows::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ, FILE_SHARE_WRITE,
};

const MANIFEST: &str = include_str!(env!("EAGLECLONE_HTML_PACKAGE_MANIFEST"));

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Manifest {
    build_id: String,
    protocol: u32,
    rid: String,
    dotnet: String,
    webview: String,
    files: Vec<Entry>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    path: String,
    bytes: u64,
    sha256: String,
}

pub(super) struct Host {
    pub(super) executable: PathBuf,
    pub(super) manifest: Value,
    // Keep the verified assets and directory names stable while the process loads.
    pub(super) locks: Vec<File>,
}

fn plain(info: &fs::Metadata) -> Result<()> {
    ensure!(
        info.file_attributes() & 0x400 == 0,
        "HTML ホストにリンクを使用できません"
    );
    Ok(())
}

fn lock_dir(path: &Path) -> Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let info = file.metadata()?;
    plain(&info)?;
    ensure!(info.is_dir(), "HTML ホストのディレクトリではありません");
    Ok(file)
}

fn inventory(
    root: &Path,
    path: &Path,
    files: &mut BTreeSet<String>,
    directories: &mut BTreeSet<String>,
    locks: &mut Vec<File>,
) -> Result<()> {
    for entry in fs::read_dir(path)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        let path = entry.path();
        let relative = path
            .strip_prefix(root)?
            .to_str()
            .context("HTML ホストの名前が正しくありません")?
            .replace('\\', "/");
        ensure!(
            !relative.contains(':'),
            "HTML ホストの名前が正しくありません"
        );
        if kind.is_dir() {
            locks.push(lock_dir(&path)?);
            directories.insert(relative);
            inventory(root, &path, files, directories, locks)?;
        } else {
            plain(&fs::symlink_metadata(&path)?)?;
            ensure!(kind.is_file(), "HTML ホストの形式が違います");
            files.insert(relative);
        }
    }
    Ok(())
}

pub(super) fn verify() -> Result<Host> {
    let manifest: Manifest = serde_json::from_str(MANIFEST)?;
    ensure!(
        manifest.protocol == 1
            && manifest.rid == "win-x64"
            && manifest.dotnet == "10.0.16"
            && cfg!(target_arch = "x86_64")
            && !manifest.webview.is_empty(),
        "HTML ホストの構成に対応していません"
    );
    ensure!(
        manifest.build_id.len() == 64
            && manifest
                .build_id
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)),
        "HTML ホストの版が正しくありません"
    );
    let exe = std::env::current_exe()?;
    let base = exe
        .parent()
        .context("HTML ホストの場所がありません")?
        .join("html-host");
    for ancestor in base.ancestors() {
        plain(&fs::symlink_metadata(ancestor).context("HTML ホストが不足しています")?)?;
    }
    let root = base.join(&manifest.build_id);
    let mut locks = vec![lock_dir(&base)?, lock_dir(&root)?];
    let mut files = BTreeSet::new();
    let mut directories = BTreeSet::new();
    let mut expected_directories = BTreeSet::new();
    inventory(&root, &root, &mut files, &mut directories, &mut locks)?;
    for entry in &manifest.files {
        ensure!(
            files.remove(&entry.path),
            "HTML ホストのファイル構成が一致しません"
        );
        let mut parents = entry.path.rsplit_once('/');
        while let Some((parent, _)) = parents {
            expected_directories.insert(parent.to_owned());
            parents = parent.rsplit_once('/');
        }
    }
    ensure!(
        files.is_empty() && directories == expected_directories,
        "HTML ホストに余分なファイルやフォルダーがあります"
    );
    for entry in &manifest.files {
        let path = root.join(entry.path.replace('/', "\\"));
        let mut file = OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)?;
        let info = file.metadata()?;
        plain(&info)?;
        ensure!(
            info.len() == entry.bytes,
            "HTML ホストのファイルサイズが一致しません"
        );
        let mut hasher = Sha256::new();
        let mut buffer = [0u8; 64 * 1024];
        loop {
            let n = file.read(&mut buffer)?;
            if n == 0 {
                break;
            }
            hasher.update(&buffer[..n]);
        }
        ensure!(
            format!("{:x}", hasher.finalize()) == entry.sha256,
            "HTML ホストの内容が一致しません"
        );
        locks.push(file);
    }
    Ok(Host {
        executable: root.join("HtmlHost.exe"),
        manifest: serde_json::from_str(MANIFEST)?,
        locks,
    })
}
