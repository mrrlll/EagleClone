# 計画との照合

2026-11-10。対象は提示された①〜④の初期版と、⑤に列挙された拡張機能。後からの「検証はほどほどに」「機能とUIを優先」の指示に合わせ、既存の検証記録を保持し、変更専用試験・現行Windowsアプリの短い操作確認・ビルドで確認した。未実施の実機条件は末尾に分ける。

## 実装と根拠

| 計画の項目 | 現在の実装・確認先 |
|---|---|
| Tauri 2 / React / TypeScript strict / Vite | `src-tauri/Cargo.toml`、`package.json`、`tsconfig.json`、`Cargo.lock`、`pnpm-lock.yaml`。通常Windows版のビルド成功。 |
| Tailwind / Radix / Zustand / Query / Virtual / dnd-kit | `src/style.css`、`src/store.ts`、`src/grid/AssetCanvas.tsx`、`src/explorer/Dragging.tsx`と各ダイアログ。依存はロックファイルへ固定。 |
| UI・管理ロジック・Windows操作の分離 | Tauri依存のない`crates/catalog`、薄い`src-tauri/src/main.rs`のコマンド、Windows用のcapture/storage/operations処理。 |
| 日本語・ダーク・3ペイン・幅変更 | `src/app/App.tsx`、`src/sidebar/`、`src/toolbar/`、`src/inspector/`、`src/library-theme.css`、`src/ui/ColumnResizer.tsx`。`verification/current-library.png`は現行WebView2アプリの画面。 |
| グリッド・リスト・サイズ・並べ替え | `src/grid/AssetCanvas.tsx`、`src/grid/AssetTile.tsx`、`src/store.ts`。既存実アプリ試験と現行のタイル表示確認。 |
| 複数・範囲・全選択・一括編集 | `selection.rs`、`src/explorer/selectionState.ts`、`src/dialogs/BulkEdit.tsx`。全選択は条件/除外ID、範囲はサーバーで確定し、全詳細をUIへ送らない。 |
| 256件取得・表示範囲だけ描画 | `search.rs`、`src/grid/AssetCanvas.tsx`。原本操作の予定も`operations.rs`で先頭256件と総数を返す。重複は`DuplicatePage`/`DuplicateResults.tsx`。 |
| JPEG/PNG/WebP/GIF/BMP/TIFF/SVG | `media.rs`、`preview.rs`。EXIF回転、GIF/WebPの再生・静止、SVGのラスター化。`tests/preview_cache.rs`と既存実アプリ記録。 |
| プレビュー・拡大・パン・画像送り・外部起動 | `src/viewer/Preview.tsx`、`preview.rs`、`open_asset`。現行アプリで重複一覧から詳細を開き、画像描画と拡大を確認。 |
| 表示名・タグ・評価・メモ | `lib.rs`、`selection.rs`、`src/inspector/MetadataEditor.tsx`。現行アプリで日本語タグ/メモ、星評価、再起動後の保持を確認。 |
| フォルダ再帰監視・個別登録・再走査 | `watch.rs`、`jobs.rs`、`sources.rs`。起動時/手動/通知異常時の再走査、ジャンクション/シンボリックリンクの除外。`tests/sources.rs`に専用の試験。 |
| 原本参照・単一ライブラリ・DBとキャッシュ分離 | LocalAppDataのカタログとthumbnails。`Catalog::open`とTauri setup。通常の登録・整理は原本をコピーせず、EXIF/隣接メタデータへ書き込まない。 |
| ID・パス・ボリューム・Windows File ID | `storage.rs`、`tracking.rs`、`recovery.rs`、`sources.rs`。NTFS上の外部改名/移動の既存試験記録。別ボリューム等で確定できない対応はリンク切れとして保持。 |
| 同一パスの置換と画像更新 | 同じ項目のメタデータを保持して再索引。プレビューの版番号にFile IDも含める。`test-preview-file-id.log`は同じパス/容量/更新時刻で置換後の描画更新を確認。 |
| 不明確な引き継ぎ・再リンク | `linking.rs`、`src/explorer/LinkReviews.tsx`、`operations.rs`。ユーザー指定どおり確認画面で引き継ぎ先を選び、タグ/メモ/所属を保持。 |
| 階層・複数所属・スマートコレクション | `collections.rs`、`search.rs`、`CollectionEditor.tsx`、`AssetCollections.tsx`。現行アプリで作成/階層/所属/名前変更を確認。専用試験で削除時の原本・メタデータ保持も確認。 |
| 日本語検索・形式/寸法/比率/評価/日付/容量/所属 | `search.rs`、FTS5 trigram、NFKC検索用索引。1〜2文字は部分一致へ切替。原表記は保持。現行アプリでメモの日本語1文字検索を確認。 |
| AND/OR条件の保存・色検索 | `Filter`、`FilterEditor.tsx`、`colors.rs`。縮小画像の代表色とLab色差。`tests/search.rs`と性能記録。 |
| SHA-256重複・利用者による削除選択 | `duplicates.rs`、`jobs.rs`、`DuplicateResults.tsx`。サイズで候補を絞り、計算前後/公開前の変更確認、キャンセル、結果の再表示。現行アプリと専用2試験。 |
| ジョブの制限・優先・進捗・キャンセル・再試行 | `jobs.rs`、`render_queue.rs`、`src/app/Jobs.tsx`。画像生成は全体2件、照合は1件。表示対象/変更対象を優先。 |
| 5GiB LRU・再生成・表示権限 | `cache.rs`、`preview.rs`、`CacheSettings.tsx`。Tauriのasset表示はアプリのキャッシュ/撮影プレビュー、原寸表示は登録済みIDのmedia要求に限定。 |
| 外部/内部D&Dの分離 | ネイティブ`onDragDropEvent`と`dragDropEnabled`、内部はPointer/Keyboardセンサー。実フォルダへの移動は処理予定/確認画面へ渡す。 |
| 原本の改名/移動/ごみ箱・結果確認・復旧 | `operations.rs`、`src/dialogs/Operations.tsx`。処理予定をDBへ保存し、再開時にFile ID/内容と照合。別ドライブはコピーのSHA-256確認後に削除し、既存ファイルは上書きしない。`tests/operations.rs`等の既存記録。 |
| WAL・マイグレーション・整合バックアップ7世代 | `lib.rs`、`storage.rs`。WAL/FULL、変更前バックアップ、VACUUM INTO/quick_check/完全版公開後のローテーション。起動中も毎時日付を確認して日次バックアップを継続。 |
| Rustから要求・結果・エラーを共有 | `examples/export_types.rs`とsynによる登録コマンド解析、`src/generated/Commands.ts`、`src/ipc.ts`。59コマンドの対応を生成し、不正な呼び出しをコンパイルで拒否。 |
| ⑤ 可変比率タイル | `src/grid/masonry.ts`、`src/grid/AssetCanvas.tsx`。現行アプリで確認。 |
| ⑤ 動画 | `video.rs`、media Rangeプロトコル、`Preview.tsx`。MP4/WebMの再生/シークの既存実アプリ記録。ffmpeg/ffprobeは外部依存。 |
| ⑤ Chrome/Edge収集拡張 | `browser-extension`、`crates/collector-host`、`collector.rs`。MV3/Native Messaging、ブラウザー保存先を参照登録、元URL、停止中の受信/復旧。Edgeの隔離プロファイルによる既存実ブラウザー記録。 |
| ⑤ クリップボード・撮影 | `capture.rs`、`screenshot.rs`、Tauriのcapture処理、各UI。PNG/DIB/DIBV5、範囲指定、保存/復旧。生成試料と専用アダプターの記録。 |
| ⑤ 多形式プレビュー | `formats.rs`。ICO、PSD合成画像、AVIF、PDF.jsによるPDF専用ビューアー（連続表示・文字選択・検索）。一覧サムネイルはWindows標準API。PSD/AVIFはffmpeg/ffprobeが必要。 |
| ⑤ 画像注釈 | `annotations.rs`、`src/viewer/Annotations.tsx`。矩形/手描き/文字、レイヤー、版管理、undo/redo、元画像変更の位置確認。既存専用/実アプリ記録。 |

