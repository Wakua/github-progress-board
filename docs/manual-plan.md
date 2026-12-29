# 手動計画の作業期限とCLI

## 期限を設定する

ブラウザ保存のプロジェクトで、作業の詳細から「期間を作成して割り当てる」を開く。
期間名、開始日、終了日を入力して保存すると、終了日がその作業の期限になる。
他の作業も同じ期限にするには、各作業の詳細で同じイテレーションを選び「割当を更新」を押す。

期間だけを先に登録する場合は「イテレーション」または「登録・取込」から「期間を作成」を開く。
開始日と終了日を同じ日にすると1日分になる。

「イテレーション」で対象の期間を展開し、「期間を編集」から終了日を変更する。
保存前に、期限が変わる作業の件数を確認する。
1件だけ期限を変える場合は、その作業を別の期間に割り当てる。
「未割当」に戻すと期限は未設定になる。
作業名に書いた日付は使わない。

## 全作業ガントで確認する

ブラウザ保存の「今日の進捗」で「全作業ガント」を開く。
GitHubのリリースと併用する場合は「手動計画」を選ぶ。同じIssue番号でも、両方の作業をまとめない。

- 棒は割り当てた期間を示す。終了日が作業期限になる。作業名を選ぶと、担当、状態、期間、見積、前提と後続を確認できる。
- 「未割当」は期間を選んでいない作業、「期間未設定」は割り当てた期間の日付がそろっていない作業を示す。
  開始日か終了日が基準日から3,660日を超えて離れている場合も棒を描かず、「表示範囲外」と表示する。日付は詳細で確認できる。
- 期間の変更は「イテレーション」で行う。前提を登録しても、期間は自動で移動しない。

## ローカルのCLIを接続する

1. [起動手順](../README.md#起動と検証)に従い、計画を保存したブラウザで同じURLを開く。
   ホスト名やポートが違うと、保存場所も変わる。
2. プロジェクトを選び「登録・取込」で「CLI接続を許可」を押す。
   接続中に表示されるプロジェクトIDを控え、「接続キーをコピー」を押す。
3. 作業専用のPowerShell 7で次の例のIDを置き換え、一覧を取得する。
   接続キーはこの計画を読み書きできるため、チャットや作業記録に貼らない。

```powershell
$project = '対象のプロジェクトID'
$env:MANUAL_PLAN_TOKEN = (Get-Clipboard -Raw).Trim()
Set-Clipboard -Value ''
$plan = node scripts/manual-plan.mjs list --project $project | ConvertFrom-Json
$plan | ConvertTo-Json -Depth 10
```

既定の接続先は `http://127.0.0.1:4319`。
別のポートや `localhost` を使う場合は各コマンドに `--url http://localhost:4320` のように画面と同じ接続先を指定する。
クラウド版やリモート接続には対応しない。

## 期間を追加して作業に割り当てる

次の例は一覧で確認した1件を新しい期間に割り当てる。
更新時は対象のIDと一覧で取得した版を使う。
成功すると操作順の `ids` と更新後の `revision` が返る。

```powershell
$OutputEncoding = [Text.UTF8Encoding]::new($false)
$task = '対象の作業ID'
$period = '[{"op":"period.add","title":"準備","startDate":"2027-01-08","endDate":"2027-01-10"}]' |
  node scripts/manual-plan.mjs apply --project $project --revision $plan.revision | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '期間の登録結果を確認してください。' }
@(@{op='task.update';id=$task;iterationId=$period.ids[0]}) |
  ConvertTo-Json -AsArray -Compress |
  node scripts/manual-plan.mjs apply --project $project --revision $period.revision
```

`list` で目標（`goals`）、期間（`periods`）、作業（`tasks`）を再確認する。
各作業の `deadline` は割当先の終了日で、日付が決まっていなければ `null`。
`progress` は作業では完了条件の達成状況、目標では配下の作業と見積による集計を返す。

## 操作と項目

`apply` は標準入力からUTF-8のJSON配列を受け取る。
1回の上限は100操作で、リクエスト全体で128 KiBまで。
更新では対象の `id` と変更する項目を渡す。

| op | 指定する項目 |
| --- | --- |
| goal.add | `title` |
| goal.update | `id`、`title` |
| period.add | `title`、`startDate`、`endDate`。日付は YYYY-MM-DD |
| period.update | `id` と期間名、開始日、終了日のうち変更する項目 |
| task.add | `title`、`goalId`。任意で `status` と下の作業の更新項目も指定できる |
| task.update | `id` と `title`、`owner`、`estimatePoints`、`iterationId`、`criteria` のうち変更する項目 |
| progress.set | 作業の `id` と `status`、完了条件の番号 `criterion` と真偽値 `checked` の組、成果の記録 `evidence` のうち変更する項目 |

担当、見積、期間の割当は `null` で解除する。
`criteria` は完了条件の文字列配列で、全件を置き換える。
`criterion` は0から始まる。
登録時の状態は未確認 `unknown` と未着手 `todo` のどちらかを選ぶ。
省略時は未確認となり、着手候補に含めない。
未確認の作業は `progress.set` で未着手にしてから作業中 `active` に変える。
その後は確認待ち `review`、完了 `done` の順に進める。
完了条件をすべて確認してから確認待ちにし、成果を確認して完了にする。
進捗率は計算結果であり、任意の数値は登録しない。

`decisionId` がある作業は判断作業である。
CLIから変更できるのは担当、見積、期間の割当だけである。
画面で採用する内容と理由を記録すると、判断作業が完了し、元の作業の待ちが解ける。

## 競合と切断

- 画面の詳細を閉じてから更新する。
  一覧の取得後に計画が変わった場合は、最新の一覧と変更内容を照合してからやり直す。
  別タブが保存したときは、入力中の内容を控えて画面を再読込する。
- 操作のどれかが無効なら、その配列の変更はすべて取り消す。
  通信が途切れたときは保存済みの可能性があるため、再送前に一覧で確認する。
- 接続先のブラウザが従来の保存先に書き込む。
  サーバーは要求と結果を中継し、計画をファイルに保存しない。
  画面を閉じる、再読込する、別のプロジェクトを表示する、または30分が経過すると接続は終了する。
  作業後は画面で「切断」を押し、PowerShellで `Remove-Item Env:MANUAL_PLAN_TOKEN` を実行する。
