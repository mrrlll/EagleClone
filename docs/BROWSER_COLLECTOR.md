# ブラウザー収集

Chrome／EdgeのManifest V3拡張と、WindowsのNative Messagingホストで画像を収集します。ブラウザーが画像を新規保存し、EagleCloneは保存先を参照します。以後のタグ・メモ・分類・表示名は通常の参照画像と同じです。

## 導入

1. プロジェクトで`pnpm install --frozen-lockfile`、`pnpm build:desktop`を実行します。
2. `target/release/eagleclone.exe`を起動し、左下の「ブラウザー収集」→「Chrome／Edgeとの連携を設定」を選びます。隣に`eagleclone-collector-host.exe`と`browser-extension`フォルダが必要です。
3. Chromeの`chrome://extensions`またはEdgeの`edge://extensions`で開発者モードを有効にし、「パッケージ化されていない拡張機能を読み込む」で表示された`browser-extension`フォルダを指定します。このブラウザーでの導入操作は利用者が行います。
4. 拡張の「EagleCloneへ画像を収集」を開き、送信可能の表示を確認します。

連携設定は現在のユーザーのHKCUに、ホスト名`local.eagleclone.collector`のChrome／Edge登録を作ります。管理者権限は不要です。設定前の値はLocalAppDataの`local.eagleclone.desktop/browser-collector/registry-before.json`に保存し、「連携の登録を元に戻す」で復元します。外部で登録が変更された場合は上書き復元を拒否します。拡張自体の解除はブラウザーの拡張機能画面から行います。

ビルド先や保存場所を変えた場合は、移動先のアプリで連携を設定し直してください。exeだけをコピーすると連携用のファイルが不足します。

## 収集する

- 画像を右クリックして「画像をEagleCloneへ送る」を選びます。
- 拡張の入力欄へ画像のHTTP/HTTPS URLを入れて保存します。
- 拡張の「ページ内の画像を選ぶ」から必要な画像を選びます。取得するのは最大500件の`img`要素で、CSS背景は含みません。
- 「表示中のページをキャプチャ」でブラウザーに表示中の範囲をPNGにします。ページ全体をスクロールして連結する機能ではありません。

通常の保存先はブラウザーのダウンロード先の`EagleClone`フォルダです。固有ID付きのファイル名にして、同名の場合も上書きしません。「保存のたびに場所を選ぶ」を有効にするとブラウザーの保存画面を使います。表示名は固有ID部分を除いた名前になります。

保存はブラウザーのダウンロード機能で行い、Cookieもブラウザーに任せます。HTTP/HTTPSのほか、対応画像のdata URLと、操作権限を得たページのblob画像に対応します。data URLは40MiB以内、blob取得は20MiB以内です。ローカルの`file:`画像はアプリへ直接参照登録してください。特殊な認証・参照元制限のあるサイトすべてで保存できることは保証していません。

## 受信と復旧

アプリ停止中も、ホストはLocalAppDataの受信キューへ記録します。次回起動後に最大32件ずつ参照登録し、通常の生成ジョブへサムネイルを依頼します。原本をアプリ管理フォルダへ追加コピーしません。

受信待ちは最大512件、拡張で未送信の記録は最大64件です。上限に達した場合は取り込みや失敗内容を確認してから再送してください。受信IDで重複を防ぎ、プロセス間ロックで件数確認と受信記録の公開をまとめます。受信ファイルは同期後に公開し、途中の内容を取り込みません。

収集後に保存ファイルが置き換わった場合は、自動取り込みせずエラーを履歴に残します。内容を確認して「現在のファイルで再試行」を選べます。「受信記録を破棄」は記録だけを消し、保存された画像は残します。破棄途中で終了した場合は次回に処理を完了します。

拡張側で送信が失敗した場合、保存済みファイルを再送できます。ブラウザーを再起動した場合も未完了の保存を照合します。検証済み保存先を記録した後なら、ダウンロード履歴を消した場合も再送できます。元ファイルを削除した場合は画像を選び直してください。

右パネルの「収集元の履歴」と「ブラウザー収集」に、元ページ・画像URL・ページ名・収集時の保存先を表示します。「元ページを開く」は利用者の操作時だけ既定ブラウザーを開きます。原本を改名・再リンクしても、収集時の保存先は履歴として残ります。

## 検証範囲

Edge 157の隔離プロファイルと生成画像で、Cookie付きの画像URL保存、実際のNative Messaging、停止中の受信、重複送信、起動後のサムネイル・履歴表示、保存バイトの不変を確認しました。個人のブラウザープロファイルと画像は使用していません。

右クリック経由の試験は、Windows操作ツールが現在のブラウザーURLを判定できず中止しました。Chromeの実操作、右クリック送信、ページ内画像選択、ページ撮影、保存先ダイアログ、各サイト固有の制約は未検証です。APIのモック試験をこれらの代わりにはしません。

自動試験は`pnpm test:extension`、`cargo test --locked -p catalog --test collector`、`pnpm test:collector:e2e`です。E2Eには同じバージョンのEdge WebDriver、tauri-driver、隔離設定が有効な試験用アプリとデバッグ版ホストが必要です。試験中だけ専用ホスト登録へ差し替え、終了時に元へ戻します。通常版アプリは`EAGLECLONE_TEST_DATA_DIR`を無視するので、隔離試験に使わないでください。

デバッグ版で試す例です。既定のアプリは`target/debug/eagleclone.exe`、Edge WebDriverは`target/webdriver/msedgedriver.exe`を使います。別の試験用アプリを指定する場合は`EAGLECLONE_E2E_BINARY`を設定し、debugまたは`test-support`有効のビルドにしてください。

```powershell
cargo build --locked -p eagleclone-collector-host
pnpm build:extension
node scripts/package-collector.mjs
pnpm tauri build --debug --no-bundle
pnpm test:collector:host
pnpm test:collector:e2e
```

ホストだけの通信試験はブラウザーやレジストリ登録を使いません。許可Origin、不正フレーム、状態確認での無書込を調べます。通常版ホストの検証では`EAGLECLONE_HOST_BINARY`にそのexe、`EAGLECLONE_HOST_EXPECT_PRODUCTION=1`を指定します。
