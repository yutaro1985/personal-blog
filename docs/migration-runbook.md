# 移行・受入 runbook

## 1. 現状調査 (未実施)

最初に移行元の WordPress の DB と uploads を安全な非公開の場所にバックアップし、復元できるか確認する。WXR はバイナリを含まず、DB のバックアップの代わりにならない。

| 調査                                                         | 必要なアクセス/提供物                    | 判定・成果物                                 |
| ------------------------------------------------------------ | ---------------------------------------- | -------------------------------------------- |
| 投稿・固定ページ・カスタム投稿、状態、分類                   | 管理画面の読み取り/利用者による WXR 提供 | 件数、公開対象、除外理由                     |
| メディア容量、原本、alt、caption、外部参照                   | uploads の保全コピーと公開 HTML          | ファイル件数/ハッシュ/URL、外部依存          |
| パーマリンク、SEO、canonical、分類、ページ送り、feed、添付   | 公開サイト、設定の読み取り               | 旧 URL→維持/301/意図した削除の非公開対応表   |
| Gutenberg/Classic/独自HTML/コード/表/埋め込み/ショートコード | WXR と必要なプラグイン一覧               | 代表記事と変換時の手修正見積                 |
| コメント、フォーム、検索、解析、メール                       | 管理画面/設定の読み取り                  | 継続/廃止/代替と理由                         |
| DNS・メール・他サイトとレンタルサーバー依存                  | 契約者からの構成情報、DNS の読み取り     | 解約前の依存一覧                             |
| 性能                                                         | 同意した公開 URL・端末/回線・測定条件    | 同じ内容で TTFB/LCP/CLS/転送量、更新反映時間 |

今回の合成 seed から現行ブログの状況を推測しない。公開ページだけでは全投稿数や非公開の状態は確定できない。実データは `.private` またはリポジトリの外に保存する。Git ignore は暗号化やアクセス制限の代わりにはならない。

## 2. 代表記事の受入

実際の記事から、長文の記事、日本語 slug の記事、画像の多い記事、表/コード/埋め込み/ショートコードを含む記事を 3〜5 本選ぶ。不足する種類があれば追加する。WXR で不足が確認できた場合にだけ Exporter の導入を相談する。

| 検証項目              | 記録と合格条件                                                                                |
| --------------------- | --------------------------------------------------------------------------------------------- |
| 本文・分類・日時・SEO | 元 HTML と出力 HTML の差分。欠落、誤公開、意図しない日時変更なし                              |
| 画像                  | 元バイナリ、alt、caption、本文/アイキャッチの参照、公開経路を照合                             |
| 管理操作              | 日本語 IME、下書き、画像追加、preview、公開、変更、非公開化を編集者が PC/スマートフォンで完了 |
| 認証                  | 標準 passkey、端末紛失時の復旧。検証ドメインの passkey を本番へ流用しない                     |
| Preview               | 期限切れ、改ざん、別記事トークン、匿名での漏えいなし。トークンをログや Issue に貼らない       |
| 公開キャッシュ        | 採用時に記事/一覧/分類/RSS/sitemap の更新と非公開化を確認。PoC は未有効化                     |
| セキュリティ          | HTML/JS/埋め込みの実行境界、CSP、役割権限、native plugin の追加なし                           |
| 復旧                  | 空の検証 DB/バケットへ戻し、ログイン・編集・保存・画像・必要な暗号化設定を確認                |

WXR の private/future/pending を単純に published に変換しない。  
`publish` でもパスワード保護された記事は、通常公開の対象に含めず個別に確認する。  
棚卸しは `passwordProtected` と要確認事項 `password-protected` を記録し、パスワード自体は report に保存しない。  
元のローカル日時と GMT を保持し、サイトの timezone と照合してから変換する。slug のデコード回数、末尾の slash、重複、予約日時は別々に照合する。URL を推測して一括でトップページに転送しない。

今回の `/posts/{slug}/` は検証用の経路。実際の URL が確定してから、ルートと SEO/canonical/sitemap の表現を揃える。Astro 全体でスラッシュを強制すると EmDash の POST API の経路まで変わるため、公開ルートだけを対象に検証する。

### 合成 WXR で手順を確かめる

