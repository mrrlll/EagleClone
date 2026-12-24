use anyhow::{ensure, Context, Result};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Seek, SeekFrom},
    os::windows::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Component, Path, PathBuf, Prefix},
};
use windows_sys::Win32::Storage::FileSystem::{
    GetDriveTypeW, GetFileInformationByHandle, GetFinalPathNameByHandleW,
    BY_HANDLE_FILE_INFORMATION, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
};

const REFUSED: u32 = 0x0400 | 0x1000 | 0x0004_0000 | 0x0040_0000;
pub(super) const MAX_BYTES: u64 = 512 * 1024 * 1024;
pub(super) const MAX_FILES: usize = 2000;

fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain([0]).collect()
}

fn physical(path: &Path) -> bool {
    let Some(Component::Prefix(prefix)) = path.components().next() else {
        return false;
    };
    let drive = match prefix.kind() {
        Prefix::Disk(drive) | Prefix::VerbatimDisk(drive) => drive,
        _ => return false,
    };
    let root = [u16::from(drive), u16::from(b':'), u16::from(b'\\'), 0];
    path.is_absolute() && unsafe { GetDriveTypeW(root.as_ptr()) } == 3 // DRIVE_FIXED
}

pub(super) fn require_safe_path(path: &Path, blocked: &Path, source: bool) -> Result<()> {
    ensure!(
        physical(path),
        "固定ローカルドライブのファイルを選んでください"
    );
    let ancestors = path
        .ancestors()
        .filter(|ancestor| ancestor.has_root())
        .collect::<Vec<_>>();
    for ancestor in ancestors.into_iter().rev() {
        let info = fs::symlink_metadata(ancestor)?;
        ensure!(
            info.file_attributes() & REFUSED == 0,
            "リンクや未取得のファイルは使用できません"
        );
        if ancestor == path && source {
            ensure!(
                info.is_file() && info.file_attributes() & 2 == 0,
                "通常のファイルを選んでください"
            );
        }
        if let Some(Component::Normal(name)) = ancestor.components().next_back() {
            safe_part(name.to_str().context("ファイル名を確認できません")?)?;
        }
    }
    let canonical = fs::canonicalize(path)?;
    let plain = |value: &Path| {
        let value = value.to_string_lossy();
        value.strip_prefix(r"\\?\").unwrap_or(&value).to_owned()
    };
    ensure!(
        plain(&canonical).eq_ignore_ascii_case(&plain(path)),
        "選択した場所とファイルの最終位置が一致しません"
    );
    ensure!(
        !canonical.starts_with(blocked),
        "アプリの管理領域は選択できません"
    );
    Ok(())
}

pub(super) fn open(path: &Path, blocked: &Path, limit: u64) -> Result<(PathBuf, File)> {
    require_safe_path(path, blocked, true)?;
    let canonical = fs::canonicalize(path)?;
    let file = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    ensure!(
        unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } != 0,
        "ファイル情報の取得に失敗しました"
    );
    ensure!(
        info.dwFileAttributes & (REFUSED | 2 | 16) == 0 && info.nNumberOfLinks == 1,
        "リンクや特殊ファイルは使用できません"
    );
    let mut buffer = vec![0; 32768];
    let length = unsafe {
        GetFinalPathNameByHandleW(
            file.as_raw_handle(),
            buffer.as_mut_ptr(),
            buffer.len() as u32,
            0,
        )
    } as usize;
    ensure!(
        length > 0 && length < buffer.len(),
        "ファイルの最終位置を取得できません"
    );
    let expected = wide(&canonical);
    ensure!(
        buffer[..length] == expected[..expected.len() - 1],
        "ファイルの位置が変わりました"
    );
    ensure!(
        file.metadata()?.len() <= limit,
        "ファイルサイズの上限を超えています"
    );
    Ok((canonical, file))
}

fn safe_part(name: &str) -> Result<()> {
    let stem = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_lowercase();
    let reserved = matches!(
        stem.as_str(),
        "con" | "prn" | "aux" | "nul" | "conin$" | "conout$"
    ) || ["com", "lpt"].iter().any(|prefix| {
        stem.strip_prefix(prefix).is_some_and(|tail| {
            matches!(
                tail,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    });
    ensure!(
        !name.is_empty()
            && !name.ends_with(['.', ' '])
            && !reserved
            && !name
                .chars()
                .any(|c| c.is_control() || "/\\:%<>?\"|*".contains(c)),
        "曖昧なファイル名は使用できません"
    );
    Ok(())
}

pub(super) fn relative_key(path: &Path, root: &Path) -> Result<String> {
    let relative = path.strip_prefix(root)?;
    let parts = relative
        .components()
        .map(|component| {
            let Component::Normal(value) = component else {
                anyhow::bail!("相対ファイル名が正しくありません");
            };
            let part = value.to_str().context("ファイル名を確認できません")?;
            safe_part(part)?;
            let mut encoded = String::new();
            for byte in part.bytes() {
                if byte.is_ascii_alphanumeric() || b"-._~".contains(&byte) {
                    encoded.push(byte as char);
                } else {
                    use std::fmt::Write;
                    write!(&mut encoded, "%{byte:02X}")?;
                }
            }
            Ok(encoded)
        })
        .collect::<Result<Vec<_>>>()?;
    ensure!(!parts.is_empty(), "相対ファイル名が正しくありません");
    Ok(parts.join("/"))
}

pub(super) fn mime(path: &Path) -> Result<&'static str> {
    Ok(
        match path
            .extension()
            .and_then(|ext| ext.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str()
        {
            "html" | "htm" => "text/html",
            "js" | "mjs" => "text/javascript",
            "css" => "text/css",
            "json" => "application/json",
            "png" | "apng" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "webp" => "image/webp",
            "gif" => "image/gif",
            "woff" => "font/woff",
            "woff2" => "font/woff2",
            "mp3" => "audio/mpeg",
            "wav" => "audio/wav",
            "ogg" => "audio/ogg",
            "flac" => "audio/flac",
            "m4a" => "audio/mp4",
            "mp4" => "video/mp4",
            "webm" => "video/webm",
            _ => anyhow::bail!("許可できない素材形式です"),
        },
    )
}

pub(super) fn fingerprint(files: &[(PathBuf, File)]) -> Result<String> {
    let mut hash = Sha256::new();
    for (path, file) in files {
        let mut file = file.try_clone()?;
        file.seek(SeekFrom::Start(0))?;
        let path = wide(path);
        for unit in path {
            hash.update(unit.to_le_bytes());
        }
        hash.update(catalog::html::identity_file(&file).context("File ID がありません")?);
        hash.update(file.metadata()?.len().to_le_bytes());
        let mut bytes = [0; 64 * 1024];
        loop {
            let len = file.read(&mut bytes)?;
            if len == 0 {
                break;
            }
            hash.update(&bytes[..len]);
        }
    }
    Ok(format!("{:x}", hash.finalize()))
}
