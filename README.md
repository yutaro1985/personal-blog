# personal-blog

[Issue #1](https://github.com/yutaro1985/personal-blog/issues/1) の WordPress → EmDash 移行を検証するローカル PoC。  
[PR #2](https://github.com/yutaro1985/personal-blog/pull/2) では EmDash と Astro を使って合成データを移行する手順をレビューしています。

**本番移行済みではありません。**  
記事・画像・URL の実データ、編集者の操作、Cloudflare 上での復旧は、今後の受入時に確認する項目です。

- [実装計画](docs/plans/2026-10-09-issue-1.md)
- [検証結果と制約](docs/validation.md)
- [受入条件と最小必要入力](docs/acceptance-status.md)
- [棚卸し・受入・本番移行 runbook](docs/migration-runbook.md)
- [スクリプトの責務と操作範囲](docs/script-responsibilities.md)

## 起動

macOS/Linux、mise 2026.10.4 以上、Node 24.20.0、npm 11.19.0 で検証済みです。`mise.toml` と `package-lock.json` が固定バージョンの正本です。

```sh
mise trust
mise install
mise exec -- npm ci
mise exec -- npm run dev
```

`http://127.0.0.1:4321/` を一度開くとローカル D1 にスキーマができます。初回は記事が 0 件です。管理画面は `http://127.0.0.1:4321/_emdash/admin/` です。標準の passkey の初期設定は未実施で、今回の作業ではアカウントや鍵を作っていません。標準 CLI のリモート操作は開発用認証を自動で利用する場合があるため、使わないでください。

サーバーを停止してから合成記事を投入し、サーバーを再起動します。

```sh
mise exec -- npx astro dev stop
mise exec -- npm run seed:local -- --server-stopped
mise exec -- npm run dev
mise exec -- npm run test:http
```

`seed:local` は、初期化済みのローカル D1 が一つで、かつユーザー数が 0 の場合だけ公式のオフライン seed コマンドを呼びます。既存のエントリーは skip します。実サイトの DB には使用しないでください。この PoC の Worker は開発用に管理者を自動作成するルートへのアクセスを拒否します。

合成 seed は公開記事12件、下書き2件、固定ページ1件です。  
以前の seed を投入済みの環境でも、上の停止・seed・起動の順で追加記事を投入してから `test:http` を実行してください。  
HTTP 試験はトップ・カテゴリー・タグの次ページリンクをたどります。  
全記事が一度ずつ現れること、別分類の記事や下書きが混入しないこと、最終ページでは次ページリンクが消えることを確認します。

## ローカル構成

Astro SSR + EmDash 1.2.0、ローカル D1/R2、認証セッション用のローカル KV を使います。KV は Cloudflare アダプターが注入する `SESSION` binding で、公開記事のクエリキャッシュではありません。追加プラグイン、cron、Images サービス、メールは無効です。画像変換は passthrough、フォントはシステムフォントです。

公開側にはトップ、記事、固定ページ、カテゴリ/タグ、404、RSS、EmDash 標準の sitemap があります。ページ送りは cursor 方式です。管理 UI の言語候補は英語・日本語です。公開 URL には `/posts/{slug}/` 等の仮の経路を使います。旧サイトの URL の維持や 301 を検証済みと扱わないでください。

動的応答には `private, no-store` と `X-Robots-Tag: noindex` を付け、robots ではすべてのクロールを拒否します。Worker は localhost の HTTP 以外を拒否します。これらの制限は公開検証環境での認証の代わりにはなりません。ビルド済みの静的な JS/CSS はアダプターの資産キャッシュの対象です。

## 検査

開発サーバーを停止してからビルドと型検査を実行してください。開発サーバーの起動中に実行すると、Vite の依存キャッシュが競合する場合があります。

```sh
mise exec -- npx astro dev stop
mise run validate
# 個別には npm run format:check / npm test / npm run check / npm run build
```

ビルド済みの Worker を別のターミナルで起動して HTTP 試験を実行します。試験が終わったら Ctrl-C で停止します。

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
この試験では DB を変更して公開側の動作を再現します。管理画面での編集や認証操作は検証しません。

同じ試験の後半で、EmDash の `wxrSource` と棚卸しを照合し、公開対象の本文を Portable Text に変換して一時 seed に入れます。
再投入後に D1 と R2 を復元し、本文と画像、個別301、公開状態による表示の違いを確認します。
同じ変換をローカルの WXR と保存済み画像で試すには [変換と復元の手順](docs/migration-runbook.md#ローカルの-wxr-を変換して復元する) を参照してください。

## WXR の読み取り専用棚卸し

```sh
mise exec -- npm run inventory -- tests/fixtures/representative.xml
# 実 WXR は別途承認・安全な保管を済ませてから、パスのみ指定する。
```

結果は `.private/inventory.json` (0600) に保存します。同名のファイルがある場合は上書きせず、処理は失敗します。既存のファイルを移動・保全してから再実行してください。終了コードは、正常時は 0、入力/出力エラーの場合は 1、確認が必要な欠落や重複等がある場合は 2 です。対象は WXR 1.2 で、サイズの上限は 32 MiB です。本文は保存せずにハッシュ化しますが、結果にはタイトルや非公開 URL が含まれるため、全体を非公開として扱います。

画像の src/href は候補として列挙します。srcset、CSS、ショートコード内の参照は追加調査が必要です。ダウンロード、CMS へのインポート、公開状態の変換は行いません。別途、upstream Gutenberg 変換器が日本語・リンク・画像の alt・コードをどう変換するかを合成データでテストしています。

## ローカル復旧

[runbook](docs/migration-runbook.md) の停止・保全手順に従います。  
backup は未コミットの変更がない Git checkout を必要とし、アプリの Git commit、lockfile ハッシュ、Node バージョンを記録します。\
snapshot は `.wrangler/state` 全体を別ディレクトリにコピーし、SHA-256 を照合します。  
復元は `.private/restored-state` へ行い、使用中の状態は上書きしません。  
これはローカルエミュレーター用で、本番 D1/R2 のバックアップ実装ではありません。

`dist/`、`.wrangler/`、`.private/`、実 WXR・SQL・DB・秘密情報はコミットしません。  
PR #2 のマージ、本番公開、DNS の変更、課金資源や認証情報の作成、WordPress の変更や削除には別途の指示が必要です。
