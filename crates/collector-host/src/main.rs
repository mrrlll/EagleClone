use catalog::collector::{self, CollectorMessage, CollectorReply};

/// The library folder the app uses.
fn data_directory() -> anyhow::Result<std::path::PathBuf> {
    let directory = std::env::var_os("LOCALAPPDATA")
        .map(std::path::PathBuf::from)
        .ok_or_else(|| anyhow::anyhow!("LocalAppDataが見つかりません"))?
        .join("local.eagleclone.desktop");
    #[cfg(any(debug_assertions, feature = "test-support"))]
    let directory = std::env::var_os("EAGLECLONE_TEST_DATA_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or(directory);
    Ok(directory)
}

fn run() -> anyhow::Result<()> {
    let allowed = collector::extension_origin();
    let origin = std::env::args().nth(1).unwrap_or_default();
    let response = if origin != allowed {
        CollectorReply::error("許可されていない拡張機能です".into())
    } else {
        let result = (|| -> anyhow::Result<CollectorReply> {
            let Some(bytes) = collector::read_frame(&mut std::io::stdin().lock())? else {
                return Ok(CollectorReply::error("メッセージがありません".into()));
            };
            match serde_json::from_slice::<CollectorMessage>(&bytes)? {
                CollectorMessage::Status {} => Ok(CollectorReply::success(None)),
                CollectorMessage::Collect { request } => {
                    let id = collector::enqueue(&data_directory()?, request)?;
                    Ok(CollectorReply::success(Some(id)))
                }
                CollectorMessage::Catalog {} => Ok(CollectorReply {
                    catalog: Some(collector::read_catalog(&data_directory()?)?),
                    ..CollectorReply::success(None)
                }),
            }
        })();
        match result {
            Ok(reply) => reply,
            Err(error) => CollectorReply::error(format!("{error:#}")),
        }
    };
    #[cfg(any(debug_assertions, feature = "test-support"))]
    let response = CollectorReply {
        isolated: std::env::var_os("EAGLECLONE_TEST_DATA_DIR").is_some(),
        ..response
    };
    collector::write_frame(
        &mut std::io::stdout().lock(),
        &serde_json::to_vec(&response)?,
    )?;
    Ok(())
}
fn main() {
    if let Err(error) = run() {
        eprintln!("EagleClone collector: {error:#}");
        std::process::exit(1);
    }
}
