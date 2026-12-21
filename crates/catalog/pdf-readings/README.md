# PDF の読みのローカル辞書

- [Vibrato 0.5.3](https://github.com/daac-tools/vibrato/tree/v0.5.3) は MIT ライセンスを選択。
- [IPADIC 2.7.0 の Vibrato 用モデル](https://github.com/daac-tools/vibrato/releases/tag/v0.5.0) から `system.dic.zst`、`COPYING`、`NOTICE` を無変更で同梱。圧縮モデルは 8,045,952 バイト。SHA-256 は `82a6da70bb4a17be70f20ff44f650f9ad1d2b0b4fcb2f39c17fc797f92d0ab75`。
- [ruzstd 0.8.3](https://crates.io/crates/ruzstd/0.8.3) は MIT ライセンス。解凍は Rust プロセス内で行う。
- モデルは Rust 実行ファイルに埋め込む。利用時に辞書の取得は発生しない。配布版の告知は PDF パネルの「辞書」から表示できる。

- `ambiguous-ipadic.txt` は [Debian の IPADIC 2.7.0-20070801 原典アーカイブ](https://packages.debian.org/source/bullseye/mecab-ipadic) の CSV から、読み表記を正規化して比較し、異なる読みが複数ある表記を抽出した索引。ファイルは 97,311 バイト、SHA-256 は `a15e17eead5ca122aedfb508f88daa255baf6db9e4353950175424243182871c`。原典の告知は `IPADIC-source-LICENSE` に同梱。
- 版の更新時は、上記アーカイブと対応するモデルを確認し、`python scripts/generate-ipadic-ambiguity.py <アーカイブ>` で索引を更新する。利用時の索引取得は発生しない。既知の複数読みのうち文脈と競合する読みは候補表示に留め、原文ルビの表記自体は保持する。
