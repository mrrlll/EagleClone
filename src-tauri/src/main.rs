#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use catalog::error::AppError;
fn bridge_job_events(app: &tauri::AppHandle, cat: &Catalog, jobs: &JobManager) {
    use tauri::Emitter;
    use tokio::sync::broadcast::error::{RecvError, TryRecvError};

    let mut changed = jobs.subscribe();
    let mut thumbnails = cat.subscribe_thumbnails();
    let app = app.clone();
    let job_app = app.clone();
    tauri::async_runtime::spawn(async move {
        while changed.changed().await.is_ok() {
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            changed.borrow_and_update();
            let _ = job_app.emit("jobs-changed", ());
        }
    });
    tauri::async_runtime::spawn(async move {
        loop {
            let mut ids = std::collections::HashSet::new();
            let mut refresh = false;
            match thumbnails.recv().await {
                Ok(id) => {
                    ids.insert(id);
                }
                Err(RecvError::Lagged(_)) => refresh = true,
                Err(RecvError::Closed) => break,
            }
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            for _ in 0..4096 {
                match thumbnails.try_recv() {
                    Ok(id) => {
                        ids.insert(id);
                    }
                    Err(TryRecvError::Lagged(_)) => refresh = true,
                    Err(TryRecvError::Empty | TryRecvError::Closed) => break,
                }
            }
            let ids: Vec<_> = ids.into_iter().collect();
            let _ = app.emit(
                "assets-changed",
                serde_json::json!({ "ids": ids, "refresh": refresh }),
            );
        }
    });
}

fn command_error(error: impl Into<anyhow::Error>) -> AppError {
    AppError::from(error.into())
}

mod associations;
mod autostart;
mod external_open;
use external_open::*;
mod clipboard_capture;
mod plugin_host;
mod plugin_runtime;
mod screenshot_capture;
mod sync;
mod tray;
mod shutdown;
mod windows;
mod commands;
use commands::capture::*;
use commands::collector::*;
use commands::annotations::*;
use commands::settings::*;
use commands::assets::*;
use commands::operations::*;
use commands::selection::*;
use commands::files::*;
use commands::library::*;
use commands::tags::*;
use commands::documents::*;
use commands::pdf_bookmarks::*;
use commands::pdf_html::*;
use commands::pdf_readings::*;
use commands::jobs::*;
use commands::collections::*;
use commands::sources::*;
use commands::tabs::*;
/// アプリメニューの「終了」。✕はトレイへ隠すだけなので、こちらで本当に終える。
#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    shutdown::request(&app);
}
mod collector_setup;



use catalog::jobs::{JobInfo, JobManager, JobRequest};
use catalog::linking::{LinkChoice, LinkReview, LinkReviewPage};
use catalog::operations::{OperationPlan, OperationRequest};
use catalog::selection::{MetadataPatch, Selection, SelectionSummary};
use catalog::serial_relink::SerialRelinkPreview;
use catalog::{
    collections::{Collection, CollectionCount},
    search::{Filter, SearchRequest},
    tag_groups::TagGroup,
};
use catalog::{Catalog, Page, SharedCatalog, Source};
use std::sync::Arc;
use tauri::{Manager, State};



