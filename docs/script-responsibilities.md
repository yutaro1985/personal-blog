# スクリプトの責務と操作範囲

対象は [Issue #1](https://github.com/yutaro1985/personal-blog/issues/1) のローカル PoC と [PR #2](https://github.com/yutaro1985/personal-blog/pull/2)。
承認された実装対象は以下のスクリプトと、対応するテスト・合成 fixture・手順書。  
実行時もリポジトリのルートを作業ディレクトリにする。

| 対象ファイル・責務                                                                         | 呼び出し元                                                          | 信頼境界・副作用と操作権限                                                                                                                                                                                                                       | エラーと試験                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/inventory.mjs`、`scripts/lib/inventory.mjs`：WXR の読み取り専用棚卸し             | `npm run inventory`、`tests/inventory*.test.mjs`                    | 未信頼 XML の DTD、構造、サイズを検査。外部取得や CMS 更新はしない。指定入力を読み、非公開 report を `.private/inventory.json` に排他的に作成する。実 WXR の取得・利用は別途許可が必要                                                           | 入出力エラーは終了1、要確認事項は2。既存出力を上書きせず、XML の内容を診断へ出さない。構造不正、本文等の重複、状態とパスワード保護、特殊キー、非公開出力を自動試験                                                                                                                                            |
| `scripts/seed-local.mjs`：公式 CLI による合成データ投入                                    | `npm run seed:local -- --server-stopped`、`tests/seed-cli.test.mjs` | 停止済みで、初期化済み D1 が一つ、users が0件の場合だけ実行。`seed/seed.json` を読み、ローカル DB と `.private/seed-uploads` に書く。実 DB や認証作成の許可にはならない                                                                          | 確認引数・DB数・スキーマ・ユーザー条件を満たさなければ停止し、CLI の失敗を伝える。合成 seed の投入・再実行と HTTP 表示を手動検証。ユーザーが存在する DB の拒否・CLI 未起動・DB 無変更を自動試験                                                                                                               |
| `scripts/snapshot.mjs`、`scripts/lib/snapshot.mjs`：ローカル状態のコピー・整合性検査・復元 | runbook の `node scripts/snapshot.mjs`、`tests/snapshot*.test.mjs`  | 停止確認引数が必須。backup は未コミット変更のない Git HEAD と lock/Node を記録し、`.wrangler/state` から指定の新規保存先へコピー。restore は保存済み state を新規 `.private/restored-state` にコピーする。現用状態の切替やクラウド操作は行わない | 既存保存先、symlink、空状態、ハッシュ不一致を拒否。CLI は失敗時に終了1。バイト列往復、上書き拒否、改ざん、特殊ファイル名、commit 記録、dirty/HEAD 不在を自動試験                                                                                                                                              |
| `scripts/smoke.mjs`：公開経路と境界の HTTP 検査                                            | `npm run test:http`                                                 | `POC_URL` は localhost 系 hostname のみ。起動済み PoC へ GET を送る。アカウント作成や記事編集はしない                                                                                                                                            | status、本文、下書き非表示、管理302・匿名API401も含む no-store/noindex、親子分類、canonical/sitemap を assert。合成 seed に対して次ページリンクをたどり、件数・全 slug の一致、重複・下書き混入の防止、分類経路の維持、最終ページでの終了を検査。相違時は非0終了。標準 setup の到達をログイン成功とは扱わない |
| `tests/pagination-http.mjs`：閲覧途中の記事増減のHTTP検査                                  | `scripts/smoke.mjs` の `--changing-content dev\|build`              | `.private/rehearsal-*` に実行ごとの空の状態を作り、公式 seed の合成記事だけを投入。専用の localhost サーバーとDBを使い、リクエスト間にSQLで記事・分類参照を変更する。既存の `.wrangler/state`、実データ、認証情報は使わない                      | トップ・カテゴリー・タグそれぞれ8条件で保存済みリンクと再読み込みを照合。順序・全slug・重複・下書き・応答ヘッダー・終了を検査する。起動・seed・assert失敗は非0終了。正常終了・失敗・SIGINT/SIGTERMでは専用サーバーを止め、一時状態を削除する。管理操作の検証は対象外                                          |

`scripts/seed-local.mjs` は DB を開く前に `scripts/lib/snapshot.mjs` の出力先検査を使う。
DB 本体、SQLite の journal・WAL・SHM、`.private/seed-uploads` とそれぞれの親にリンクがあれば停止する。
`tests/seed-cli.test.mjs` で、拒否時に公式 CLI を呼ばず、DB の内容とファイル一覧が変わらないことを確認する。

棚卸しは `.private` のリンクを拒否する。復元 CLI は `.private` がない場合だけ新規作成する。
バックアップと復元は、出力先の祖先にリンクがある場合や入力ディレクトリ内に出力する場合、出力を作る前に停止する。
復元時は manifest と一致していても空の状態を拒否する。
上表の CLI 試験と `tests/snapshot.test.mjs` で、拒否後にリンク先や原本に出力がないことを検査する。

`scripts/smoke.mjs` はトップ、カテゴリー、タグで不正なカーソルへの HTTP 400 と応答ヘッダーを確認する。
`tests/pagination-http.mjs` では、停止要求が重なってもサーバーの終了を待つことを検査する。

### Issue #1 の合成 WXR 検証で追加した処理

- `scripts/lib/inventory.mjs` は更新日時を読み、抜粋、画像 alt、指定した SEO 値をハッシュ化する。重複する対象値を拒否し、未知のメタ値を report に出さない。呼び出し元と出力先は上表と同じ。
- `tests/classic.mjs` は `tests/classic.test.mjs` と `tests/classic-http.mjs` から呼ぶ。合成 `classic.xml` を標準変換し、棚卸しと sourceId を照合して保護対象を除外する。旧 URL のホスト・クエリ、既存 seed との衝突、対応の漏れ・重複・転送チェーン・ループを検査する。復元後の固定ページは固有の見出しと本文まで照合する。外部取得は行わない。
- `scripts/smoke.mjs` は管理302の Location を照合し、同じサーバーの setup と sitemap を直接取得する。転送を自動追跡しない。
- `tests/pagination-http.mjs` はページ送り試験後にサーバーを止め、`tests/classic-http.mjs` で一時 seed を再投入し、Miniflare で `probe.png` を専用 R2 に置く。SQL の書き込み先は同じ試験で作った D1 だけ。停止中に snapshot ライブラリで一時状態を複製し、空の復元先から再起動する。復元後の HTTP と画像バイト列、公開切替を検査する。CLI 失敗・ハッシュ不一致・表示の相違は非0終了とし、上表と同じ終了処理を行う。

### Issue #1 のローカル変換と復元

- `scripts/rehearse.mjs` は [手順書](migration-runbook.md) から実行する。指定した設定と WXR を読み、変換結果を新規の非公開ファイルに保存する。既存出力を拒否し、失敗時は工程だけを通知して終了 1 を返す。`tests/fidelity.test.mjs` で出力の秘匿と上書き拒否を確認する。
- `scripts/lib/migration.mjs` は CLI と合成試験から呼ぶ。`inventory.mjs` のコールバックで未信頼の本文と対象メタ値をメモリ内だけで受け、公開対象と日時、個別パス、分類、SEO を照合する。`body.mjs` は HTML を許可したブロックとリンクに変換し、`media.mjs` は指定した画像ルート内の原本を検査する。iframe の代替内容は一度だけ解析し、説明と検査済みのリンクを残す。入れ子の iframe は展開しない。外部取得は行わない。構造、パス衝突、画像異常、保護記事の除外を同じ単体試験で検査する。
- `scripts/lib/isolated.mjs` は CLI の build とページ送り試験が使う。実行ごとに空の一時領域を作り、127.0.0.1 の子プロセス、単一の D1、公式 seed の実行を管理する。終了時に自身のサーバーを停止し、専用領域を削除する。
- `scripts/lib/load.mjs` は CLI の build と `tests/classic-http.mjs` が使う。専用の D1 と R2 に限り、原本のバイト列、公開対象、分類、日時、SEO、転送を投入する。利用者のいる DB、再投入後の ID や状態の差、ハッシュ不一致を拒否する。CLI は復元後に件数、日時、HTTP、画像を照合する。合成 HTTP 試験では編集と公開切替も確認する。既存 DB の更新や認証操作には使わない。
- `load.mjs` は転送表にある旧パスの 301 と Location を検査する。転送表にない旧パスには直接 GET し、200 を確認する。
- `load.mjs` は復元した各記事と固定ページの `data-entry-body` を解析し、変換計画と照合する。`tests/classic-http.mjs` では本文の欠落、リンク先と画像の変更、順序の入れ替えで検査が失敗することを確認する。
- `tests/classic-http.mjs` は専用の一時領域に合成の共有画像を作る。復元後に旧パスの転送先、見出しと節リンク、段落やコードを含むリスト構造、空の alt、除外時の画像説明、固定ページのアイキャッチと共有画像を照合する。

検証用データだけを `seed/` と `tests/fixtures/` に保存する。  
実 WXR、DB、バックアップ、report、ログは Git に含めない。  
snapshot の停止確認引数は利用者の申告であり、書き込みプロセスの自動検出ではない。

認証情報の作成、実データの取得、クラウド資源、本番公開、DNS、WordPress の変更・削除が必要になったら、操作前に利用者へ対象と必要な権限を確認する。  
保存先や復旧点が不明な場合、または書き込み結果を確認できない場合も、再実行せず利用者へ判断を戻す。  
通常の検証はサーバー停止後に `mise run validate`、HTTP 検査は [README](../README.md) の順序で行う。