1. [README の検査手順](../README.md#検査) に従い、`--changing-content dev`、`mise run validate`、`--changing-content build` を順に実行する。
2. 両方の HTTP 試験で最後の `PASS classic WXR` と終了コード 0 を確認する。
3. 失敗時は `tests/fixtures/classic.xml` の投稿 ID と `tests/classic.mjs` の対応表、`scripts/lib/migration.mjs` の変換結果を照合する。

この試験は指定の合成 XML と PNG だけを使う。
実データを fixture に置き換えたり、この試験用 SQL を既存の DB に適用したりしない。

棚卸しでは更新日時の現地時刻と GMT を別々に残す。
抜粋（添付ではキャプション）、`_wp_attachment_image_alt`、Yoast の `_yoast_wpseo_title` と `_yoast_wpseo_metadesc` は、XML から読み取った文字列の SHA-256 で照合する。
空文字にもハッシュがあり、項目の欠落とは区別できる。
ハッシュだけでは元の文字列を復元できないため、原本を非公開で保全する。

### ローカルの WXR を変換して復元する

リポジトリのルートで Node 24.20.0 と固定した lockfile を使う。
オフラインで導入するには、lockfile に記載されたパッケージが npm のキャッシュに入っている必要がある。
初回はネットワークが使える環境で [README の起動手順](../README.md#起動) の `mise exec -- npm ci` までを実行し、同じキャッシュを使う。
開発サーバーを起動していない専用の作業場所で、まず合成例を試す。

```sh
npm ci --offline
mise run validate
node scripts/rehearse.mjs tests/fixtures/rehearsal.json example-plan convert
node scripts/rehearse.mjs tests/fixtures/rehearsal.json example-http build
```

`convert` は変換だけを行う。
`build` は同じ入力から再変換し、直前のビルドを使って空の D1/R2 への投入、seed の再投入、停止中の複製・復元、復元後の HTTP 試験までを順に実行する。
復元後の本文、リンク先、画像の URL と alt、出現順が変換計画と異なると、`restored HTTP` で停止する。
通常の文章では連続する空白をまとめ、段落の区切りやリンク前後の空白を照合する。
段落間の整形用の空白と、HTML 解析後に空になる `pre` は無視する。
コードブロックに文字が残っていれば、たとえ空白だけでも空白と改行を含めて照合する。
固定ページのアイキャッチ欄を追加したため、古いビルドを使い回さず、空の検証環境で実行する。
既存 DB のスキーマは変更しない。
どちらも標準出力には件数の JSON だけを出し、変換結果は `.private/<第2引数>.json` として権限 0600 で新規作成する。
第2引数には英数字、ハイフン、下線だけを使った未使用の名前を指定する。
終了コードが 1 の場合は表示された工程を確認する。
投入以降の工程で失敗しても変換結果は残るため、ファイルがあるだけで復元に成功したとは判断しない。

#### 許可済みの入力に差し替える場合

WXR 1.2（32 MiB 以下）、uploads の年・月を含むコピー、保存済みの外部画像を非公開の場所に用意する。
実行中に入力を書き換えない。
次の例を参考に、信頼できるローカル設定を `.private/input.json` に保存する。
相対パスはすべてリポジトリのルートを基準とする。

```json
{
  "wxr": ".private/export.xml",
  "origin": "https://fixture.invalid",
  "uploads": ".private/uploads",
  "uploadsUrl": "https://fixture.invalid/wp-content/uploads/",
  "external": ".private/external",
  "images": { "https://cdn.invalid/example.png": "saved/example.png" },
  "exclude": ["https://cdn.invalid/unavailable.jpg"],
  "fixParen": true,
  "slugs": { "41": "記録" }
}
```

- `origin` は末尾のスラッシュを除いた旧オリジン。公開記事と固定ページの旧 URL は、このオリジンに属し、クエリもフラグメントもない個別のパスに限る。
- `slugs` では投稿 ID ごとに新しい slug を指定できる。指定は任意。通常は投稿名を一度デコードし、英数字・各言語の文字・結合記号・下線・ハイフンだけを許可する。転送元と転送先の重複、連鎖、ループは拒否し、末尾のスラッシュだけが異なる場合は転送を作らない。
- 旧パスは `entries[].from` に URL.pathname の表記で残す。転送が必要でパーセント表記に小文字があれば、元の表記と大文字表記の両方を登録する。任意の大文字・小文字の組み合わせは生成しない。
- 衝突の判定には NFC を使う。正規化前の文字列が異なる旧パスは、たとえば `/posts/cafe%CC%81` から `/posts/caf%C3%A9` へ 301 で転送する。復元後は転送表にない旧パスにも直接アクセスできることを確認する。
- `uploadsUrl` は添付 URL がない場合にも原本を照合するための公開 URL の接頭辞。指定は任意で、末尾にスラッシュを付ける。原本のパスには `_wp_attached_file` を使い、なければ添付 URL の `/uploads/` 以降を使う。縮小画像のファイル名は添付メタデータの文字列の組から取得し、同じディレクトリの原本を参照する。
- `images` はクエリを含む外部 URL と `external` 以下の相対パスの対応。ファイル名だけで探さない。`exclude` は取り込まない画像の URL。`fixParen` が true のときだけ先頭の `(https://` を `https://` に直す。これらは任意。
- JPEG、PNG、GIF、WebP、AVIF の原本を使う。対応済みの画像でファイルがない場合や、パス逸脱、symlink、形式の不一致、対応の衝突がある場合は停止する。未対応の画像は警告を残し、他の本文を維持する。

```sh
node scripts/rehearse.mjs .private/input.json local-plan convert
# local-plan.json の内容と警告を非公開のまま確認してから実行する
node scripts/rehearse.mjs .private/input.json local-http build
```

`entries` には ID、移行前後のパス、本文、分類、SEO、公開・更新日時が入る。
`media` には原本の絶対パス、SHA-256、配信先、alt、caption が入る。
`terms`、`redirects`、`warnings`、`excluded`、`counts` で分類、転送、警告、除外理由、件数を照合する。
終了コードが 0 でも警告が残ることがある。
`unsupported-list-numbering` は降順、英字やローマ数字、項目ごとの番号指定、対応範囲外の開始番号がある場合に記録する。
元の番号と表示順を確認する。
`heading-id-not-preserved` は見出しの元の `id` が失われたことを示す。
`unverified-fragment` は移行対象へのリンクに `#節` などのフラグメントがある場合に記録する。
警告の投稿 ID から原文を開き、復元後の HTML でリンク先に対応する `id` があるか確認する。
リンク先のページが HTTP 200 でも、該当する節に移動できるとは限らない。
PDF など画像以外の添付へのリンクや、対応表にない画像へのリンクには元の URL が残る。
移行先で必要なファイルを確認し、明示的に除外したリンクと区別する。
`invalid-link-encoding` は本文の内部リンクにデコードできないパスがある場合に記録する。
対象の投稿と元のリンクを照合する。
iframe は埋め込み先と代替文中のリンク先が異なる場合があるため、両方の宛先・ラベルと説明を確認する。
未知の内部リンク、外部カードの代替リンク、表を文章にした箇所、未対応の SEO 値、画像の除外を原文と照合する。
本文や非公開パスを含むため、設定と結果をコミットしたり外部に貼ったりしない。

## 3. ローカル復旧演習

サーバーと Wrangler をすべて停止する。snapshot の取得中に書き込みがあった場合、そのコピーは受け入れない。次の操作はローカルの合成データを使った状態に限る。

```sh
mise exec -- npx astro dev stop
# wrangler dev はそのターミナルで Ctrl-C
mise exec -- node scripts/snapshot.mjs backup .private/backup-001 --server-stopped
mise exec -- node scripts/snapshot.mjs restore .private/backup-001 --server-stopped
```

backup 前に、実行するアプリの変更をコミットし、その checkout で起動・停止して状態を確定する。  
backup は Git HEAD がない場合と、追跡ファイルの変更・stage 済み変更・未追跡ファイルがある場合に、出力を作らず失敗する。  
Git 除外対象の `.wrangler/` や `.private/` はこの判定に含まれない。  
snapshot 中はコードも変更しない。

backup 先は新規ディレクトリのみ。  
DB/R2/KV を含む emulator 状態、各ファイルの SHA-256、作成時刻、`metadata.gitCommit`、`metadata.lockSha256`、Node バージョンを記録する。  
出力先の親ディレクトリとその祖先には symlink を使わない。
バックアップ元や復元元の中には出力できない。
ファイルがない場合やハッシュが異なる場合は復元に失敗する。
この照合は破損を検出するためのものだ。バックアップに署名は付かない。

復元時に `.private` がなければ、CLI が権限 0700 で作成する。
復元先は新規に作成する `.private/restored-state` だけとし、使用中の状態は変更しない。
restore コマンドはファイルの整合性を確認するだけで、アプリの互換性判定や Git checkout は行わない。  
起動前に、manifest の `metadata.gitCommit` と一致する未コミット変更のない checkout を用意し、lockfile の SHA-256 と Node バージョンも照合する。  
commit の記録がない古いバックアップは対応コードが未特定なので、lockfile だけで互換性を判断せず、利用者に復旧点の確認を戻す。  
停止を再確認し、既存状態を `.private/pre-restore-001` など未使用の名前へ移動してから、復元済み state を `.wrangler/state` に配置する。  
上書きコピーはしない。

合成画像の往復試験ではバックアップ前に保存した画像と復元後に取得した画像を比較する。

```sh
WRANGLER_SEND_METRICS=false WRANGLER_LOG_PATH=.private/logs mise exec -- npx wrangler r2 object put personal-blog-local-media/fixture.svg --file tests/fixtures/media-probe.svg --content-type image/svg+xml --local
# バックアップ/復元後:
WRANGLER_SEND_METRICS=false WRANGLER_LOG_PATH=.private/logs mise exec -- npx wrangler r2 object get personal-blog-local-media/fixture.svg --file .private/restored-fixture.svg --local
cmp tests/fixtures/media-probe.svg .private/restored-fixture.svg
```

復元後にサーバーを起動し、`npm run test:http` を実行する。この演習ではアカウントを作成していないため、ログインや編集が復旧したかどうかは未検証。R2 のバイナリの検証と CMS への実画像のインポートは別の項目として扱う。

## 4. Cloudflare 上の復旧設計 (別途実施)

本番環境と検証環境で DB、R2、秘密情報を分ける。標準認証と Access を同じ認証モードとして扱わない。検証環境ではアクセス制限と noindex を併用する。Cloudflare で必要なプラン/使用量/画像処理/メールを見積もってから資源の作成を承認する。

EmDash 管理画面 JSON export は復旧用と扱わない。  
raw DB/SQL export または D1 の復旧点、同時点 R2 原本、アプリ commit/lock、秘密情報の保管先と鍵履歴を一組にする。  
バックアップは公開メディアと分離し、同じ障害の影響を受けない場所にも保全する。

| 復旧方法          | 対象と検証                                                                                                               |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------ |
| raw DB/SQL export | 空の検証 DB に取り込み、別バケットのメディアと合わせて起動・ログイン・編集を確認する                                     |
| D1 Time Travel    | 対象 DB 自体を指定時点へ巻き戻す。別 DB へのコピーではないため、専用の検証 DB と復旧前の保全・戻し手順を用意して実証する |

[D1 Time Travel の公式仕様](https://developers.cloudflare.com/d1/reference/time-travel/)に沿って、対象と操作の許可を確認してから実施する。  
実測後に RPO/RTO/保持期間/担当者を決定する。  
ローカルの emulator をコピーしただけではクラウド上の D1/R2 の復元試験に合格したことにはならない。

## 5. 全量リハーサル

1. 確定スナップショットの WXR と原本画像から検証環境へ取り込む。
2. 投稿の種別と状態ごとに、元の件数、成功、除外理由、重複、失敗を記録する。
3. すべての URL を維持/個別301/意図した削除に対応付け、チェーンやループを検査する。画像/内部リンク/分類/ページ送り/feed/添付も検査の対象に含める。
4. 再取り込みで更新内容が同期されるとは仮定しない。基本は更新を停止した後の確定データから再構築する。差分方式を使う場合は、slug の変更、途中での失敗、重複の防止について先に実証する。
5. 端末・回線・内容をそろえ、キャッシュがある場合とない場合に分けて複数回、性能を比較する。基準値は測定前に合意する。実ユーザーの INP がなければ測定済みとしない。
6. 欠落/誤公開/復旧不能がないことと、手修正や残る課題の扱いを承認してから次に進む。

## 6. 本番切替・切り戻し (未承認)

- 事前: 更新を停止する時間、最終バックアップ、RPO/RTO、戻す条件、DNS TTL/切替手順、旧環境の保持期間について合意する。
- 切替: 確定データ、実ドメイン/認証、SEO、noindex を解除する範囲、キャッシュの破棄、DNS/ルーティングを担当者が確認し、別途承認を得てから切り替える。
- 受入: 404/5xx、リンク/画像、更新の反映、検索 index を監視する。編集・画像の追加・バックアップ/復旧の操作を一通り行う。
- 切り戻し: EmDash への切替後の書き込みを保全・照合してから旧 WordPress へ戻す。新規記事を捨てない。
- 解約: メール/DNS/他サイトに関する依存関係が解消し、旧環境の保持期間が過ぎてから判断する。

一般利用者向けの実績として公開する際は、合成データの検証と当サイトの実データの結果を分け、特殊ブロックやプラグインのある他サイトへ一般化できない範囲を併記する。

## 一次資料 (2026-10-09 確認)

- [EmDash 1.2.0 release](https://github.com/emdash-cms/emdash/releases/tag/emdash%401.2.0)
- [Cloudflare 構成](https://docs.emdashcms.com/deployment/cloudflare/)
- [WordPress 移行](https://docs.emdashcms.com/migration/from-wordpress/)
- [バックアップ](https://docs.emdashcms.com/guides/backups/)
- [認証](https://docs.emdashcms.com/guides/authentication/)、[プレビュー](https://docs.emdashcms.com/guides/preview/)