use tauri_plugin_opener::OpenerExt;
/// Plugin windows may call `plugin_call` and nothing else of the app.
fn guard_plugins(
    handler: impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static,
) -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    move |invoke| {
        if plugin_runtime::is_plugin_label(invoke.message.webview_ref().label())
            && invoke.message.command() != "plugin_call"
        {
            invoke
                .resolver
                .reject("プラグインはこの操作を呼び出せません");
            return true;
        }
        handler(invoke)
    }
}
fn main() {
    #[cfg(any(debug_assertions, feature = "test-support"))]
    let started_at_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let mut context = tauri::generate_context!();
    // The `devtools` feature is for plugins being developed (see
    // `open_plugin_devtools`); the app's own window keeps them to debug builds.
    // Started by Windows at sign-in (ログイン時に自動的に起動する): wait in the tray.
    let args: Vec<_> = std::env::args_os().collect();
    let hidden = args.iter().any(|arg| arg == autostart::HIDDEN_ARG);
    let pending = OpenQueue::default();
    let external_launch = pending.enqueue(args, &std::env::current_dir().unwrap_or_default());
    for window in &mut context.config_mut().app.windows {
        window.devtools = Some(cfg!(debug_assertions));
        if hidden || external_launch {
            window.visible = false;
        }
    }
    #[cfg(any(debug_assertions, feature = "test-support"))]
    if let Some(data) = std::env::var_os("EAGLECLONE_TEST_DATA_DIR") {
        use std::hash::{DefaultHasher, Hash, Hasher};
        // The single-instance lock is named after the identifier. Each isolated
        // library has its own lock, including when another test is closing.
        let mut hash = DefaultHasher::new();
        data.hash(&mut hash);
        context.config_mut().identifier = format!("local.eagleclone.desktop.test-{:x}", hash.finish());
        for window in &mut context.config_mut().app.windows {
            window.create = false;
            if std::env::var_os("EAGLECLONE_CAPTURE_PERF").is_some() {
                window.width = std::env::var("EAGLECLONE_TEST_WIDTH")
                    .ok()
                    .and_then(|s| s.parse::<f64>().ok())
                    .filter(|n| n.is_finite())
                    .unwrap_or(1920.)
                    .clamp(720., 8192.);
                window.height = std::env::var("EAGLECLONE_TEST_HEIGHT")
                    .ok()
                    .and_then(|s| s.parse::<f64>().ok())
                    .filter(|n| n.is_finite())
                    .unwrap_or(1080.)
                    .clamp(480., 8192.);
            }
        }
    }
    tauri::Builder::default()
        .manage(Arc::new(HtmlExports::default()))
        .manage(pending)
        .manage(ExternalWindows::default())
        .manage(ViewerMoves::default())
        .manage(shutdown::Shutdown::default())
        .manage(tokio::sync::Mutex::new(()))
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            use tauri::Emitter;
            let hidden = args.iter().any(|arg| arg == autostart::HIDDEN_ARG);
            if app.state::<OpenQueue>().enqueue(args.into_iter().map(Into::into), std::path::Path::new(&cwd)) {
                let _ = app.emit_to("main", "external-open-pending", ());
            } else if !hidden {
                tray::show(app);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .register_uri_scheme_protocol("plugin", |context, request| {
            plugin_runtime::serve(context.app_handle(), &request)
        })
        .on_window_event(|window, event| match event {
            // Plugin services run in hidden windows: the main window going away ends the app.
            tauri::WindowEvent::Destroyed => {
                window.state::<Arc<HtmlExports>>().discard_window(window.label());
                window.state::<ViewerMoves>().cancel(window.label());
                let external = crate::sync::lock(&window.state::<ExternalWindows>().0).remove(window.label());
                if let Some(cat) = window.try_state::<SharedCatalog>() {
                    cat.sheet_close_window(window.label());
                    cat.release_reader_window(window.label());
                    if let Some(id) = external {
                        cat.release_external_view(&id, window.label());
                    }
                }
            }
            // ✕ hides the main window to the tray; the tray menu quits.
            tauri::WindowEvent::CloseRequested { api, .. } if window.label() == "main" => tray::on_close(window, api),
            tauri::WindowEvent::CloseRequested { api, .. } => plugin_runtime::on_close(window, api),
            _ => {}
        })
        .register_asynchronous_uri_scheme_protocol("media", |context, request, responder| {
            let cat = context
                .app_handle()
                .state::<SharedCatalog>()
                .inner()
                .clone();
            tauri::async_runtime::spawn(async move {
                let id = request.uri().path().trim_start_matches('/');
                let animate = !request
                    .uri()
                    .query()
                    .unwrap_or("")
                    .split('&')
                    .any(|p| p == "animate=0");
                let page = request.uri().query().unwrap_or("").split('&')
                    .find_map(|p| p.strip_prefix("page="))
                    .map(|p| p.parse::<u32>()).transpose();
                let page = match page {
                    Ok(p) => p.unwrap_or(0),
                    Err(_) => {
                        responder.respond(tauri::http::Response::builder().status(400).body(vec![]).unwrap());
                        return;
                    }
                };
                let range = request
                    .headers()
                    .get("range")
                    .and_then(|h| h.to_str().ok())
                    .map(str::to_owned);
                let origin = request
                    .headers()
                    .get("origin")
                    .and_then(|h| h.to_str().ok())
                    .filter(|s| {
                        [
                            "http://tauri.localhost",
                            "https://tauri.localhost",
                            "http://127.0.0.1:1420",
                        ]
                        .contains(s)
                    })
                    .map(str::to_owned);
                if request.method() == tauri::http::Method::OPTIONS {
                    let mut response = tauri::http::Response::builder()
                        .status(if origin.is_some() { 204 } else { 403 })
                        .header("Allow", "GET, HEAD, OPTIONS")
                        .header("Vary", "Origin");
                    if let Some(origin) = origin {
                        response = response
                            .header("Access-Control-Allow-Origin", origin)
                            .header("Access-Control-Allow-Methods", "GET, HEAD")
                            .header("Access-Control-Allow-Headers", "Range")
                            .header("Access-Control-Max-Age", "600");
                    }
                    responder.respond(response.body(vec![]).unwrap());
                    return;
                }
                if request.method() != tauri::http::Method::GET
                    && request.method() != tauri::http::Method::HEAD
                {
                    responder.respond(
                        tauri::http::Response::builder()
                            .status(405)
                            .header("Allow", "GET, HEAD, OPTIONS")
                            .body(vec![])
                            .unwrap(),
                    );
                    return;
                }
                let original_pdf=request.uri().query().unwrap_or("").split('&').any(|p|p=="pdf=1");
                let compatible_video = request.uri().query().unwrap_or("").split('&').any(|p| p == "compatible=1");
                let head = request.method() == tauri::http::Method::HEAD;
                let result = if original_pdf {
                    cat.read_pdf_request(id, range, head).await
                } else if compatible_video {
                    cat.read_compatible_video_request(id, range, head).await
                } else { cat
                    .read_media_page_request(
                        id,
                        animate,
                        range,
                        request.method() == tauri::http::Method::HEAD,
                        page,
                    )
                    .await };
                let mut response = match result {
                    Ok(media) => {
                        let mut response = tauri::http::Response::builder()
                            .status(media.status)
                            .header("Content-Type", media.content_type)
                            .header("Content-Length", media.content_length.to_string())
                            .header("Accept-Ranges", "bytes")
                            .header(
                                "Access-Control-Expose-Headers",
                                "Content-Range, Content-Length, Accept-Ranges",
                            )
                            .header("Cache-Control", "no-store")
                            .header("X-Content-Type-Options", "nosniff");
                        if let Some(range) = media.content_range {
                            response = response.header("Content-Range", range);
                        }
                        response
                            .body(if request.method() == tauri::http::Method::HEAD {
                                vec![]
                            } else {
                                media.data
                            })
                            .unwrap()
                    }
                    Err(error) => tauri::http::Response::builder()
                        .status(404)
                        .header("Content-Type", "text/plain; charset=utf-8")
                        .header("X-Content-Type-Options", "nosniff")
                        .body(format!("画像を表示できません: {error:#}").into_bytes())
                        .unwrap(),
                };
                if let Some(origin) = origin {
                    response
                        .headers_mut()
                        .insert("Access-Control-Allow-Origin", origin.parse().unwrap());
                }
                responder.respond(response);
                if let Err(error) = cat.maybe_maintain_cache().await {
                    eprintln!("キャッシュ整理: {error:#}");
                }
            });
        })
        .on_page_load(|_webview, _| {
            if _webview.label() != "main" {
                return;
            }
            // WebView2 does not take the keyboard until it is clicked, so keys
            // such as Space did nothing right after start-up.
            let _ = _webview.set_focus();
            #[cfg(any(debug_assertions, feature = "test-support"))]
            if std::env::var_os("EAGLECLONE_CAPTURE_PERF").is_some() {
                let _ = _webview.window().set_focus();
            }
        })
        .setup(move |app| {
            if let Err(error) = tray::setup(app) {
                eprintln!("tray: {error:#}");
            }
            let dir = app.path().app_local_data_dir()?;
            // Keep GUI fixtures separate from a personal library in debug builds.
            #[cfg(any(debug_assertions, feature = "test-support"))]
            let dir = std::env::var_os("EAGLECLONE_TEST_DATA_DIR")
                .map(std::path::PathBuf::from)
                .unwrap_or(dir);
            let (cat, jobs, watcher) = tauri::async_runtime::block_on(async {
                let cat = Arc::new(Catalog::open(&dir).await?);
                // Browser captures move out of Downloads into ピクチャ\EagleClone
                // (beside the library for isolated test runs) unless the user
                // chose another folder.
                if cat.collector_folder().await?.is_none() {
                    // Release builds must not contain the test override's name.
                    #[cfg(any(debug_assertions, feature = "test-support"))]
                    let isolated = std::env::var_os("EAGLECLONE_TEST_DATA_DIR").is_some();
                    #[cfg(not(any(debug_assertions, feature = "test-support")))]
                    let isolated = false;
                    let default = if isolated {
                        dir.parent().unwrap_or(&dir).join("Collected")
                    } else {
                        app.path().picture_dir()?.join("EagleClone")
                    };
                    if let Err(error) = cat.set_collector_folder(&default.to_string_lossy()).await {
                        eprintln!("collector folder: {error:#}");
                    }
                }
                let jobs = JobManager::new(cat.clone());
                let watcher = catalog::watch::start(jobs.clone())?;
                Ok::<_, anyhow::Error>((cat, jobs, watcher))
            })?;
            bridge_job_events(app.handle(), &cat, &jobs);
            app.asset_protocol_scope()
                .allow_directory(&cat.cache, true)?;
            std::fs::create_dir_all(cat.directory.join("capture-previews"))?;
            app.asset_protocol_scope().allow_directory(cat.directory.join("capture-previews"), true)?;
            let receiver=cat.clone();
            let collector_jobs=jobs.clone();
            let collector_app=app.handle().clone();
            tauri::async_runtime::spawn(async move {
                match receiver.recover_captures().await {
                    Ok(report) => {
                        for warning in report.warnings { collector_jobs.warning(warning); }
                        if !report.paths.is_empty() {
                            use tauri::Emitter;
                            let _ = collector_app.emit("collector-updated", ());
                            if let Err(error) = collector_jobs.submit(JobRequest::Changes { paths: report.paths }) { collector_jobs.warning(format!("収集画像の生成: {error}")); }
                        }
                    }
                    Err(error) => collector_jobs.warning(format!("収集の復旧: {error:#}")),
                }
                let mut timer=tokio::time::interval(std::time::Duration::from_secs(1));
                loop {
                    timer.tick().await;
                    match receiver.process_collector().await {
                        Ok(batch)=>{
                            for warning in batch.warnings {collector_jobs.warning(warning);}
                            if !batch.paths.is_empty() {
                                use tauri::Emitter;
                                let _=collector_app.emit("collector-updated",batch.paths.len());
                                if let Err(error)=collector_jobs.submit(JobRequest::Changes {paths:batch.paths}) {
                                    collector_jobs.warning(format!("ブラウザー収集は登録済みです。サムネイルは再走査で更新してください: {error}"));
                                }
                            }
                        },
                        Err(error)=>collector_jobs.warning(format!("ブラウザーからの受信: {error:#}")),
                    }
                }
            });
            app.manage(plugin_runtime::Runtime::new(&dir));
            app.manage(plugin_host::load(&dir, &cat)?);
            let association_catalog = cat.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(error) = associations::apply("refresh", &association_catalog).await {
                    eprintln!("アプリの候補登録: {error:#}");
                }
            });
            app.manage(cat);
            app.manage(Arc::new(catalog::file_clipboard::PdfClipboard::default()));
            app.manage(jobs);
            app.manage(watcher);
            #[cfg(any(debug_assertions, feature = "test-support"))]
            if std::env::var_os("EAGLECLONE_TEST_DATA_DIR").is_some() {
                for window in app.config().app.windows.clone() {
                    let mut builder = tauri::WebviewWindowBuilder::from_config(app, &window)?
                        .data_directory(dir.join("webview"));
                    *app.state::<plugin_runtime::SharedRuntime>().webview_data.lock().unwrap() =
                        Some(dir.join("webview"));
                    if std::env::var_os("EAGLECLONE_CAPTURE_PERF").is_some() {
                        builder = builder.initialization_script(format!(
                            "window.__EAGLE_START_MS={started_at_ms};\n{}",
                            include_str!("perf-init.js")
                        ));
                    }
                    builder.build()?;
                }
            }
            // Zoom and ✕ behaviour from 環境設定, once the main window exists.
            let shared = app.state::<SharedCatalog>().inner().clone();
            match tauri::async_runtime::block_on(shared.settings()) {
                Ok(settings) => apply_settings(app.handle(), &settings),
                Err(error) => eprintln!("settings: {error:#}"),
            }
            // Services start once the main window exists.
            plugin_runtime::sync_pages(app.handle());
            Ok(())
        })
        .invoke_handler(guard_plugins(tauri::generate_handler![
            quit_app,
            shutdown::confirm_exit_save,
            take_external_opens,
            get_viewer_asset,
            reopen_external,
            release_external_view,
            load_tabs,
            save_tabs,
            freeze_tab_selection,
            discard_tab_selection,
            tab_selection_members,
            tab_asset_index,
            tab_file_location,
            resolve_reader_selection,
            count_new_reader_selection,
            resolve_reader_selection_page,
            count_new_dropped_reader_files,
            reader_file_identity,
            reader_identity_matches,
            open_dropped_reader_file,
            restore_reader_file,
            remember_reader_file,
            retain_reader_file,
            release_reader_file,
            open_reader_default,
            reader_audio_artwork,
            move_reader_to_window,
            ack_reader_window_move,
            forget_external,
            import_external,
            external_file_action,
            associations::set_file_associations,
            associations::open_default_apps,
            prepare_clipboard_capture,
            prepare_screen_capture,
            discard_screen_capture,
            save_screen_capture,
            pending_capture_records,
            retry_capture_record,
            forget_capture_record,
            choose_capture_destination,
            discard_clipboard_capture,
            save_clipboard_capture,
            copy_pdf_image,
            save_pdf_image,
            begin_pdf_html_export,
            append_pdf_html,
            append_pdf_html_image,
            reserve_pdf_html_page,
            write_pdf_html_page,
            finish_pdf_html_export,
            reveal_pdf_image,
            recover_capture_imports,
            annotation_layers,
            collector_entries,
            collector_folder,
            set_collector_folder,
            retry_collector,
            discard_collector,
            open_collector_page,
            setup_browser_collector,
            annotation_layer,
            save_annotation_layer,
            delete_annotation_layer,
            pdf_reading_source,
            pdf_reading_dictionary,
            save_pdf_reading_dictionary,
            analyse_pdf_readings,
            pdf_bookmarks,
            add_pdf_bookmark,
            rename_pdf_bookmark,
            delete_pdf_bookmark,
            get_preferences,
            ui_state,
            save_ui_state,
            get_settings,
            save_settings,
            clear_preferences,
            save_preferences,
            query_assets,
            search_assets,
            thumbnail_updates,
            collections,
            collection_counts,
            count_assets,
            asset_collections,
            save_collection,
            rename_collection,
            assign_collection,
            delete_collection,
            find_duplicates,
            sources,
            register_sources,
            source_removal,
            remove_source,
            rescan,
            update_metadata,
            list_jobs,
            cancel_job,
            reveal_job_failure,
            retry_job,
            prioritize_assets,
            retry_asset_thumbnail,
            recent_duplicates,
            duplicate_page,
            get_asset,
            open_viewer_window,
            asset_palette,
            plan_operation,
            execute_operation,
            cancel_operation,
            pending_operations,
            preview_info,
            open_asset,
            mark_used,
            tag_groups,
            save_tag_group,
            delete_tag_group,
            assign_tag_group,
            reorder_tag_groups,
            tag_favorites,
            set_tag_favorite,
            plugin_host::list_plugins,
            plugin_host::set_plugin_enabled,
            plugin_host::set_plugin_pinned,
            plugin_host::install_plugin,
            plugin_host::remove_plugin,
            plugin_host::add_dev_plugin,
            plugin_host::reload_plugins,
            plugin_host::create_plugin_template,
            plugin_runtime::run_plugin,
            plugin_runtime::set_plugin_selection,
            plugin_runtime::set_plugin_location,
            plugin_runtime::plugin_library_changed,
            plugin_runtime::plugin_logs,
            plugin_runtime::open_plugin_devtools,
            plugin_runtime::plugin_call,
            open_link,
            read_text_file,
            write_text_file,
            list_document_backups,
            restore_document_backup,
            resolve_document_refs,
            sheet_open,
            sheet_cells,
            sheet_set,
            sheet_restructure,
            sheet_save,
            sheet_close,
            cache_stats,
            clear_cache,
            selection_summary,
            selection_formats,
            selection_info,
            selection_format_ids,
            selection_viewer_ids,
            set_selection_tag,
            selection_preview,
            update_selection,
            rate_selection,
            undo_rating,
            trash_selection,
            restore_selection,
            purge_selection,
            empty_trash,
            rename_tag,
            delete_tag,
            assign_selection,
            leave_inbox,
            list_folders,
            navigation_folders,
            create_subfolder,
            rename_folder,
            selection_paths,
            write_file_clipboard,
            read_file_clipboard,
            file_clipboard_sequence,
            begin_pdf_copy,
            copy_pdf_text_if_current,
            clear_file_cut,
            undo_file_paste,
            paste_registered_files,
            start_file_drag,
            open_folder,
            font_info,
            audio_info,
            audio_waveform,
            list_tags,
            related_tags,
            freeze_range,
            link_review_count,
            link_reviews,
            resolve_link_review,
            serial_relink_available,
            serial_relink_preview,
            apply_serial_relinks
        ]))
        .build(context)
        .expect("アプリを起動できません")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                if !app.state::<shutdown::Shutdown>().allowed.load(std::sync::atomic::Ordering::Acquire) {
                    api.prevent_exit();
                    shutdown::request(app);
                }
            }
        });
}
