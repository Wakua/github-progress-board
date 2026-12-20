# 本人限定SiteのMCP

## 経路と認証

同じ本人限定Siteの/mcpへ、statelessなJSONのMCP要求を送る。
呼出し引数のuser ID・email・account UUIDを受け付けない。
認証IDと保存先、配布境界は[共有保存](cloud-workspace.md#採用済み仕様)に従う。

initialize、tools/list、pingは固定protocol metadataを返す。
データを扱うtools/callは認証IDがなければHTTP401となる。
Originがある要求は同一originに限り、cross-site・same-siteのブラウザ要求を拒否する。
CORSや独自credentialは追加しない。

## 操作

| ツール | 動作 |
| --- | --- |
| read_progress | 本人workspaceのversion、プロジェクト概要、上限付きの作業ページを読む |
| read_approval_limit | 対象リポジトリに登録された、本人workspaceの最新の承認待ち上限を読む |
| preview_estimates / apply_estimates | [固定仮見積](estimate-proposals.md)を確認し、一致する未入力見積へ適用する |
| preview_progress_update / apply_progress_update | [証拠付きの固定記録](progress-record-update.md)を確認し、限定された既存作業へ適用する |
| read_github_facts / preview_github_facts / apply_github_facts | [固定repositoryのsnapshot](github-facts-sync.md)を読み、更新を確認して保存する |

任意のworkspace置換、作業追加・削除、SQL、ファイルupload、コード実行、外部URLへの要求、credential操作は提供しない。記録中の文字列は信用しないデータとして扱う。

## 承認待ちの上限

`read_approval_limit` に `repositoryUrl` を渡す。URLは `https://github.com/owner/repository` の形式とし、大文字と小文字を区別せず照合する。
呼出しのたびに本人workspaceの最新保存版を読み、上限の出典となったプロジェクトID、リポジトリURL、上限、出典の種類とworkspaceのversionを返す。

`limit` が `null` のときは「上限なし」である。
`source` は保存した値を返した場合は `saved`、登録済みのリポジトリに保存値がなく既定値を返した場合は `default` とする。
リポジトリが未登録の場合、または同じリポジトリに異なる値が保存されている場合はエラーを返す。
上限を共有する範囲は[承認待ちのPRの仕様](specification.md#承認待ちのpr)に従う。

## 契約と保存

すべてのツールにinputSchemaとoutputSchemaを定義する。未知入力を拒否し、成功時はstructuredContentと同じJSONのtextを返す。見積の再送・変更なしの結果も宣言した出力に合わせる。

previewは保存せず、本人ID・version・対象差分に結び付いたdigestとoperation IDを返す。
applyは最新保存と再照合し、[共有保存のCAS・再送・履歴の条件](cloud-workspace.md#採用済み仕様)を使う。
保存済みheadと対象の記録を照合できた再送には、保存済みの結果を返す。
別更新や異なる差分があれば停止する。

RPCの入力は64KiB、結果は500,000文字を上限とする。
read_progressは既定25・最大50作業を返す。
GET/SSEとDELETE/sessionは405とし、session tokenを作らない。
対応protocol versionはserver/mcp.mjsで定義する。

診断ログはmethod、protocol、HTTP status、結果区分、RPCエラーcodeに限定する。本人ID、引数、結果本文、保存内容、credentialを記録しない。

## 接続と検証範囲

既存SiteのMCP capabilityは公開担当が管理する。ローカル統合でhosting manifest、Site identity、OAuthや公開範囲を変更しない。
