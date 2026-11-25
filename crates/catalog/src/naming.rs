use anyhow::{ensure, Result};
use std::path::{Path, PathBuf};

const INVALID_CHARS: &str = r#"<>:"/\|?*"#;
const MAX_FILENAME_UNITS: usize = 255;

fn numbered_suffix(number: i32) -> String {
    if number == 1 {
        String::new()
    } else {
        format!(" ({number})")
    }
}

/// Keep the unsuffixed name first, then use Explorer's numbering.
pub(crate) fn numbered_candidates<'a>(
    stem: &'a str,
    extension: &'a str,
) -> impl Iterator<Item = String> + 'a {
    (1..).map(move |number| format!("{stem}{}{extension}", numbered_suffix(number)))
}

pub(crate) fn free_path(dir: &Path, stem: &str, extension: &str) -> PathBuf {
    numbered_candidates(stem, extension)
        .map(|name| dir.join(name))
        .find(|candidate| !candidate.exists())
        .expect("an unused name")
}

/// Browser captures replace control characters and Windows separators.
pub(crate) fn sanitize_filename(name: &str) -> String {
    name.chars()
        .map(|c| {
            if INVALID_CHARS.contains(c) || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect()
}

/// Names for paste reserve UTF-16 space for the suffix and extension first.
pub(crate) fn bounded_filename(stem: &str, extension: &str, number: i32) -> String {
    let tail = format!("{}{extension}", numbered_suffix(number));
    let mut units = tail.encode_utf16().count();
    let prefix: String = stem
        .chars()
        .take_while(|c| {
            units += c.len_utf16();
            units <= MAX_FILENAME_UNITS
        })
        .collect();
    format!("{prefix}{tail}")
}

pub(crate) fn validate_filename(name: &str) -> Result<()> {
    ensure!(
        !name.is_empty()
            && name != "."
            && name != ".."
            && name.encode_utf16().count() <= MAX_FILENAME_UNITS,
        "ファイル名の長さが正しくありません"
    );
    ensure!(
        !name.chars().any(|c| c < ' ' || INVALID_CHARS.contains(c)) && !name.ends_with(['.', ' ']),
        "ファイル名に使えない文字が含まれています"
    );
    let stem = name.split('.').next().unwrap().to_ascii_uppercase();
    ensure!(
        ![
            "CON", "PRN", "AUX", "NUL", "CLOCK$", "CONIN$", "CONOUT$", "COM1", "COM2", "COM3",
            "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5",
            "LPT6", "LPT7", "LPT8", "LPT9"
        ]
        .contains(&stem.as_str()),
        "Windowsの予約名は使えません"
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_follow_the_unsuffixed_name_and_keep_the_extension() -> Result<()> {
        let names: Vec<_> = numbered_candidates("画像", ".png").take(3).collect();
        assert_eq!(names, ["画像.png", "画像 (2).png", "画像 (3).png"]);
        assert_eq!(
            numbered_candidates("素材.v1", "").nth(1).unwrap(),
            "素材.v1 (2)"
        );
        let folder = tempfile::tempdir()?;
        for name in &names[..2] {
            std::fs::write(folder.path().join(name), [])?;
        }
        assert_eq!(
            free_path(folder.path(), "画像", ".png"),
            folder.path().join(&names[2])
        );
        Ok(())
    }

    #[test]
    fn paste_names_fit_in_utf16_and_keep_the_copy_suffix() {
        assert_eq!(
            bounded_filename("画像 - コピー", ".png", 2),
            "画像 - コピー (2).png"
        );
        let name = bounded_filename(&"😀".repeat(150), ".png", 2);
        assert!(name.ends_with(" (2).png"));
        assert_eq!(name.encode_utf16().count(), 254);
    }

    #[test]
    fn browser_capture_and_rename_keep_their_own_handling_of_invalid_names() -> Result<()> {
        assert_eq!(sanitize_filename("a:b\u{7f}.png"), "a_b_.png");
        assert!(validate_filename("a:b.png").is_err());
        assert!(validate_filename("CON.png").is_err());
        assert!(validate_filename("trailing.").is_err());
        validate_filename("😀.png")
    }
}
