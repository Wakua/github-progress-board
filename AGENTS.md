# github-progress-board の作業規則

## 方針

- 進捗管理の鍵は、情報量を減らすこと。足すより削る。
  - UIには、利用者の判断と操作に必要な情報だけを表示する。
  - 機能紹介、画面の読み方、設計意図を説明する文章は常設しない。
  - 画面の文章は「半分にし、さらに半分にする」を目安に見直し、重複する説明を削る。
  - 操作に欠かせない説明は必要な箇所に短く示し、補足は詳細で確認できるようにする。
- 背景：要対応タブの試作で、1件が4〜5行（作業名、理由、操作の文、担当と期限）で、見出しと説明文もあった。これを1件1行（作業名と短い理由。例：「#6 予約一覧を作る　期限切れ」）に削ったところ、7件が1画面に収まり、Wakuaが「パッと目に入る」と評価した（2026-10-06）。情報が多いと、何をすればよいかが分からなくなる。

## 対象と検証

- 変更は[開発手順と実施記録](docs/development-workflow.md)に従い、工程ごとの証拠をIssue・PRから確認できるようにする。
- このリポジトリの目的は [README.md](README.md) を読む。
- 公開対象の条件は [公開対象](docs/development.md#公開対象) に従う。
- 仕様は [進捗管理の仕様](docs/specification.md)、実装状況は [開発と検証](docs/development.md#実装状況) を読む。
- 内部構造は [開発と検証](docs/development.md#内部構造)、起動と必須検証は [README.md](README.md#起動と検証) に従う。GitHub取得の設定は [取得手順](docs/github-integration.md) を読む。
- 試験を足す・変える・消すときは、[試験の分担](docs/development.md#試験の分担)に従う。
- 実際のGitHubデータを変更する機能は、接続先と操作範囲をユーザーが決めてから実装する。

## 報告する範囲

- 報告前に、今回の質問の対象と、継続して管理するプロジェクト全体の対象を区別する。
  直前の話題や直近で変更した機能だけを、プロジェクト全体として扱わない。
- 対象を明示しない「概要」「全体」「何がどうなっているか」という質問では、READMEの「使い方と仕様」とProjectの親目標を照合し、報告する領域を確認する。
  このプロジェクトでは進捗管理とバグ管理の両方を含め、領域が増減した場合は現在の資料に合わせる。
- ユーザーが「バグ管理の進捗」などと対象を指定した場合は、その領域について答え、冒頭で対象を示す。
  一領域の完了率や残作業を、プロジェクト全体の値として示さない。
- 全体の概要では、各領域の目的、できていること、残っていること、次に動く担当を同じ粒度で短く示す。
  特定の領域の詳しいIssue一覧から説明を始めない。
  状態・数値・図の示し方は、共通ルールの「進捗の伝え方」と有効なユーザー指定に従う。
- 送信前に、報告する領域の一覧と回答本文を照合する。
  情報を確認できていない領域は省略せず、「未確認」と必要な確認を示す。
  今回行ったのが調査・報告だけなら、その事実を実装が進行中であることと混同しない。

## UI設計

UIの構造や操作の流れは、観察、行動の整理、設計、試作の順に検討する。

1. 既存ツールの実画面を操作し、操作動画やデモを見て、操作前後の画面を記録する。出典と操作手順、または動画の時刻を添える。
2. 人が何を知りたくて、どの情報から何を判断し、次に何を操作するかを画面に対応させて整理する。観察した事実と推測は分ける。
3. 整理した行動を根拠に、情報のまとまり、表示順、詳細の開き方を設計する。
4. 試作でも同じ作業を行い、操作前後のスクリーンショットで表示と操作を確認する。画面の変更前後の画像は、[画像の規則](docs/screenshots.md) に従う。

静止画、操作デモ、実利用者の行動観察は区別する。確認できなかった操作は未確認として残す。他社サービスなどの観察記録は `references/` に保存し、Git管理しない。

UI変更の必須レビューと提出条件は、[UI/UXレビューの手順](docs/ui-ux-review.md)に従う。

## 並行作業とworktree

- 人とClaude・Codexは並行して作業する。エージェントは作業ごとに `git worktree add` で専用のフォルダを作り、その中でブランチを作って作業する。
- worktreeは共有のフォルダの外に作る。共有のフォルダと同じ階層に `github-progress-board-<作業名>` として作るか、エージェントが既定で使うworktreeの場所に作る。共有のフォルダで次のように作成する。

  ```sh
  git fetch origin
  git worktree add -b codex/<作業名> ../github-progress-board-<作業名> origin/main
  ```

- 共有のフォルダ（ユーザーが普段使うclone）では、エージェントはブランチを切り替えず、ファイルも編集しない。
- 共有のフォルダのローカルmainは、常にorigin/mainと同じにする。作業を始める前、PRのマージ後、mainを参照する前に `git fetch origin --prune` を実行し、遅れていれば `git merge --ff-only origin/main` で進める。この追従はファイルの編集にあたらない。進める前に `git branch --show-current` と `git status -sb` で、現在のブランチがmainであること、未コミットの変更とorigin/mainにないコミットがないことを確認する。満たさないときは、追従せずユーザーに報告する。
- 作業を始める前に `git worktree list` と `git status` で、他の作業と未コミットの変更を確認する。他の作業の変更を見つけたら編集を止め、ユーザーに報告する。
- worktreeでサーバーを起動するときは、他と重ならないポートを使う。指定方法は [README.md の起動と検証](README.md#起動と検証) に従う。
- PRのマージ後は、そのworktreeを `git worktree remove` で片付ける。

## IssueとGitHub Project

- 作業は [GitHub Project「github-progress-board 開発」](https://github.com/users/Wakua/projects/3) で管理する。
- 作業を始める前に、対応するIssueを選ぶか作る。Projectで、そのIssueの「担当」「Iteration」「Estimate」を設定する。計画外の急ぎの作業は「優先度」を「緊急」にする。
- Issueを作ったら、その場で、目標を表す親Issueの子Issueとして紐づける（紐づけていないIssueは、ボードの目標ごとの進み具合に入らない）。どの目標にも入らないIssueは、入らない理由をIssueの本文に書く。
  紐づけは `gh api -X POST repos/<owner>/<repo>/issues/<親の番号>/sub_issues -F sub_issue_id=<子のid>` で行う。`sub_issue_id` には、Issueの番号ではなく、`gh api repos/<owner>/<repo>/issues/<子の番号> --jq .id` で得るidを渡す。
- 着手の前提がある作業のIssueには、依存関係（blocked by）を登録する。
- Claude・CodexはGitHubのユーザーではないため、担当はAssigneeではなくProjectの「担当」フィールド（Wakua・Claude・Codex）で示す。
- ガント用の初期設定後は、作業Issueの登録時に[作業進捗率を入力する](docs/milestone-gantt.md#正本と更新の範囲)。
- 並列に始める作業の決め方は、[ガントの初版と更新](docs/development-workflow.md#ガントの初版と更新)に従う。
  新たに見つかった作業の記録先と、作業の区切りでProjectとガントを更新する担当は、[作業の区切りで更新する](docs/development-workflow.md#作業の区切りで更新する)に従う。
- IssueとPRの本文は「目的」から始め、誰が何をできるようになるかを書く。実装の手段は「手段」として分けて書く。
- PRの「目的」の先頭に、対応するIssueを `- #番号` の箇条書きで置く。GitHubがIssueのタイトルを表示する。
- PRの本文では、対応するIssueを `Closes #番号` か `Refs #番号` で示す。対応するIssueのないPRは作らない。
- PRは作業中はDraftにし、作業を終えてユーザーの承認を求めるときにReadyにする。承認待ちの定義と既定の上限は [承認待ちのPR](docs/specification.md#承認待ちのpr) に従う。ユーザーがツールで設定して指示で伝えた上限があれば、その件数を使う。
- Readyにする前に `gh pr list --state open --draft=false` で件数を確認し、上限に達していればDraftのまま待つ。待っていることはユーザーに伝える。
- PRをReadyにしたら、PRに「承認待ちの上限N件（ユーザー指定／既定）・承認待ちM件」とコメントする。ユーザーは画面の上限と照らして、AIが同じ上限を使ったかを確認する。
- リリースは2イテレーション（2週間）ごとにMilestoneで区切る。
  Milestoneの期日は、対象PRをmainにマージする期限とする。
- 対象PRをすべてマージし、mainでの検証を終えたら、期日前でもリリース用のPRで `package.json` と `package-lock.json` の版を更新する。
  版の規則は [バージョン](docs/development.md#バージョン) に従う。
- リリース用のPRのマージ後に、ユーザーの承認を得て、タグ `v<版>` とGitHub Releaseを作る。
  承認なしにタグやReleaseを作らない。
  Releaseの本文には、その版に含めた作業Issueの一覧を書く。
- 公開したら、ユーザーに公開版での受入確認を依頼する。
  利用者が公開版を受け入れた時点でMilestoneを完了とする。
  担当者は[受入と公開版の記録](docs/development.md#受入と公開版の記録)に従い、作業Issueの本文とMilestoneの説明を更新する。
- フィードバックはIssueにし、担当・Iteration・Estimateを設定して次のイテレーションに割り当てる。GitHubでClosedにしても、ユーザーの確認が済むまで受入完了としない。

## 文章とGit

- 文章を書く前に、共通ルール [文章の書き方](https://github.com/Wakua/writing-guidelines/blob/main/writing-guidelines.md)（private）を読む。
  返答、進捗報告、文書、Issue、PRに適用する。
  端末への配置は、共通リポジトリのREADMEに従う（配置先：`%USERPROFILE%\.codex\shared-rules\writing-guidelines\writing-guidelines.md`）。
  読めないときは、その旨を伝え、読んだものとして扱わない。
- 文書の変更をレビューするときは、共通ルールの [文書レビューの手順](https://github.com/Wakua/writing-guidelines/blob/main/writing-guidelines.md#文書レビュー) を適用する。
- ブランチ名は `codex/` で始める。コミット対象のファイルを個別に指定し、`git add -A` や `git add .` は使わない。
- PRは、ユーザーが対象PRを承認してからマージする。
- 別エージェントへの実装の委任やレビュー依頼は、ユーザーが明示的に求めた場合だけ行う。
