# 画面・仕様・コードの用語対応表

既存の表示や識別子を引用するときは原文を保つ。

## 「確認待ち」は何を待つか

| 用語 | 使い分け | 画面の表示・記録 | コードの識別子 | 定義先 |
| --- | --- | --- | --- | --- |
| 確認待ち | 手動の作業で成果を確認する | 作業の状態「確認待ち」 | [`statusLabel`](../dist/engine.mjs) の `review` | [自分の作業と要対応](specification.md#自分の作業と要対応) |
| 承認待ちのPR | 承認待ちの件数を上限と比べる | 「承認待ちのPR」 | [`approvalQueue`](../dist/github-snapshot.mjs)（`state` が `open` で `draft` が `false`） | [承認待ちのPR](specification.md#承認待ちのpr) |
| 確認待ち（GitHubの作業区分） | 作業に紐づくReadyのPRを探す | 「自分の作業」の「確認待ち」、理由「承認待ちのPR #12」 | [`githubWorkCategory`](../dist/github-work.mjs) の `group` が `review` | [GitHubから表示する計画](specification.md#githubから表示する計画) |
| 確認待ち（開発とテストのガント） | 開発の行で確認を待つ作業を数える | 「確認待ち」 | [`buildStatusGantt`](../dist/status-gantt-model.mjs) の `counts.review` | [開発とテストのガント](milestone-gantt.md#開発とテストのガント) |
| 受入待ち | 利用者が公開版で要求を確かめる | 要求のIssue本文に独立した1行 `受入: 確認待ち`、画面では「受入待ち」 | [`issueAcceptanceRecord`](../dist/release-lifecycle.mjs)、`acceptancePending`、`acceptanceReleaseUrl` | [公開版と進捗画面の記録](development.md#公開版と進捗画面の記録) |

手動の作業では状態を、GitHubの作業では理由のPR番号を手掛かりにする。
それでも成果の確認とPRの承認を取り違える場合は、表示名の変更を検討する。

「確認待ち」の作業件数と承認待ちのPR件数は一致するとは限らない。
たとえば、作業が「要対応」なら、承認待ちのPRがあっても「確認待ち」には並ばない。

リリース一覧は公開版ごとに受入待ちの要求を数える。
詳しくは[記録先と集計範囲](development.md#公開版と進捗画面の記録)を確認する。
Milestoneの説明の `受入: 確認中` は、リリース全体の「受入確認中」を示す（[`releaseLifecycle`](../dist/release-lifecycle.mjs)）。

## Issueの役割と親子関係

| 用語 | 使い分け | 画面の表示 | コードの識別子 | 定義先 |
| --- | --- | --- | --- | --- |
| 要求のIssue | 受入条件と結果の記録先を探す | リリース一覧の「受入待ち」の件数から開く | 専用の種別は設けず、`acceptancePending` に受入待ちの有無を保持する | [要求ごとの受入](development.md#要求ごとの受入) |
| `[Hub]` 親Issue | 配下の作業をまとめる。親子関係はIssue名の接頭辞で判定しない | 最上位の親は「目標」。例：`[Hub] 予約` →「予約」 | [`githubPlan`](../dist/github-planning.mjs) の `goals`、`issues[].parent`、`issues[].childCount`。表示名は `issueTitle` | [GitHubから表示する計画](specification.md#githubから表示する計画) |
| 作業Issue | 見積や担当を割り当てる | 「作業」。子のない単独Issueも含む | [`githubPlan`](../dist/github-planning.mjs) の `tasks`（`childCount === 0`） | [親子Issue](specification.md#親子issue) |

## 作業量と完了条件

| 用語 | 使い分け | 画面の表示 | コードの識別子 | 定義先 |
| --- | --- | --- | --- | --- |
| 作業進捗率 | 見積に対する残りの作業量を求める | Projectとガントの「作業進捗率」 | [`SCHEDULE_FIELDS.workProgressPercent`](../dist/github-schedule-data.mjs) | [作業進捗率](milestone-gantt.md#作業進捗率) |
| 開発完了率 | 「全作業」は完了した作業の件数の割合、「開発とテスト」は完了作業のEstimateの割合を見る | 「開発完了率」 | [`buildCountSummary`](../dist/gantt-count-model.mjs) と [`buildStatusGantt`](../dist/status-gantt-model.mjs) の `percent` | [全作業の件数と予測](milestone-gantt.md#全作業の件数と予測)・[開発とテストのガント](milestone-gantt.md#開発とテストのガント) |
| 完了条件達成率 | 手動の作業で達成した条件の割合を見る | 「完了条件 50%」「達成 1/2件」 | [`criteriaProgress(task).percent`](../dist/engine.mjs) | [作業一覧の完了条件達成率](progress-visibility.md#表示) |

## テストレベル

[テストレベルの定義](test-case-design.md#テストレベル)に従い、期待結果で使い分ける。
区分専用の画面表示や識別子はないため、[今日の候補](specification.md#今日の候補)を例に、確認対象の表示と識別子を示す。

| 用語 | 使い分けの例 | 関連する表示 | 確認対象の識別子 |
| --- | --- | --- | --- |
| 単体 | 期限の3日前には残り3日、4日前には `null` を返すか | あと3日 | [`githubNearDeadlineDays`](../dist/github-work.mjs) |
| 結合 | 作業区分と期限の判定結果を使って候補を絞るか | 作業中 | [`githubWorkCategory`](../dist/github-work.mjs) → `githubMyWork`（`todayOnly`） |
| 統合 | ボタンを押すと一覧が絞られ、もう一度押すと元に戻るか | 今日の候補 | [`data-today-candidates`](../dist/github-planning-view.mjs) |
| システム | 担当者が今日取り組む作業を選べるか | 自分の作業 → 今日の候補 | [`renderGithubWork`](../dist/github-planning-view.mjs) の担当絞り込みと候補一覧 |
