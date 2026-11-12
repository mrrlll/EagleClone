# RustとUI間のエラー

`pnpm typegen`は共有モデルに加え、`src-tauri/src/main.rs`の登録済みコマンドをRustの構文として読み取り、コマンド名・引数・戻り値・エラーの対応表を`src/generated/Commands.ts`へ生成します。`generate_handler!`への登録と`tauri::command`が一致する関数だけが対象です。State/AppHandle/Windowなどの注入引数はUIへ公開しません。

UIの`invoke`は生成した対応表を使い、呼び出すコマンド名から必要な引数と戻り値を決めます。RustのOption引数は省略またはnullを受け付け、通常の引数名はTauriに合わせてcamelCaseにします。コマンドを変更した後は`pnpm typegen`を実行してから`pnpm check`/`pnpm build`で確認します。通常の`pnpm build:desktop`も先頭で型生成を行います。

対応していないRust型・未出力の共有モデル・未定義のコマンドを見つけると生成を止めます。戻り値を手書きのジェネリックで上書きするUI呼び出しは使用しません。`src/ipc.contract.ts`には、未登録コマンド・必須IDの欠落・引数型/戻り値型の不一致がコンパイルで拒否される例を置いています。この関数はアプリから呼び出しません。

Tauriコマンドの失敗は`catalog::error::AppError`を返します。`code`は処理上の分類、`message`は画面へ表示する理由、`retryable`は再試行が成功する可能性を表します。`retryable`は自動実行の許可ではありません。

`pnpm typegen`で`AppError`と`ErrorCode`をRustから`src/generated`へ生成します。エラー型はTauriに依存せず、検索・ファイル管理などのカタログ処理からも使用できます。

UIから独自コマンドを呼ぶときは`src/ipc.ts`の`invoke`を使います。返されたエラーは`NativeError`となり、`code`と`retryable`を保持します。既存のアラートで`String(error)`を使う場合も、`[object Object]`ではなく`message`を表示します。Tauri基盤の文字列エラーと通常のJavaScript Errorも読める形で保持します。

コードは`not_found`、`permission_denied`、`already_exists`、`busy`、`invalid_input`、`unsupported`、`resource_limit`、`corrupt_data`、`cancelled`、`conflict`、`operation_failed`です。IO/SQLite/画像デコーダーの型と、明示したドメインエラーから分類します。日本語メッセージの部分一致では分類しません。未分類の失敗は`operation_failed`として元の理由を残します。

原本操作は既存の処理予定と確認画面を通します。ファイル使用中などの失敗が返っても、UIの通信層から移動・削除・改名を自動再送しません。実アプリ試験の生IPCブリッジでも、エラーを表示するときは`error.message`を読み取ります。

通常版の生成には`pnpm build:desktop`を使用します。最後に、`dist/index.html`が参照するJS/CSSのファイル名が実行ファイルに埋め込まれているかを確認します。UIとRustのビルドを独立して並行実行すると、異なる契約のUIが残ることがあるため、この確認で古いUIを含む成果物を検出します。
