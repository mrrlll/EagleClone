use std::sync::{Mutex, MutexGuard};

/// Preserve the contents of a lock used by the plugin runtime after a panic.
pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|error| error.into_inner())
}
