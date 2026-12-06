use std::path::PathBuf;

#[derive(Clone, Default)]
pub(crate) struct ReferenceScope {
    pub hints: Vec<PathBuf>,
}
impl ReferenceScope {
    pub fn new(paths: impl IntoIterator<Item = PathBuf>) -> Self {
        let mut hints = std::collections::BTreeSet::new();
        for path in paths {
            let absolute = if path.is_absolute() {
                path
            } else {
                std::env::current_dir().unwrap_or_default().join(path)
            };
            #[cfg(windows)]
            let lexical = {
                use std::path::{Component, Prefix};
                match absolute.components().next() {
                    Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)) => {
                        PathBuf::from(format!("\\\\?\\{}", absolute.display()))
                    }
                    _ => absolute.clone(),
                }
            };
            #[cfg(not(windows))]
            let lexical = absolute.clone();
            hints.insert(lexical);
            // Keep the lexical old name as well as a resolvable current name.
            if let Ok(current) = absolute.canonicalize() {
                hints.insert(current);
            }
            // Deleted names cannot be canonicalized. Resolve existing
            // ancestors and keep the untouched suffix, including its old case.
            // This also expands TEMP paths that contain a Windows 8.3 alias.
            for ancestor in absolute.ancestors().skip(1) {
                if let Ok(base) = ancestor.canonicalize() {
                    if let Ok(suffix) = absolute.strip_prefix(ancestor) {
                        hints.insert(base.join(suffix));
                    }
                }
            }
        }
        let hints = hints
            .iter()
            .filter(|path| {
                !path
                    .ancestors()
                    .skip(1)
                    .any(|parent| hints.contains(parent))
            })
            .cloned()
            .collect();
        Self { hints }
    }
    pub fn contains(&self, path: &std::path::Path) -> bool {
        self.hints.iter().any(|hint| path.starts_with(hint))
    }
    pub fn overlaps(&self, path: &std::path::Path) -> bool {
        self.contains(path) || self.hints.iter().any(|hint| hint.starts_with(path))
    }
    pub fn sql<'a>(&self, q: &mut sqlx::QueryBuilder<'a, sqlx::Sqlite>) {
        if self.hints.is_empty() {
            q.push("0");
            return;
        }
        q.push("(");
        for (i, path) in self.hints.iter().enumerate() {
            if i > 0 {
                q.push(" OR ");
            }
            let value = path.to_string_lossy().to_string();
            let base = value.trim_end_matches(std::path::MAIN_SEPARATOR);
            let prefix = format!("{}{}", base, std::path::MAIN_SEPARATOR);
            let upper = format!(
                "{base}{}",
                char::from_u32(std::path::MAIN_SEPARATOR as u32 + 1).unwrap()
            );
            q.push("path=")
                .push_bind(value)
                .push(" OR (path>=")
                .push_bind(prefix)
                .push(" AND path<")
                .push_bind(upper)
                .push(")");
        }
        q.push(")");
    }
}

#[derive(Default)]
pub(crate) struct RecoveryReport {
    pub paths: Vec<PathBuf>,
    pub previous: Vec<PathBuf>,
    pub pending_serial_relinks: Vec<PathBuf>,
    pub failures: Vec<(String, String)>,
    pub failure_count: u32,
}
impl RecoveryReport {
    pub fn failure(&mut self, path: String, message: String) {
        self.failure_count = self.failure_count.saturating_add(1);
        if self.failures.len() < 100 {
            self.failures.push((path, message));
        }
    }
    pub fn ensure_success(&self) -> anyhow::Result<()> {
        anyhow::ensure!(
            self.failure_count == 0,
            "参照確認に{}件失敗しました: {}",
            self.failure_count,
            self.failures
                .first()
                .map(|(path, message)| format!("{path}: {message}"))
                .unwrap_or_default()
        );
        Ok(())
    }
    pub fn merge_failures(&mut self, other: &Self) {
        self.failure_count = self.failure_count.saturating_add(other.failure_count);
        self.failures.extend(
            other
                .failures
                .iter()
                .take(100 - self.failures.len())
                .cloned(),
        );
    }
}

