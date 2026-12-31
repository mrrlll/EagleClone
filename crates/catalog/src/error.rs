use serde::{Deserialize, Serialize};
use std::fmt;

/// Stable IPC codes. Display text is kept separately and is never parsed by UI.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    NotFound,
    PermissionDenied,
    AlreadyExists,
    Busy,
    InvalidInput,
    Unsupported,
    ResourceLimit,
    CorruptData,
    Cancelled,
    Conflict,
    SourceReplaced,
    OperationFailed,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS)]
pub struct AppError {
    pub code: ErrorCode,
    pub message: String,
    /// Whether retrying may succeed. This never authorizes an automatic retry.
    pub retryable: bool,
}
impl AppError {
    pub(crate) fn source_replaced() -> Self {
        Self::new(ErrorCode::SourceReplaced, "原本が別のファイルに差し替えられています")
    }

    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            retryable: matches!(code, ErrorCode::Busy),
        }
    }
}
impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for AppError {}
impl From<anyhow::Error> for AppError {
    fn from(error: anyhow::Error) -> Self {
        use ErrorCode::*;
        let mut code = OperationFailed;
        for cause in error.chain() {
            if let Some(known) = cause.downcast_ref::<AppError>() {
                let mut result = known.clone();
                result.message = format!("{error:#}");
                return result;
            }
            if let Some(io) = cause.downcast_ref::<std::io::Error>() {
                code = match io.kind() {
                    std::io::ErrorKind::NotFound => NotFound,
                    std::io::ErrorKind::PermissionDenied
                    | std::io::ErrorKind::ReadOnlyFilesystem => PermissionDenied,
                    std::io::ErrorKind::AlreadyExists => AlreadyExists,
                    std::io::ErrorKind::WouldBlock => Busy,
                    std::io::ErrorKind::InvalidInput => InvalidInput,
                    std::io::ErrorKind::InvalidData => CorruptData,
                    _ => OperationFailed,
                };
                // Windows sharing/locking violations are distinct from access
                // denial: the owner may release the file without changing ACLs.
                #[cfg(windows)]
                if matches!(io.raw_os_error(), Some(32 | 33)) {
                    code = Busy;
                }
                break;
            }
            if let Some(sql) = cause.downcast_ref::<sqlx::Error>() {
                code = match sql {
                    sqlx::Error::RowNotFound => NotFound,
                    sqlx::Error::PoolTimedOut => Busy,
                    sqlx::Error::Database(db)
                        if db
                            .code()
                            .and_then(|v| v.parse::<u32>().ok())
                            .is_some_and(|v| matches!(v & 255, 5 | 6)) =>
                    {
                        Busy
                    }
                    _ => OperationFailed,
                };
                // SQLx can wrap an IO error; let its source take precedence.
                continue;
            }
            if let Some(image) = cause.downcast_ref::<image::ImageError>() {
                code = match image {
                    image::ImageError::Unsupported(_) => Unsupported,
                    image::ImageError::Limits(_) => ResourceLimit,
                    image::ImageError::Parameter(_) => InvalidInput,
                    image::ImageError::Decoding(_) => CorruptData,
                    _ => OperationFailed,
                };
            }
        }
        Self::new(code, format!("{error:#}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn context_and_native_codes_survive_ipc_serialization() {
        let error = anyhow::Error::new(std::io::Error::from(std::io::ErrorKind::PermissionDenied))
            .context("元ファイルを読めません");
        let result = AppError::from(error);
        assert_eq!(result.code, ErrorCode::PermissionDenied);
        assert!(result.message.contains("元ファイルを読めません"));
        assert!(!result.retryable);
        let value = serde_json::to_value(&result).unwrap();
        assert_eq!(value["code"], "permission_denied");
        assert_eq!(serde_json::from_value::<AppError>(value).unwrap(), result);
        let explicit = AppError::new(ErrorCode::Conflict, "画像が更新されています");
        assert_eq!(
            AppError::from(anyhow::Error::new(explicit.clone())),
            explicit
        );
        assert_eq!(
            AppError::from(anyhow::Error::new(sqlx::Error::RowNotFound)).code,
            ErrorCode::NotFound
        );
        #[cfg(windows)]
        {
            let busy = AppError::from(anyhow::Error::new(std::io::Error::from_raw_os_error(32)));
            assert_eq!(busy.code, ErrorCode::Busy);
            assert!(busy.retryable);
        }
    }
}
