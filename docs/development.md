# 開発と検証

着手から受入までの進め方と証拠の残し方は、[開発手順と実施記録](development-workflow.md)に従う。

## 内部構造

| ファイル・フォルダー | 責務 |
| --- | --- |
| `dist/` | 手書きのアプリ本体。Git管理する |
| `dist/workspace.mjs` | 登録、projectIdによる境界、workspaceの検証とローカル保存 |
| `dist/engine.mjs` | 一つのプロジェクトの表示判断と集計 |
| `dist/github-snapshot.mjs` | snapshotの検証、REST adapter、古さの表示 |
| `dist/github-planning.mjs` | GitHubの計画情報の検証と集計 |
| `dist/github-schedule-data.mjs`・`dist/github-schedule-input.mjs` | ガント取得情報の検証と計算入力への変換 |
| `scripts/github-schedule-fetch.mjs` | 外部の前提・集約配下・祖先に必要な情報の追加取得 |
| `scripts/list-parallel-work.mjs` | [並行して着手できる作業の一覧](parallel-work.md)を出す読み取り専用のコマンド |
| `dist/github-planning-view.mjs` | GitHubの計画情報の表示 |
| `dist/release-gantt-model.mjs`・`dist/release-gantt.mjs` | 取得結果と日程計算をリリースタブへ接続 |
| `dist/gantt-chart.mjs`・`dist/gantt-axis.mjs` | ガントの時間軸、詳細、依存の追跡 |
| `dist/release.mjs` | リリースの割当と要対応の集計 |
| `dist/milestone-schedule.mjs` | Milestoneの日程、依存関係、余裕、担当重複の純粋な計算 |
| `dist/milestone-schedule-math.mjs` | 日程計算で使う十進演算と平日の座標変換 |
| `server/worker.mjs` | クラウドAPIと認証境界 |
| `server/cloud-db.mjs` | クラウドの保存境界 |
| `dist/cloud-workspace.mjs` | 画面側のクラウド保存確認と移行 |
| `tests/` | 表示判断、保存、APIのテスト |
| `samples/` | 架空のサンプル記録 |

クラウドでもworkspaceの検証とプロジェクト別集計を再利用する。
動作の規則は[進捗管理の仕様](specification.md)、取得処理は[GitHub snapshotの取得](github-integration.md)、クラウドの保存条件は[共有保存](cloud-workspace.md)を参照する。

### データ形式

ローカル保存キーは`progress-tool.workspace.v1`、直前バックアップは`.backup`、破損原本の退避は`.recovery`である。

