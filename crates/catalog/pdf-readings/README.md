# PDF の読みのローカル辞書

- [Vibrato 0.5.3](https://github.com/daac-tools/vibrato/tree/v0.5.3) は MIT ライセンスを選択。
- [IPADIC 2.7.0 の Vibrato 用モデル](https://github.com/daac-tools/vibrato/releases/tag/v0.5.0) から `system.dic.zst`、`COPYING`、`NOTICE` を無変更で同梱。圧縮モデルは 8,045,952 バイト。SHA-256 は `82a6da70bb4a17be70f20ff44f650f9ad1d2b0b4fcb2f39c17fc797f92d0ab75`。
- [ruzstd 0.8.3](https://crates.io/crates/ruzstd/0.8.3) は MIT ライセンス。解凍は Rust プロセス内で行う。
- モデルは Rust 実行ファイルに埋め込む。利用時に辞書の取得は発生しない。配布版の告知は PDF パネルの「辞書」から表示できる。
