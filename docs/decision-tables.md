# デシジョンテーブル

テストケース一覧の「デシジョンテーブル」から、各表の条件・期待結果・判定を比較する。
集計の表名を開くと、ケースが横に並ぶ比較表を表示する。
判定を選ぶと同じケースの実施記録に移動する。
各値の組み合わせを確かめるときは「条件マトリクスを開く」を使う。

## 入力

このリポジトリのデシジョンテーブルは、設計と結果を次のファイルで管理する。
WebとExcelは、同じ入力からケースIDで照合して生成する。
今回収録して操作を確認した一括取込の既定の場所は [一括取込のディレクトリー](verification/296/)。

| ファイル | 用途 |
| --- | --- |
| [`DT/*.md`](verification/296/DT/) | ケースの条件・期待結果、表ID・ケース番号 |
| `実施結果.json` | [#297の実行手順](verification/297/README.md#実行)で得た自動結果 |
| `結果.md` | [手のケースの結果のひな形](verification/298/結果.md)に従った実施記録 |

結果を用意して画面の「再取得」を押す。
結果がまだないときは原本を表示し、判定を未実施とする。
必要な列がない行、原本で重複するケースID、手のケースの結果で重複するケースID、原本にないIDなどがあれば、取り込みを止めて理由を表示する。
自動結果は、1回の実行で同じケースIDに対応する試験が複数あっても集約できる。
表示中に再取得が失敗した場合、その表示とExcelには直前に取得した入力版を使う。

通常の `npm start` で使える。
既定のディレクトリーは `docs/verification/296`。
別の作業用データを使う場合は、起動時に管理者が `DECISION_TABLE_DATA_DIR` に `DT/` と結果を置いたディレクトリーを指定する。
利用者の端末にある実施記録は、公開用のコミットに含める必要はない。
クラウド版の配布範囲に `/testing/` は含まれない。

### WebとCLIで同じ作業用データを使う

リポジトリのルートで PowerShell 7 を開き、次の例を同じウィンドウで順に実行する。
リポジトリ外に1回分の作業用ディレクトリーを用意する。
ここへ試験対象の `DT/` と両方の結果を置く。
再実施する場合は別名のディレクトリーを作ると前の結果を残せる。
準備と手動結果の書き方は [#297の実行手順](verification/297/README.md#実行) と [結果のひな形](verification/298/結果.md) を参照する。

```powershell
$dtWorkspace = Join-Path $env:LOCALAPPDATA 'github-progress-board-dt/一括取込-01'
New-Item -Path $dtWorkspace -ItemType Directory -ErrorAction Stop | Out-Null
Copy-Item -LiteralPath ./docs/verification/296/DT -Destination $dtWorkspace -Recurse
Copy-Item -LiteralPath ./docs/verification/298/結果.md -Destination $dtWorkspace

$dtAutoResults = Join-Path $dtWorkspace '実施結果.json'
```

手元に自動結果JSONがある場合は、その記録を `$dtAutoResults` に一度保存し、次の自動試験の実行を省く。

```powershell
npm run --silent test:case-import:results |
  Out-File -LiteralPath $dtAutoResults -Encoding utf8 -NoClobber -ErrorAction Stop
```

手のケースを実施したら、作業用ディレクトリーの `結果.md` に記録する。
CLIで生成する場合も、Webを起動する場合も、同じ場所を指定する。

```powershell
node scripts/build-decision-table.mjs --directory $dtWorkspace --auto $dtAutoResults --output-dir (Join-Path $dtWorkspace '出力')
$env:DECISION_TABLE_DATA_DIR = $dtWorkspace
npm start
```

Webだけを使う場合はCLIの生成を省ける。
同じ入力であれば、Webから書き出したExcelとCLIのExcelは同じ入力版・判定になる。
試験結果をリポジトリへコピーし直す必要はない。

## 判定記号

| 記号 | 意味 |
| --- | --- |
| A | 合格 |
| D | 不合格 |
| E | 実施不可 |
| Z | ケース不備 |

## 判定と書き出し

自動の合否はケースIDで照合する。
全件合格はA、1件でも失敗があればD。
0件、スキップのみ、合格とスキップの混在は判定を空欄にし、混在は比較表とコメントに明示する。
手のケースは入力した[判定記号](#判定記号)、担当者、実施日、コメントを表示する。
見ている期待結果と記録時の期待結果の一致を、IDが同じことだけで判断しない。
自動結果のコミットを確認できる。
手のケースの結果に記録時の仕様版は入らない。

「Excelを書き出す」は、画面が保持している入力版の全表・全判定を出力する。
原本や結果ファイルを変更した場合は、再取得した後に新しい版を書き出す。
保存先のExcelに入力を追加する必要はない。
コマンドで同じ表を生成する方法は [Excel再生成の手順](verification/298/README.md) を参照する。

同じデシジョンテーブルを、要求とテストの点検やケース一覧へ改めて入力する必要はない。
既存の要求、組やケースとの対応、テスト計画、実施記録と訂正履歴は従来の画面から開ける。
既存の計画にある実施条件や記録時の本文を確認する場合は、テスト計画を使う。
