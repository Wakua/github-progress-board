# 並行して着手できる作業の一覧

オーケストレーター向けに、指定したマイルストーンでいま着手できる作業を、ブラウザーを使わずに調べる手順を示す。
出力は、ユーザーに着手する作業を選んでもらう一覧に使う。
GitHubは読み取るだけで、Issue、Project、担当は変更しない。
担当の重複、同じファイルを編集する作業の順序、期日への影響は判定しない。

## 実行

Node.jsと認証済みの`gh`を用意し、repositoryのフォルダーで実行する。

```sh
node scripts/list-parallel-work.mjs --repo owner/repository --project-id PVT_example --milestone 4
```

- `--project-id`は、担当、Status、作業進捗率を読むProjectのnode IDである。
  このrepositoryのIssueが登録されていないIDを指定すると、指定できるIDを表示して終了する。
- `--milestone`は、マイルストーンのURL（`/milestone/<番号>`）の番号である。
  該当がなければ、開いているマイルストーンの番号を表示して終了する。

## 出力

先頭は、[区切りの報告](development-workflow.md#作業の区切りで更新する)に合わせて、次の順に出す。

1. ゴール：マイルストーンの作業が属する目標の親Issue
2. 期日とマイルストーン
3. 取得時点（日本時間）
4. repositoryとProject

続けて、区分ごとに作業と担当を出す。
一覧に載るのは、マイルストーンの末端の作業と、その前提になる未完了の作業である。
前提は、[ガントの日程計算](milestone-gantt-calculation.md)と同じく、親Issueの前提と集約Issueの子まで展開する。
マイルストーンの完了した作業は、件数だけを出す。
閉じたマイルストーンは、区分を出さずに閉じていることだけを示す。

- 着手できる作業と作業中の作業にガントの日程がないときは、「日程なし」と理由を添える。
- `仕様`ラベルのIssueには、「仕様の決定」と添える。

## 区分

画面の[自分の作業と要対応](specification.md#自分の作業と要対応)とは区分が異なる。
例えば、Iterationが終了した作業も、次の条件に当てはまれば「着手できる」に入る。
未完了の作業は、次の表の上から順に調べ、最初に当てはまる区分に入れる。

| 条件 | 区分 |
| --- | --- |
| 完了したかを判定できない | 判断できない |
| 作業進捗率が100% | 受入などを待つ |
| 前提が循環している | 判断できない |
| [受入待ちの前提](#受入待ちの前提)の条件を満たさない未完了の前提がある | 待っている |
| Projectに未登録か取得できていない、Statusが`Todo`・`In Progress`以外、作業進捗率が未入力・不正、前提を確認しきれない | 判断できない |
| Statusが`Todo`で、Iterationの開始日が今日（日本時間）より後 | 待っている |
| Statusが`In Progress` | 作業中 |
| Statusが`Todo` | 着手できる |

IterationかEstimateがなくても、着手の可否は変わらない。
対象repositoryの外の作業はProjectを指定していないため、「Projectに未登録」と同じに扱う。

### 受入待ちの前提

前提の作業Issueが完了していれば、要求の受入前でも後続に着手できる。
前提の作業Issueが開いていても、作業進捗率が100%で、同じrepositoryのPR本文に `Closes #番号` があり、そのPRがmainにマージ済みなら、後続の着手条件を満たす。
main向けの未マージのPRに同じ `Closes #番号` がある場合は、開閉にかかわらず後続を「待っている」に残す。
分割提出の途中や関連Issueに使う `Refs #番号` は、着手判定の根拠に含めない。
`Refs` だけの既存の前提は、作業Issueで完了を確認できるまで後続が待つ。

PR本文の参照は行頭から1件1行で照合する。
参照の段落は、本文の先頭、空行の後、または単独のHTMLコメントを閉じた次の行から始める。

開いている前提自体は、作業進捗率が100%なら「受入などを待つ」に残る。
ガントの日程は[ガントの日程計算](milestone-gantt-calculation.md)の規則に従う。

## ガントの日程と着手判断をJSONで取得する

ガントチャート担当は、完了見込みや着手可能なIssueを別の処理へ渡すときに、次のコマンドを使う。
認証と引数は[実行](#実行)と同じである。

```sh
node scripts/gantt-summary.mjs --repo owner/repository --project-id PVT_example --milestone 4
```

成功時は標準出力にJSONを1行出す。
指定や取得に失敗したときは、理由を標準エラーに出して終了コード1を返す。

| 項目 | 内容 |
| --- | --- |
| `fetchedAt` | snapshotの取得時点。UTCのISO 8601文字列で返す |
| `dueDate` | マイルストーンの期日。未設定なら `null` |
| `completionForecast` | 計算の状態、依存関係による完了位置、完了までの下限と期日超過を返す。下限と期日超過の単位は平日の日数である。算出できない値は `null` |
| `readyIssues` | [区分](#区分)が「着手できる」Issueの参照、タイトル、担当。未完了の前提のうち着手できるIssueも含む |
| `criticalPath` | 余裕が0のIssueとクリティカルな依存の組。依存は前提、後続の順で並べる。日程を算出できない場合や将来日程がない場合は `null` |
| `missingInformation` | 日程の診断 `schedule`、担当別の下限に含められなかった作業と理由 `workload`、着手可否を判断できないIssueと理由 `start` |

Issueの参照は `owner/repository#番号` で返す。
`completionForecast.state` は `calculated`（算出済み）、`incomplete`（情報不足や循環）、`empty`（作業未登録）、`completed`（全作業完了）、`excluded`（マイルストーンがClosed）のいずれかである。
`dependencyFinish.date` は完了の日付、`fraction` はその日の開始からの割合を示す。
計算には取得時点の日本時間の日付を使う。
完了までの下限と期日超過の意味は[完了までの下限と期日](milestone-gantt.md#完了までの下限と期日)に従う。