workspaceの最上位は`schemaVersion`、`selectedProjectId`、`projects`を持つ。
各projectは`id`、`name`、`repositoryUrl`、`data`と任意の`githubSnapshot`、`approvalLimit`を持つ。
`approvalLimit`の条件は[承認待ちのPR](specification.md#承認待ちのpr)に従う。
既存v1データは移行せず読み込める。
Issueの出典識別にはprojectId、repository URL、entityId、Issue番号の組を使う。

snapshotにはprojectId、repository URL、取得日時、全ページの取得元URL、Issue/PRの種類・番号・URL・タイトル・状態・GitHub更新日時を保持する。
PRにはDraft・merge日時も保持する。
Issueには、本文を取得できたときだけ受入待ちの有無 `acceptancePending` を保持する。
本文がnullならfalse、未取得なら項目を省略する。
ClosedのIssueは、RESTの終了理由が `completed` なら `notPlanned: false`、`not_planned` なら `notPlanned: true` を保持する。
終了理由が不明なときとOpenでは項目を省略し、旧snapshotもそのまま読み込む。
識別にはrepository URL（大文字小文字を同一視）・種類・番号の組を使う。
Issue・PRの基本項目の見積・期限はnullを保持する。

任意の`planning`に親子Issue、Milestone、Projectの「担当」「Iteration」「Estimate」「Status」「優先度」、依存関係（blocked by）、紐づく開いたPR、`仕様` ラベルを保持する。
planningを含まない既存snapshotも読み込める。
任意の `planning.schedule` にガント計算用の取得情報を保持する。
形式・旧snapshotとの互換性・取得経路の違いは[ガント情報の取得と保存](github-integration.md#ガント情報の取得と保存)を参照する。
Issue本文からは[受入待ちの記録](#受入と公開版の記録)だけを読み、本文そのものは保存しない。
コメント、CI、レビュー、完了条件は取得しない。

## 試験の分担

試験の区分は、確かめる仕様から決める。
単体・結合・統合・システムの定義と確認先は[テストレベル](test-case-design.md#テストレベル)を参照する。
下の表は、動作を確かめるために使う試験の層を示す。

振る舞いごとに、確かめる層を一つ決める。
その振る舞いを観察できる、いちばん下の層で確かめ、上の層では下の層で確かめられないことだけを確かめる。
同じ規則を複数の層で確かめると、試験が増えるだけでなく、規則を変えるたびに複数の層の試験を直すことになるためである。

| 層 | 例 | 確かめること | 確かめないこと |
| --- | --- | --- | --- |
| 単体 | `dist/bugs/view.mjs`、`server/test-plan-store.mjs` の試験 | 判定、件数、表示する印、入力の検査、状態の遷移。値ごとに確かめる | — |
| API | `tests/test-plan-api.test.mjs` | HTTPでの受け渡し、接続元の制限、失敗と再送 | 単体で確かめた入力の検査を、値ごとに確かめ直すこと |
| 画面（擬似DOM） | `tests/support/bug-ui.mjs` を使う試験 | 画面の層で初めて観察できる振る舞い（日本語の変換中は検索しない、古い検索の応答を捨てるなど）と、描画と操作が単体の判定につながること。振る舞いごとに1件 | 単体で確かめた判定を、値ごとに確かめ直すこと |
| ブラウザー | `tests/*-browser-qa.mjs` | 実際のブラウザーで初めて観察できる振る舞い（フォーカスの戻り、スクロールの位置、表示の幅）と、利用者の一連の操作（一覧から絞り込み、詳細を開いて戻るなど） | 単体と画面で確かめた判定の細部 |
| 手のケース | [テストケース作成の方針](test-case-design.md) | 自動の試験がまだない操作、自動にできない操作、分かりやすさ | 自動の試験で確かめている内容 |

複数の機能が使う規則（絞り込みの重ね方など）は、その規則を持つ部品の単体の試験で一度だけ確かめる。
機能ごとの試験では、その機能に固有の条件だけを確かめる。

自動にできるが試験がまだない振る舞いは、手のケースで先に確かめてよい。
例えば、狭い画面で計画を選ぶとフォーカスが計画名へ移ることは、ブラウザーの試験で確かめられるが、試験がないうちは手のケースで確かめる。
リリースごとに繰り返し確かめる振る舞いは、それを観察できるいちばん下の層に自動の試験を足し、手のケースをDeprecatedにする。

### 試験を足す・消す

試験を足す前に、同じ振る舞いを守る試験を探す。
試験の目的は、どの不具合を検出できるかで比べる。
前提を確かめるだけの `assert` は目的に含めない。
試験名と本体から目的が分からないときは、追加時のコミットとPRを確認する。

| 条件 | 判断 |
| --- | --- |
| 同じ層で目的が一致する | 原則として既存の試験を直す。新しい試験のほうが狙った不具合を確実に検出できるなら、追加して既存の試験を消す |
| 上の層で確かめることをすべて下の層で確かめている | 上の層の試験を消す |
| 入力の違いで、確かめる境界値や分岐が異なる | 両方残す |
| 上の層の試験や利用者の操作で見つかった不具合を下の層の試験が見逃した | 再現できるいちばん下の層に試験を足す |

層の違い、将来経路が分かれる可能性、ほかの試験が変わったときの保険だけを理由に重複を残さない。

例えば、[添付の中断後に再送する試験](../tests/bug-upload-recovery.test.mjs#L75-L101)では、容量だけが上限を超える場合と件数だけが上限を超える場合を両方残す。
どちらもロック中は拒否（HTTP 413）、解除後は成功（HTTP 201）を期待する。
容量の判定が抜けても件数の試験は通り、件数の判定が抜けても容量の試験は通る。

- 期待値は仕様で定めた値などを直接書き、実装と同じ式や分岐で作らない。
- 見た目の指定値や、仕様にない内部処理の分け方・呼び出し順は固定しない。
  呼び出しの回数や順序が仕様なら確かめる。
- 試験名には、失敗したときに分かるように、守る振る舞いを書く。
  「AとBとC」のように複数の目的を並べるなら、目的ごとに試験を分ける。
- コメントには、期待値の根拠、どの経路を代表しているか、消すと何を確かめられなくなるかを書く。

既存の試験を消すときは、残す試験の名前とコメントも見直す。
削除は別のコミットにし、本文に理由と代わりの試験を書く。
PRにも代わりの試験を示す。

### 分岐網羅

製品のコードを変えたPRでは、試験を変えたかどうかにかかわらず、変えたファイルの分岐網羅を測り、PRに次を書く。

- 測定に使った試験
- 変えた条件式と分岐のうち、通っていないもの

ファイル全体の網羅率だけでは、今回変えた分岐を通ったかが分からないためである。
次の例は、`dist/bugs/view.mjs` を変えたときに、その単体の試験で測り、分岐ごとの記録をlcov形式でGit管理外のファイルへ書き出す。

```sh
node --test --experimental-test-coverage --test-coverage-include='dist/bugs/view.mjs' --test-reporter=spec --test-reporter-destination=stdout --test-reporter=lcov --test-reporter-destination=<Git管理外のファイル> tests/bug-github-view.test.mjs
```

書き出したlcovで、次の順に確かめる。

1. 変えたファイルが、lcovに含まれていることを確かめる。
   含まれていなければ、測定に使った試験がそのファイルを読み込んでいないため、試験を選び直す。
2. 変えた条件式が始まる行の実行回数（`DA:<行>,<回数>`）を確かめる。
   実行回数が0なら、その条件式のすべての分岐を、通っていない分岐として書く。
   一度も実行されていない関数の中や、実行されなかった外側のブロックの中にある条件式の分岐は、`BRDA` に記録されないためである。
   関数ごと実行されていないことは、関数の実行回数（`FNDA:<回数>,<関数名>`）が0であることでも分かる。
3. 条件式が始まる行が実行されていれば、`BRDA:<行>,<ブロック>,<分岐>,<通った回数>` のうち、通った回数が0または`-`のものを、通っていない分岐として書く。
   `BRDA` の行は分岐の範囲が始まる行であり、変えた行と一致しないことがある。
   そのため、差分の行番号で絞らず、変えた行を含む文の全体（複数行にまたがる条件式と、その分岐先のブロック）の範囲にある `BRDA` を見る。

通っていない分岐には、試験を足すか、確かめない理由を書く。
全体の網羅率にも、変えたコードの網羅率にも数値の目標を置かず、網羅率を上げるためだけの試験は足さない。
網羅率では、書かれたコードを通ったかだけが分かり、仕様にあるのに実装されていない動作は見つからないためである。

### 根拠

| 資料 | この節で使った内容 |
| --- | --- |
| [The Practical Test Pyramid](https://martinfowler.com/articles/practical-test-pyramid.html)（Ham Vocke、「Avoid Test Duplication」の節） | 上の層の試験で誤りが見つかり、下の層の試験が失敗しないときは、下の層の試験を書く。試験はできるだけ下の層で書く。上の層の試験は、下の層で確かめられない部分に絞る。下の層で確かめていて、上の層で追加の確認が得られない試験は消す |
| [テスト技術者資格制度 Foundation Level シラバス V4.0](https://jstqb.jp/dl/JSTQB-SyllabusFoundation_VersionV40.J02.pdf)（JSTQB、2.1.2節、5.1.6節） | 異なるテストレベルには、冗長性を避けつつ包括的にテストするための、それぞれの目的がある。テストピラミッドの下のレイヤーは小さく速い試験を多く持ち、上のレイヤーは少数の試験で大きな機能を確かめる |
| [Test case quality criteria](https://trustedinstitute.com/concept/istqb-ctal-ta/test-analyst-in-the-test-process/test-case-quality-criteria-content/)（ISTQB Advanced Test Analyst の解説） | 重複した試験は、情報を増やさずに費用を増やすため、消すかまとめる |
| [Code Coverage Best Practices](https://testing.googleblog.com/2020/08/code-coverage-best-practices.html)（Google Testing Blog） | すべての製品に当てはまる理想の網羅率はない。網羅されている部分より、網羅されていない部分に意味がある。網羅率を満たすためだけの価値の低い試験を足さない。この記事は変更ごとの網羅率に数値の目安も示しているが、このプロジェクトでは数値の目標を置かないと決めた |

## 検証手順

ローカル起動と基本の検証コマンドは[READMEの起動と検証](../README.md#起動と検証)に従う。

`npm test`は表示判断、保存・分離・復旧、snapshot、ローカルgh、共有保存、バグ報告APIを検証する。
共有SQLの試験はNodeのSQLiteを使う。
MCP出力契約の試験にはPythonとjsonschemaが必要であり、テスト環境のPATHからPythonを起動できるようにする。
`npm run check`はJavaScriptの構文と[画面画像の保存規則](screenshots.md#保存の規則)を検査する。
PRの判定表と根拠は[UIレビューのCI検査](ui-ux-review.md#ciによる検査)で確認する。
検査コードの回帰テストは`node --test tests/check-ui-review.test.mjs tests/run-ui-review.test.mjs`で実行する。
回帰テストはGitHubの応答を模擬するため、実際のAPI・権限・イベントの確認とは区別する。

### ブラウザ検証

起動済みサーバーに対して`npm run test:browser`を実行する。
接続先は`QA_BASE_URL`で指定する。
環境が提供するPlaywrightとChromiumを使い、場所を次の環境変数で指定できる。

```sh
PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs CHROMIUM_PATH=/path/to/chromium npm run test:browser
```

サンプルの表示確認と、破損・失敗を起こすQA用fixtureを区別する。
どちらも専用の一時ブラウザコンテキストで行い、利用者の保存領域を変更しない。

登録・保存とsnapshotの結果・画面は、既定で`/tmp/progress-tool-browser-qa/`に保存する。
イテレーションの結果は、OSの一時領域に実行ごとのフォルダーを作って保存する。
`QA_ARTIFACT_DIR`で保存先を指定できる。
バグ報告の検証は[バグ報告の確認範囲](bug-reporting.md#実装状況と未確認事項)を参照する。

### UI/UXレビュー

画面変更と試作の提出前の確認は、[UI/UXレビューの手順](ui-ux-review.md)に従う。

### ガントのHTML書き出し

書き出すHTMLに既存のガントの表示処理を埋め込む。
`dist/gantt-export-view.mjs` またはその依存を変更したら、`npm ci` 後に `npm run build:gantt-export` を実行し、生成した `dist/gantt-export-view.bundle.mjs` も変更に含める。
`npm run check:gantt-export` は生成し直した内容と保存済みのファイルを比較する。
クラウド用の `npm run build` でも先にこの検査を行う。
生成済みのファイルを使うため、ローカル起動に追加の依存はない。

保存後の操作は、同じ端末の別々のターミナルで、架空データ用サーバーを起動してからブラウザー試験を実行する。

```sh
node tests/gantt-review-server.mjs 4435
```

```sh
npm run test:browser:gantt-export
```

試験の接続先は既定で `http://127.0.0.1:4435/`。
別のポートを使う場合は、試験を実行するターミナルで `QA_BASE_URL` を指定する。
PlaywrightとChromiumの場所は[ブラウザ検証](#ブラウザ検証)に従って指定する。

### クラウドのビルドと隔離QA

実行時のnpm依存は0件、開発依存はesbuild・drizzle-kit・drizzle-ormの固定3件である。
`npm ci`後に`npm run build`を実行し、`dist/client`と`dist/server`を生成する。

`npm run preview:cloud`はloopback専用で、独立したローカルSQLiteと模擬cookie認証を使う。
隔離context間の共有を確認できる。
操作検証には次のコマンドを使う。

| 対象 | コマンド | 結果の保存先を指定する環境変数 |
| --- | --- | --- |
| 共有保存 | `npm run test:cloud:browser` | `CLOUD_QA_ARTIFACT_DIR` |
| 用意済み記録の初回取込 | `npm run test:prepared:browser` | `PREPARED_QA_ARTIFACT_DIR` |
| 仮見積 | `npm run test:estimates:browser` | `ESTIMATE_QA_ARTIFACT_DIR` |

共有保存の既定の保存先は`/tmp/progress-tool-cloud-browser-qa/`である。
本番の確認項目は[反映前の検証](cloud-release-verification.md#本番で残る確認)に従う。

## 実装状況

このリポジトリのデシジョンテーブルでは、設計と実施結果の正本を定め、WebとExcelで同じ入力を参照する。
各ファイルの役割は[デシジョンテーブルの入力](decision-tables.md#入力)に示す。
原本と2種類の結果は同じ読込処理でケースIDを照合する。
ローカルWebでは取得した入力版から表示とExcelを作り、CLIも同じExcel生成処理を使う。
Webの参照はテスト管理の保存データを変更しない。
今回収録した一括取込を使い、入力の読込、表示とダウンロードの一致、既存の記録の参照を確かめた。 [検証記録](verification/299/README.md)

ローカル機能は、[操作説明](usage.md)にある登録・編集と、[進捗管理の仕様](specification.md)にある表示・保存に対応する。
要対応タブの狭い画面は、[理由による絞り込みの観察](attention-filter-observation.md#操作結果)で確認した。
リリースタブは、[採用した表示・操作](milestone-gantt-ui.md#表示と操作の契約)で、取得済みsnapshotから日程と警告を表示する。
通常幅・狭い幅、依存追跡、取得失敗と再取得の確認範囲は[組込み検証記録](verification/128-gantt-integration.json)を参照する。

[日程計算の内部契約](milestone-gantt-calculation.md)に従う純粋関数は、日程、クリティカルパス、作業進捗率から求める残量、担当重複を計算する。
計算は `tests/milestone-schedule.test.mjs`、取得・変換は `tests/github-schedule-input.test.mjs`・`tests/github-schedule-fetch.test.mjs`、画面への入力は `tests/release-gantt.test.mjs` で検証する。
作業進捗率の実書込み後の再取得、利用者の独力操作、製品全体の受入は未確認である。
進捗率の未入力を0%として計算せず、不足する項目として表示する。

担当別の負荷の上限は、手動計画とGitHubの計画の画面で確認した。
変更前後の画面は `docs/screens/18/` にある。
幅の狭い画面は担当別の残りの折り返しだけを確認し、複数のProjectに登録したIssueの集計は未確認である。

クラウドの機能別の規則は、次の文書で定義する。

| 機能 | 文書 |
| --- | --- |
| 認証付きの保存・移行 | [共有workspace](cloud-workspace.md) |
| 同梱サンプルの取込 | [用意済み記録](prepared-workspace.md) |
| 見積案の登録 | [仮見積](estimate-proposals.md) |
| 作業行の指標 | [完了条件達成率](progress-visibility.md) |
| 本人限定のMCP | [MCP](sites-mcp.md) |
| 証拠付きの固定案 | [進捗記録の更新](progress-record-update.md) |
| Hosted MCPによるGitHub取得 | [snapshotの二経路更新](github-facts-sync.md) |

GitHubソースと隔離QAを確認している。
実環境の確認状況は[本番で残る確認](cloud-release-verification.md#本番で残る確認)、バグ報告の確認状況は[機能別の確認範囲](bug-reporting.md#実装状況と未確認事項)で管理する。

## 未実装・未決定事項

- 双方向同期、プロジェクト名・repository URLの変更や削除、イテレーションの新規登録、親子Issueの構造編集は未実装である。
- 手動の作業に緊急を指定する機能は未実装である。
  緊急の定義は[自分の作業と要対応](specification.md#自分の作業と要対応)に従う。
- 手動計画とGitHubの作業の統合・移行、明示された完了条件の取得は未決定である。
- [次にすることの区分](specification.md#次にすることの区分)は、人が付けてコピーする範囲を実装した。
  次の項目は未実装・未決定である。
  - 「終わっている」「別のブランチで作業中」「やったはず」をPRの状態から推定する範囲と、根拠の取得元。
  - 「後回しでよい」の理由と見直す時期、「他の人に渡す」の相手など、区分ごとの補足の保存。
  - 手動計画の作業への区分。
  - 区分を、要対応タブの理由と同じ語で扱うか。
  - 利用者が実際の一覧で区分を使い、過不足を判断する。
- 子Issueを持つIssue自身に独立した作業量がある場合は、作業Issueへ分ける運用か、別の集計規則を採用するかを接続前に決定する。
- 同じ担当者が複数のプロジェクトを兼務するときの、担当別の負荷の合算は未実装である。
  担当者名と期間をプロジェクトの間で対応づける規則が決まっていない。

## 受入と公開版の記録

### 要求ごとの受入

要求は、利用者が達成したいことと、その達成を確かめる受入条件を一緒に判断できる単位とする。
要求を設計する担当は、要求仕様を決めるときに、実装に着手する前に受入条件を要求のIssueに記す。
受入待ちと受入結果も同じIssueに記録する。

| 要求の範囲 | 記録先 |
| --- | --- |
| 一つの作業で要求が完結する | その作業Issue |
| 複数の作業が必要で、目標全体を一度に受け入れる | 目標の親Issue |
| 複数の作業が必要で、同じ目標のほかの成果と別に受け入れる | 目標の配下に置く要求のIssue |

複数の作業を含む要求は、要求のIssueから各作業Issueを参照できるようにする。
利用者が細部も確認したいと指定したら、要求を設計する担当がその内容を受入条件に加える。

作業担当は、各受入条件に対応する[システムテストのケース](test-case-design.md#テストレベル)を受入の依頼までに用意する。
ケースには、事前条件、操作手順、観察できる期待結果を記し、要求のIssueからたどれるようにする。
UI変更を含む要求は、受入を依頼する前に[ブラインドチェックの記録](development-workflow.md#受入前のブラインドチェック)を確認する。
要求に含まれる作業がすべて公開版で使えるようになったら、要求を設計する担当がケースをまとめ、要求全体の受入を利用者に一度に依頼する。
利用者は公開版でケースを実施し、要求仕様を満たすかを確認する。
要求を設計する担当は、対象版、確認結果、利用者の回答への参照を要求のIssueに記録する。

### 作業担当とレビューによる確認

要求仕様を変えない作業と、要求仕様を変える作業のうち受入条件に含まれない細部は、作業担当が検証し、別担当のレビューで確認を終える。
要求仕様を変えない作業には、仕様どおりに直す修正、表示崩れの修正、性能改善、試験や内部の整理が含まれる。
作業担当はPRに、修正前の動作を再現する手順と修正後の確認結果を残す。
再現する不具合がない試験や内部の整理では、変更の影響を確かめる手順と結果を残す。
要求の受入の有無にかかわらず、[マージの承認と委任](development-workflow.md#マージの承認と委任)に従ってマージする。

別担当のレビューが済み、必要な変更がすべてmainに入ったら、作業担当は作業の完了条件を確認し、作業IssueをClosedにする。
[Projectの更新担当](development-workflow.md#ガントの初版と更新)は、同じ区切りで作業IssueのStatusをDoneにする。
要求の公開版受入が残る場合も、この時点で作業Issueを閉じる。

一つのPRで作業を完了する場合は、原則として本文に `Closes #番号` を使う。
分割提出で作業が残るPRには `Refs #番号` を使う。
PRのマージで作業Issueが閉じた場合は、作業担当がその状態を確認する。

### 公開版と進捗画面の記録

リリース担当はGitHub Releaseを公開したら、対象のMilestoneの説明に公開版のURLを記録する。
受入が済んでいない要求がある間は、Milestoneの説明に `受入: 確認中` を独立した1行で記録する。
要求を設計する担当は、受入を依頼する要求のIssueの本文に `受入: 確認待ち` と `公開版: <GitHub ReleaseのURL>` をそれぞれ独立した1行で記録する。
作業Issueには、そのIssueが要求の記録先を兼ねる場合に限って待ちの行を付け、Closedになった後もその本文で受入待ちを追う。

たとえば、一覧と詳細をそろえて一つの要求を満たす場合は、作業ごとにIssueを閉じ、受入待ちの行は目標の親Issueに記録する。
再試行を一つの作業で使えるようにする要求なら、マージで閉じた作業Issueが受入の記録先になる。

リリース一覧では、Milestoneと要求のIssueの公開版の行が、同一repositoryの同じタグを指すときに受入待ちを数える。
作業の所属リリースと公開版が異なる場合は、公開版のリリースに受入待ちを載せる。
集約した要求の配下に同じ版の受入待ちが記録されていても、その要求を1件と数える。
対象版を含む受入待ちの記録があれば、単独の作業IssueもClosedやDoneにかかわらず数える。

要求を設計する担当は、受入または差戻しの結果を要求のIssueに記録し、そのIssueの待ちの行を削除する。
差戻しの場合は同じIssueに残作業も記録する。
修正版で再確認を依頼するときは、対象版と待ちの行を更新する。
引用・コード・HTML内の行は例として扱う。
受入行や公開版の行が重複・矛盾している場合も集計から外す。
作業Issueを閉じたこと、PRをマージしたこと、作業進捗率から要求の受入を判定しない。

公開版の対象の要求がすべて受入済みになり、対象作業のレビューと取り込みが済んだら、リリース担当はMilestoneの説明の受入行を `受入: 済` にし、判断の根拠を別の行に残す。
これで進捗管理のリリース一覧では「完了」になる。
たとえば次の記録では、公開版 `v1.4.0` の計画が受入済みになる。

```text
受入: 済
公開版: https://github.com/example/booking/releases/tag/v1.4.0
```

実際の説明にはコード枠や引用を付けず、それぞれ1行に書く。
版番号はMilestone名とは別に決める。
画面で「GitHubを再取得」すると記録が反映される。

## バージョン

現在の版は `0.10.0` である。
版の正本は`package.json`と`package-lock.json`の`version`で、一致を単体テストで検査する。
画面には表示しない。

- Milestone名は作業範囲を表す。アプリの版は、直前に公開した正式版と今回の変更内容から決める。
  機能を追加するときは2番目の数字を1上げ、3番目を0に戻す（例：`0.1.1` → `0.2.0`）。
  修正だけのときは3番目の数字を1上げる（例：`0.2.0` → `0.2.1`）。
- `1.0.0`は、保存データの形式が安定したとユーザーが判断したときにする。
  それまでは`0.`で始め、仕様の変更で互換性が変わることがある。
- 版の番号はアプリの版であり、保存データの`schemaVersion`とは別である。

リリースの周期、承認、タグとReleaseの作成手順は[作業規則](../AGENTS.md#issueとgithub-project)に従う。

## 参考

- [Asanaのプロジェクト表示](https://asana.com/features/project-management/project-views)：作業名と属性を列でそろえる一覧。
- [Linearの表示設定](https://linear.app/docs/display-options)：一覧の属性表示と、対象から詳細を開く構成。
- [GitHub Projectsの表示](https://docs.github.com/en/issues/planning-and-tracking-with-projects/customizing-views-in-your-project)：テーブル形式による項目の表示。

## 公開対象

公開対象の文書・ソース・テスト・サンプルには、実際の活動を推測できるプロジェクト名、利用製品、制作内容、作業計画、公開サイトのURL、非公開repositoryの参照、個人の情報を含めない。
サンプルは実際の活動と無関係な題材で作り、実際の報告や添付本体、他社サービスの画面は公開しない。
観察資料の保存は[UI設計の規則](../AGENTS.md#ui設計)、本ツールの画面画像は[画像の保存規則](screenshots.md)に従う。

次の利用製品は例外として記載する。

- ChatGPT Sites：クラウドモードの認証と保存先。
  コード・画面・文書に記載してよい。
- Claude・Codex：開発の作業手順と担当。
  AGENTS.md・CLAUDE.md・README・ブランチ名・テストの担当者名に記載してよい。

公開版は整理後のファイルから履歴を引き継がずに作成し、最初のコミットに個人の氏名・メールアドレスを含めない。
公開前に、新しいrepositoryの全ファイルと履歴を再確認する。
