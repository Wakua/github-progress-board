# デシジョンテーブルのExcel再生成

[デシジョンテーブルの原本](../296/DT/)と実施結果から、比較表と条件マトリクスを作る。
通常は比較表で各ケースの条件と期待結果を読む。
設計レビューで全水準や起きない組を照合するときは、同じシートの「設計レビュー」を開く。

## 起動

リポジトリのルートからNode.jsで実行する。
ローカルWebと同じ生成処理を使う。
[ボードで表示・書き出す方法](../../decision-tables.md)も利用できる。
次のルートへの保存例はCLIだけで試す場合のもの。
Webにも同じ結果を表示する場合は、[共用する作業用ディレクトリーの例](../../decision-tables.md#webとcliで同じ作業用データを使う)に従う。

[#297の実行手順](../297/README.md#実行)に従い、PlaywrightとChromeを指定する。
自動結果JSONが手元にある場合は、自動試験を再実行せず、そのファイルを指定できる。

手動結果を初めて記録するときは、次のPowerShell 7の例で [ひな形](結果.md)をコピーする。
既に `結果.md` があれば、そのファイルを使う。

```powershell
if (-not (Test-Path -LiteralPath './結果.md')) {
  [IO.File]::Copy((Resolve-Path './docs/verification/298/結果.md').Path, (Join-Path $PWD '結果.md'), $false)
}
```

`結果.md` にケースID、判定、担当者、実施日、コメントを書く。
判定は[判定記号](../../decision-tables.md#判定記号)から選ぶ。
実施日は `YYYY-MM-DD` で書く。

| ID | 判定(A/D/E/Z) | 担当者 | 実施日 | コメント |
| --- | --- | --- | --- | --- |
| CI-21-1 | A | 記入例の担当者 | 2026-01-15 | コピー元とプレビューの行数・内容が一致 |

同じケースIDを再実施した場合は、前回の `結果.md` の控えを別ファイルに残し、同じIDの行を新しい記録で更新する。
自動試験も、再実行のたびに別名のJSONへ保存する。
この実行例は同名のファイルがある場合に停止する。

```powershell
$dtAutoResults = './実施結果-01.json'
if (Test-Path -LiteralPath $dtAutoResults) {
  throw '別の結果ファイル名を指定してください。'
}
npm run --silent test:case-import:results |
  Out-File -LiteralPath $dtAutoResults -Encoding utf8 -NoClobber -ErrorAction Stop
```

自動結果JSONを用意できたら、ファイル名を指定してExcelを生成する。
手元のJSONを使う場合は、自動試験の実行を飛ばす。
先に `$dtAutoResults = './手元の実施結果.json'` と設定し、次の生成コマンドを実行する。
以前のExcelを残す場合は、`--output-dir` に別のフォルダーを指定する。

```powershell
node scripts/build-decision-table.mjs --directory docs/verification/296 --auto $dtAutoResults --manual ./結果.md --output-dir ./dt-output --environment "Chrome、隔離した試験用DB"
```

`--manual` を省略した場合は `--directory` の直下の `結果.md` を探す。
そのファイルがない場合や、ケースの結果が空欄の場合は未実施で表示する。
`--auto` を省略した場合も、対応する自動結果は未実施とする。
`--environment` には入力の実施環境を分かる範囲で指定する。
省略時は未記録と表示する。

出力先に `デシジョンテーブル.xlsx` と `網羅の確認.md` を作る。
目次には表ごとの件数と判定の内訳、比較表と条件マトリクスへのリンクがある。
「設計時の備考」は原本の記述を表示する。
今回の結果は「判定と実施記録」で確認する。
判定・担当者・実施日・コメントとテスト環境は各表の下にある。
内容を更新するときは、原本か入力結果を編集して再生成する。
表IDと列のケース番号が同じなら、列の順序や表の文言を変えても同じ結果が入る。
表IDや番号を変更する場合は、対応する結果入力も照合する。

## 判定

判定の規則と出力時の区別は、[デシジョンテーブルの判定](../../decision-tables.md#判定と書き出し)を参照する。

自動結果は [#297の出力](../297/README.md) をそのまま渡す。
ケースIDごとに1回の実行に含まれる試験を集約する。
入力に存在する最新の終了時刻を日本時間の実施日として表示する。
集約の対象を1回に保つため、再実行分は別のJSONで保存する。
Excelの目次で「未実施」に数えるのは、表で判定が空欄のケース。
合格とスキップの混在は、コメントと `網羅の確認.md` で識別できる。

## 検証

```powershell
node --test tests/decision-table-build.test.mjs
node --test tests/decision-table-workbook-qa.mjs
```

データ変換の試験は、手動4判定と自動結果の合否・スキップ、順序変更、入力の異常を確認する。
保存したExcelを開き直し、結果の文字列が式にならず保存されること、任意条件の表示、不正な行を拒否した後も既存の出力が残ることを確認する。
実測と架空データの生成先を分ける。