## 今回の確認

`verification/current-ui.json`はモックを使わない現行Windowsアプリの1フロー。26件の生成SVG/PDFを用い、登録/閲覧、評価/日本語タグ/メモ、コレクション作成/所属/階層/改名、重複結果/再表示、PDF.jsの連続ページ表示/文字選択/検索/ページ移動、選択の8回切り替えと3件への一括評価/タグ適用、再起動後の設定/メモ、日本語1文字検索と原本バイト不変を確認した。個人のライブラリ/クリップボード/デスクトップは使用していない。

インスペクター全体の選択内容を一つのDOM領域で置き換え、前の編集欄が残らない構造に変更した。複数選択時はサムネイル一覧と選択件数を表示し、評価/タグをその選択全体に適用する。PDFは原本をPDF.jsへ範囲読み込みし、文字層を持つ専用ビューアーで表示する。今回の確認は対象機能を中心とした1フローで、性能や全試験の再実行は行っていない。

専用試験の結果と成果物のハッシュは`../IMPLEMENTATION_STATUS.md`と`verification/collector-release.json`、性能の測定値・基準PC・制限は`../PERFORMANCE.md`を参照。既存の生成済みPNG10万件の実アプリ測定は初期一覧1.613秒、スクロールp95 16.8ms、通常時検索の色242.6ms/1文字99.2ms、採取時メモリ約580MiB。今回、これを実写真全般や現行UIの再測定結果として言い換えてはいない。

## 追加の実機確認と制限

- Windows 11、ExplorerからのネイティブD&D、OSのIME変換、実クリップボード/ネイティブ保存画面、実デスクトップ/複数DPIの撮影、別物理ドライブでの操作/強制終了の組み合わせは、現環境で全てを実機確認したものではない。24時間以上の連続稼働による日付切替も実時間では待っていない。
- Chromeの実ブラウザー、拡張の右クリック/ページ選択/ページ撮影、未対応コーデックの動画は追加確認が残る。自動トランスコードは実装していない。
- 実写真/混在比率10万件、長時間のメモリピーク、初回生成と閲覧の同時負荷は未測定条件がある。登録中の色検索311.6msや別合成DB366.7msの未達を一般に解消したとは扱わない。
- PDF注釈保存/OCR、PSDのレイヤー編集、HDRの撮影色再現は対応範囲外。
- 当初から対象外のEagle互換、外付け/NAS、クラウド同期、共同編集、一般配布/自動更新は追加していない。独自機能と外部プラグイン実行基盤は、内容を決めてから追加する計画のまま。
