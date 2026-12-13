# 組み合わせの生成と点検

`scripts/combinations.mjs` は Node.js で動く。
因子・水準・制約は、観点の確認後にスキルが仕様から `model.json` に書く。

```json
{
  "factors": {
    "F1": ["標準", "境界"],
    "F2": ["有効", "無効化済み"],
    "F3": ["新規", "再開"]
  },
  "forbidden": [
    { "when": { "F2": "無効化済み", "F3": "再開" }, "reason": "無効化済みの対象は再開状態にならない" }
  ],
  "groups": [
    { "factors": ["F1", "F2"], "strength": 2 },
    { "factors": ["F1", "F2", "F3"], "strength": 3 }
  ]
}
```

`forbidden` は、`when` の条件がすべて一致する行を候補から外す。
ここでいう制約は、そもそも用意できない前提条件を表す。
通常の組み合わせとは別に試す無効な入力値はモデルに含めず、ケースと対応表に追記する。

`groups` を省略すると全因子のペアを対象にし、配列を指定すると、その因子群を指定した強さで調べる。
空文字や `null` など、配列以外の指定は入力エラーになる。
`[]` は各水準の確認のみを指す。
どの場合も各因子の1水準ずつを必ず確認する。
制約によってどの行にも出せない水準は `unreachableLevels` に出るので、仕様やモデルの誤りがないか確認する。

```sh
node /path/to/test-case-design/scripts/combinations.mjs model.json > combinations.json
node /path/to/test-case-design/scripts/combinations.mjs model.json --verify cases-rows.json > coverage.json
```

`combinations.json` には、有効な行の総数、選んだ行（`rows`）、強さごとの必要数・網羅数、未網羅の組が出る。
生成したDraftをケースの事前条件と手順まで突き合わせ、実際にケースが担う行から `cases-rows.json` を作る。
入力形式は `combinations.json` と同じ `{"rows":[{"id":"C01","values":{"F1":"標準","F2":"有効","F3":"新規"}}]}` とする。
`id` にはケースIDを使う。
選択行1件を複数ケースで分担する場合は、対応表に共同で満たすケースIDを残す。
`--verify` は全候補から必要な組を算出し直し、指定されたケース行が満たした組と照合する。
無効な行がある場合はエラーになり、未網羅なら結果を出して終了コード1を返す。
試験手順の内容と仕様との対応は、別途ケース本文を確認する。

因子数、候補の探索、必要な組の計算が上限に達した場合は網羅を報告できない。
因子群を機能や観点で分けて再計算し、分割をまたぐ組を対象にするかと、その理由を明らかにする。
