# EagleClone の作業メモ（Claude 向け）

Eagle を手本にした、Windows 用の参照型画像カタログ。Tauri 2 + React + Rust（`crates/catalog`）。
機能の説明と起動・試験の手順は README.md に、これまでの実装と検証の記録は IMPLEMENTATION_STATUS.md にある。
作業を始める前に、IMPLEMENTATION_STATUS.md の先頭のいくつかの節を読んで、直近の流れをつかむこと。

## やりとり

- 利用者への返答は日本語で書く（wrap_up の要約と質問も含む）。コード、識別子、パスはそのまま書く。
- コミットは頼まれたときだけ行う。メッセージは日本語で、「背景」の節を書く。push も頼まれたときだけ行う。
- 利用者が起動したアプリ（`target/release/eagleclone.exe` など）は止めない。

## 道具（ユーザー全体の設定より、ここを優先する）

- パッケージマネージャーは pnpm（`packageManager` で固定）。Bun は使わない。
- 整形は Prettier。Biome と ESLint は使わない。
  - 整形は、自分が変えたファイルだけにかける。もともと整っていないファイル（`src/explorer/Subfolders.tsx`、`src/library-theme.css` など）は、ファイル全体を整形しない。
- Rust のビルドとテストには `--locked` を付ける。

## ビルド

通常は `pnpm build:desktop`（リリース版）と `pnpm tauri build --debug --no-bundle`（デバッグ版）を使う。

- Windows 向けの配布用インストーラーは `pnpm build:installer` で作る。検証済みのリリースビルドを Tauri で NSIS にまとめる。Windows x64 の出力は `target/release/bundle/nsis/EagleClone_<版>_x64-setup.exe`。初回は Tauri が NSIS ツールを取得するためインターネット接続が必要。
- 版を上げて公開する手順（詳しくは README の「リリースの手順」）。版の番号（minor か patch か）は、リリースする人が決める。
  1. ブランチで `pnpm release:version <patch|minor|major|x.y.z>` を実行し、CHANGELOG.md を見直して PR を作る。版は手で書き換えない。
  2. PR をマージする。
  3. 最新の main で `pnpm build:installer`。
  4. `pnpm release:publish --dry-run` で確かめてから `pnpm release:publish`（タグを push し、GitHub の Release を作る。頼まれたときだけ実行する）。
- 利用者に関係する変更の PR では、CHANGELOG.md の「未リリース」に 1 行足す（機能追加・改善・不具合の修正・内部の整理に分け、PR 番号を添える）。
- 版を書く場所を増やしたら、`scripts/release/version.mjs` の一覧に足す。
- `packageManager` は、手元の pnpm と同じ版（`pnpm@12.18.0`）にしておく。版が違うと pnpm が指定の版へ切り替える。そのとき Windows では `%LOCALAPPDATA%\pnpm\package-manager-store\v11\tmp\engine-locks\package-manager-env.lock` が残り、2回目からの pnpm と Tauri CLI（「Looking up installed tauri packages」の段階）が何も出さずに止まった（2026-11-16 に確認）。
  - 止まったら、まず版が揃っているかを確かめる。揃えたうえで、そのロックのフォルダ（空）を消す。消すのは、pnpm が動いていないことを確かめてからにする。
- pnpm を使えないときは、同じ内容を直接実行する。

```bash
node scripts/prepare-pdf-assets.mjs
node node_modules/typescript/bin/tsc
node node_modules/vite/bin/vite.js build
# デバッグ版（実アプリ試験はこれを使う）。画面は組み込まれるので、画面を変えたら先に vite build する
cargo build --locked -p eagleclone --features tauri/custom-protocol
# リリース版（pnpm build:desktop と同じ内容）
node node_modules/typescript/bin/tsc --project browser-extension/tsconfig.json
node node_modules/vite/bin/vite.js build --config browser-extension/vite.config.ts
cargo build --release --locked -p eagleclone-collector-host
node scripts/package-collector.mjs
cargo build --release --locked -p eagleclone --features tauri/custom-protocol
node scripts/verify-desktop-assets.mjs
```

- 型生成：`cargo run --locked -p catalog --example export_types`。`src/generated/` が変わる。
  - 改行コードだけが変わったファイルは、`git diff --ignore-cr-at-eol` で中身の差がないことを確かめてから `git checkout` で戻す。
  - Tauri コマンドを足したら、型生成を実行して `src/generated/Commands.ts` に入ったことを確かめる。
