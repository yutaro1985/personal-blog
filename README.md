# personal-blog

[Issue #1](https://github.com/yutaro1985/personal-blog/issues/1) の WordPress → EmDash 移行を検証するローカル PoC。  
2026-10-11 時点の方針は EmDash と Astro を使う移行で、実装は [Draft PR #2](https://github.com/yutaro1985/personal-blog/pull/2) に公開しています。  
**本番移行済みではありません。**  
記事・画像・URL の実データ、編集者の操作、Cloudflare 上の復旧は後続の受入対象です。

- [実装計画](docs/plans/2026-10-09-issue-1.md)
- [検証結果と制約](docs/validation.md)
- [受入条件と最小必要入力](docs/acceptance-status.md)
- [棚卸し・受入・本番移行 runbook](docs/migration-runbook.md)
- [スクリプトの責務と操作範囲](docs/script-responsibilities.md)

## 起動

macOS/Linux、mise 2026.10.4 以上、Node 24.20.0、npm 11.19.0 を検証済み。`mise.toml` と `package-lock.json` が固定バージョンの正本です。

```sh
mise trust
mise install
mise exec -- npm ci
mise exec -- npm run dev
```

`http://127.0.0.1:4321/` を一度開くとローカル D1 にスキーマができます。初回は記事 0 件です。管理画面は `http://127.0.0.1:4321/_emdash/admin/`。標準 passkey の初期設定は未実施で、今回の作業ではアカウントや鍵を作っていません。標準 CLI のリモート操作は開発用認証を自動利用する場合があるため、使わないでください。

合成記事を入れるには、サーバーを停止して実行します。

```sh
mise exec -- npx astro dev stop
mise exec -- npm run seed:local -- --server-stopped
mise exec -- npm run dev
mise exec -- npm run test:http
```

`seed:local` は初期化済みのローカル D1 が一つで、ユーザー数が 0 の場合だけ、公式のオフライン seed コマンドを呼びます。既存エントリーは skip します。実サイトの DB には使用しないでください。開発用の自動管理者作成ルートはこの PoC の Worker で拒否します。

合成 seed は公開記事12件、下書き2件、固定ページ1件です。  
以前の seed を投入済みの環境でも、上の停止・seed・起動の順で追加記事を投入してから `test:http` を実行してください。  
HTTP 試験はトップ・カテゴリー・タグの次ページリンクをたどります。  
全記事が一度ずつ現れること、別分類の記事や下書きが混入しないこと、最終ページでは次ページリンクが消えることを確認します。

## ローカル構成

Astro SSR + EmDash 1.2.0、ローカル D1/R2、認証セッション用のローカル KV。KV は Cloudflare アダプターが注入する `SESSION` binding で、公開記事のクエリキャッシュではありません。追加プラグイン、cron、Images サービス、メールは無効です。画像変換は passthrough、フォントはシステムフォントです。

公開側はトップ、記事、固定ページ、カテゴリ/タグ、404、RSS、EmDash 標準 sitemap。ページ送りは cursor 方式。管理 UI の言語候補は英語・日本語です。公開 URL は `/posts/{slug}/` 等の仮経路です。旧サイト URL の維持や 301 を検証済みと扱わないでください。

動的応答は `private, no-store` と `X-Robots-Tag: noindex`、robots は全拒否。Worker は localhost の HTTP 以外を拒否します。これらは公開検証環境の認証を代替しません。静的なビルド済み JS/CSS はアダプターの資産キャッシュ対象です。

## 検査

開発サーバーを停止してからビルド/型検査してください。並行すると Vite の依存キャッシュが競合する場合があります。

```sh
mise exec -- npx astro dev stop
mise run validate
# 個別には npm run format:check / npm test / npm run check / npm run build
```

ビルド済み Worker の HTTP 試験（別ターミナルで起動、終了は Ctrl-C）:

```sh
WRANGLER_SEND_METRICS=false WRANGLER_LOG_PATH=.private/logs mise exec -- npx wrangler dev --config dist/server/wrangler.json --local --ip 127.0.0.1 --port 4322 --persist-to .wrangler/state
# 別ターミナル:
POC_URL=http://127.0.0.1:4322 mise exec -- npm run test:http
```

閲覧途中の記事追加・削除と合成 WXR の復元試験は、通常のサーバーを停止した状態で順に実行します。

```sh
mise exec -- npm run test:http -- --changing-content dev
mise run validate
mise exec -- npm run test:http -- --changing-content build
```

各試験が専用の localhost サーバーと空の一時DBを作り、公式 seed で合成データを投入します。  
1ページ目の取得後、サーバーを起動したまま一時DBを変更し、保存した次ページリンクをたどります。  
新着・過去日時・同時刻の記事追加と、表示済み・未表示・カーソル位置の記事削除、残り全件の削除を検査します。  
終了時は専用サーバーを停止し、一時状態を削除します。既存の `.wrangler/state` は使いません。  
DB変更で公開側の動作を再現する試験であり、管理画面の編集・認証操作は検証しません。

同じ試験の後半で、EmDash の `wxrSource` と棚卸しを照合し、公開対象の本文を Portable Text に変換して一時 seed に入れます。
再投入後に D1 と R2 を復元し、本文と画像、個別301、公開状態による表示の違いを確認します。
同じ変換をローカルの WXR と保存済み画像で試すには [変換と復元の手順](docs/migration-runbook.md#ローカルの-wxr-を変換して復元する) を参照してください。

## WXR の読み取り専用棚卸し

```sh
mise exec -- npm run inventory -- tests/fixtures/representative.xml
# 実 WXR は別途承認・安全な保管を済ませてから、パスのみ指定する。
```

結果は `.private/inventory.json` (0600) に保存します。同名ファイルがあれば失敗し、上書きしません。移動・保全してから再実行してください。終了コードは正常 0、入力/出力エラー 1、要確認の欠落/重複等あり 2。WXR 1.2 / 32 MiB まで。本文は保存せずハッシュ化しますが、タイトルや非公開 URL があるため結果全体を非公開として扱います。

画像の src/href は候補の列挙です。srcset、CSS、ショートコード内の参照は追加調査が必要です。ダウンロード、CMS インポート、公開状態の変換は行いません。別途 upstream Gutenberg 変換器の日本語・リンク・画像 alt・コード変換を合成データでテストしています。

## ローカル復旧

[runbook](docs/migration-runbook.md) の停止・保全手順に従います。  
backup は未コミット変更のない Git checkout を要求し、アプリの Git commit、lockfile ハッシュ、Node バージョンを記録します。  
snapshot は `.wrangler/state` 全体を別ディレクトリにコピーし、SHA-256 を照合します。  
復元は `.private/restored-state` へ行い、使用中の状態は上書きしません。  
これはローカルエミュレーター用で、本番 D1/R2 のバックアップ実装ではありません。

`dist/`、`.wrangler/`、`.private/`、実 WXR・SQL・DB・秘密情報はコミットしません。  
PR #2 の更新は許可済みで、Draft を維持します。  
本番公開・DNS・課金資源・認証作成・WordPress の変更や削除、PR の Ready 化と merge には別途の指示が必要です。