impl crate::Catalog {
    pub(crate) async fn reconcile_links(
        &self,
        scope: Option<&ReferenceScope>,
        cancel: &std::sync::atomic::AtomicBool,
    ) -> anyhow::Result<RecoveryReport> {
        use sqlx::Row;
        use std::sync::atomic::Ordering;
        let mut report = RecoveryReport::default();
        let scopes: Vec<_> = match scope {
            Some(scope) => scope
                .hints
                .chunks(128)
                .map(|hints| {
                    Some(ReferenceScope {
                        hints: hints.to_vec(),
                    })
                })
                .collect(),
            None => vec![None],
        };
        for scope in scopes {
            let mut cursor = 0i64;
            loop {
                if cancel.load(Ordering::Relaxed) {
                    return Ok(report);
                }
                let mut query = sqlx::QueryBuilder::new(
                    "SELECT rowid,id,path,missing,identity FROM assets WHERE rowid>",
                );
                query.push_bind(cursor);
                if let Some(scope) = &scope {
                    query.push(" AND ");
                    scope.sql(&mut query);
                }
                query.push(" ORDER BY rowid LIMIT 256");
                let rows = query.build().fetch_all(&self.db).await?;
                if rows.is_empty() {
                    break;
                }
                cursor = rows.last().unwrap().get("rowid");
                let values = rows
                    .into_iter()
                    .map(|row| {
                        (
                            row.get::<String, _>("id"),
                            row.get::<String, _>("path"),
                            row.get::<bool, _>("missing"),
                            row.get::<Option<String>, _>("identity"),
                        )
                    })
                    .collect::<Vec<_>>();
                // Bound the critical section and exclude metadata validation
                // between the filesystem snapshot and its conditional update.
                let _mutation = self.mutation_gate.read().await;
                let _identity = self.identity_gate.lock().await;
                let (changes, failures) = tokio::task::spawn_blocking(move || {
                    let mut changes = vec![];
                    let mut failures = vec![];
                    for (id, path, was_missing, expected) in values {
                        let state = match std::fs::metadata(&path) {
                            Ok(meta) => {
                                Ok(crate::storage::is_recycle_path(std::path::Path::new(&path))
                                    || !meta.is_file()
                                    || (was_missing
                                        && expected.as_ref().is_some_and(|key| {
                                            crate::storage::identity(std::path::Path::new(&path))
                                                .as_ref()
                                                != Some(key)
                                        })))
                            }
                            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(true),
                            Err(error) => Err(error),
                        };
                        match state {
                            Ok(missing) if missing != was_missing => {
                                changes.push((id, path, expected, was_missing, missing))
                            }
                            Ok(_) => {}
                            Err(error) => failures.push((path, error.to_string())),
                        }
                    }
                    (changes, failures)
                })
                .await?;
                for (path, message) in failures {
                    report.failure(path, message);
                }
                let mut tx = self.db.begin().await?;
                for (id, path, expected, was_missing, missing) in changes {
                    sqlx::query("UPDATE assets SET missing=? WHERE id=? AND path=? AND identity IS ? AND missing=?")
                        .bind(missing).bind(id).bind(path).bind(expected).bind(was_missing).execute(&mut *tx).await?;
                }
                tx.commit().await?;
            }
        }
        Ok(report)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyhow::Result;
    #[tokio::test]
    async fn scope_sql_matches_exact_paths_and_children_without_siblings_or_wildcards() -> Result<()>
    {
        let db = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await?;
        sqlx::query("CREATE TABLE refs(path TEXT)")
            .execute(&db)
            .await?;
        let root = PathBuf::from("prefix_%_");
        let expected = vec![
            root.clone(),
            root.join("photo.png"),
            root.join("\u{10ffff}highest.png"),
        ];
        for path in expected.iter().cloned().chain([
            PathBuf::from("prefix_%_sibling").join("photo.png"),
            PathBuf::from("prefix_X_a").join("photo.png"),
        ]) {
            sqlx::query("INSERT INTO refs VALUES(?)")
                .bind(path.to_string_lossy().as_ref())
                .execute(&db)
                .await?;
        }
        let scope = ReferenceScope { hints: vec![root] };
        let mut query = sqlx::QueryBuilder::new("SELECT path FROM refs WHERE ");
        scope.sql(&mut query);
        let mut actual: Vec<String> = query.build_query_scalar().fetch_all(&db).await?;
        actual.sort();
        let mut expected: Vec<_> = expected
            .into_iter()
            .map(|p| p.to_string_lossy().to_string())
            .collect();
        expected.sort();
        assert_eq!(actual, expected);
        let mut report = RecoveryReport::default();
        for n in 0..1000 {
            report.failure(n.to_string(), "error".into());
        }
        assert_eq!(report.failure_count, 1000);
        assert_eq!(report.failures.len(), 100);
        Ok(())
    }
    #[cfg(windows)]
    #[test]
    fn missing_names_keep_their_old_case_after_ancestor_canonicalization() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let upper = dir.path().join("UPPER");
        std::fs::create_dir(&upper)?;
        let file = upper.join("日本語📷.png");
        std::fs::write(&file, b"fixture")?;
        let expected = file.canonicalize()?;
        let lower = dir.path().join("upper");
        std::fs::rename(&upper, &lower)?;
        std::fs::remove_file(lower.join("日本語📷.png"))?;
        let scope = ReferenceScope::new([file]);
        assert!(
            scope.contains(&expected),
            "{:?} must cover {:?}",
            scope.hints,
            expected
        );
        Ok(())
    }
}