- アイコンを差し替えても、Tauri のビルドスクリプトは `src-tauri/tauri.conf.json` が変わらないと動き直さない。差し替えたら、そのファイルの更新日時を変えてからビルドする。
- リリース版の exe が起動中だと上書きできない。ビルドする前に動いていないか確かめる。

## 試験

試験は、変えた部分に関係するものと型チェックだけを回す。全部を回すのは、頼まれたときか、検索・保存形式・App.tsx 全体のような共通の土台を変えたときだけにし、その理由を一行で書く。

- 型：`node node_modules/typescript/bin/tsc --noEmit -p .`
- 画面の単体試験：`node node_modules/vitest/vitest.mjs run <フォルダ>`
- Rust：`cargo test --locked -p catalog <モジュール名>`
- 実アプリ試験：`node tests/<名前>.e2e.mjs`
  - デバッグ版の `target/debug/eagleclone.exe` と、tauri-driver（`cargo install tauri-driver --locked`）と、`target/webdriver/msedgedriver.exe` が要る。`target/` は Git に入らないので、新しい環境ではドライバーを置き直す（README の「Windowsの実アプリ試験」）。試験は `EDGE_DRIVER` を読まず、この場所だけを見る。
  - ドライバーの置き直し（ダウンロードの前に、ファイル名・取得元・大きさを利用者に伝える）:
    1. WebView2 の版を読む：`(Get-ItemProperty 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}').pv`
    2. 同じ版を Microsoft 公式から取る：`https://msedgedriver.microsoft.com/<版>/edgedriver_win64.zip`。展開は scratchpad の空のフォルダで行う。
    3. 中の `msedgedriver.exe` を `target/webdriver/` に置き、`--version` が WebView2 の版と一致するかを確かめる。
    - WebView2 が更新されて版がずれると、試験がセッションを作れずに失敗する。そのときも同じ手順で置き直す。
  - 結果は `target/<名前>-*/report.json` に出る。失敗したら同じフォルダの `failure.png` を見る。
  - 作業フォルダは `tests/support/run-folder.mjs` の `runFolder("<名前>-")` で作る。同じ名前の前回のフォルダを消してから作るので、試験ごとに最新の1回分だけが残る。新しい試験も `mkdtemp` を直接使わず、ほかの試験と重ならない名前を付ける。
  - `EAGLECLONE_TEST_DATA_DIR` を付けて起動したデバッグ版は、隔離されたライブラリと別の識別子（`local.eagleclone.desktop.test`）を使う。利用者のアプリがトレイに常駐していても試験できる。
  - 新しい試験は `tests/support/app.mjs` の `withApp` を使う。最後に、生成した原本が変わっていないことを確かめるので、名前の変更や移動をした試験は最後に元へ戻す。

### WebdriverIO で気をつけること

- 日本語を含む属性値は引用符で囲む：`select[aria-label="ズームレベル"]`。
- `button[role=tab]*=文字` のような「属性＋部分一致」は使えない。XPath（`.//button[@role="tab"][contains(., "文字")]`）にする。
- `.svg` などの拡張子を含むセレクターは、ファイルパスと間違えられる。テキストは `getText()` で比べる。
- `setValue` は React の入力欄を空にしない。クリック → Ctrl+A → Backspace → `addValue` で入れる。
- ≡ メニュー（`.app-menu`）は閉じていても DOM に残っていて、`role="menu"` を持つ。右クリックメニューは `.catalog-context-menu` で指す。
- 保存が非同期の操作は、`assert` ですぐ確かめず、`waitUntil` で待つ。

## 仕組みの要点

- 原本は動かさずに参照し、メタデータとサムネイルを LocalAppData に置く。ファイルとフォルダはファイルIDで追う。外部で名前の変更や移動があっても、変更ジョブ（`JobRequest::Changes`）が追いかける。アプリ内のフォルダ名の変更も、このジョブで追わせている。
- 実ファイルの名前の変更・移動・ごみ箱は、操作の記録（`plan_operation` → `execute_operation`）を通す。
- 設定は `ui_state["settings"]`（`AppSettings`）。フォルダごとの見た目、カバー、サブフォルダ表示は、パスをキーにして localStorage に置いている。
- Windows 専用（レジストリ、ファイルID、PowerShell、WebView2）。Linux ではアプリのビルドも実アプリ試験もできない。
- PowerShell 5 のスクリプトに `\\?\` で始まるパスを渡さない（`Join-Path` が失敗する）。
- 秘密の値（Eagle の API トークンなど）を記録したり、コミットしたりしない。
