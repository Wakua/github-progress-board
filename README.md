# github-progress-board

要求を満たす品質の高いソフトウェアを、効率よく開発するためのツール。
決まったリリース日までに何をやり、何を次に回すか、公開してよいかを決める材料を示す。

| 領域 | 確認できること |
| --- | --- |
| 進捗管理 | 次の作業、人の手が要る作業、残りの作業と期日の差 |
| テスト管理 | 要求に対する未確認の箇所、テスト計画の進み具合 |
| バグ管理 | 報告されたバグの対応状況 |

進捗管理では、手動の計画と、GitHubから取得したIssue・PRの情報を扱う。
ブラウザ保存では、[作業期限の設定と手動計画のCLI](docs/manual-plan.md)も使える。

## 起動と検証

Node.jsを用意し、このフォルダーで次を実行する。
ローカル起動に外部パッケージのインストールは不要で、Node.js v24.19.0で動作を確認している。

```sh
npm start
```

ブラウザで <http://127.0.0.1:4319/> を開く。
ポートを変える場合は、起動前に `PORT` を指定する。
変更前に、[ローカル保存の範囲](docs/specification.md#保存の範囲)を確認する。

```sh
# bash・Git Bash
PORT=4320 npm start
```

```powershell
# PowerShell
$env:PORT = '4320'; npm start
```

PowerShellの環境変数は、そのウィンドウを閉じるまで残る。
既定のポートに戻すときは `Remove-Item Env:PORT` を実行する。

検証には次のコマンドを使う。
各検証の対象、ブラウザ検証、クラウド用ビルドは[開発と検証](docs/development.md#検証手順)を参照する。
Windowsで24系を使う場合は24.16.0以降にする。
それより前の版は、試験中のTCP接続でNodeが強制終了することがある（[修正](https://github.com/nodejs/node/pull/62561)）。

```sh
npm test
npm run check
```

## 使い方と仕様

最初の登録は[プロジェクトの登録](docs/usage.md#プロジェクトの登録)から始める。
利用前に[ローカル保存の範囲](docs/specification.md#保存の範囲)を確認する。

| 文書 | 内容 |
| --- | --- |
| [進捗管理の仕様](docs/specification.md) | 作業の分類、集計、期限、保存とGitHub snapshotの規則 |
| [マイルストーンのガントチャート](docs/milestone-gantt.md) | 依存関係、クリティカルパス、進捗率と日程計算の要件 |
| [ガントの日程計算](docs/milestone-gantt-calculation.md) | 内部の入出力、日付、依存関係、計算できない範囲 |
| [ガント画面の検討](docs/milestone-gantt-ui.md) | 操作の観察、表示候補、試作で確認した範囲 |
| [操作の説明](docs/usage.md) | 画面の構成と詳しい操作 |
| [GitHub snapshotの取得](docs/github-integration.md) | 自動取得の設定、JSONでの再取得と取込 |
| [利用場面](docs/use-cases.md) | ツールが助ける場面と画面の対応 |
| [開発と検証](docs/development.md) | 内部構造、試験の分担、ビルドと検証、実装状況、バージョン、公開対象 |
| [開発手順と実施記録](docs/development-workflow.md) | 着手から受入までの工程、証拠、提出前の照合 |
| [並行して着手できる作業の一覧](docs/parallel-work.md) | 着手できる作業・待っている作業を調べるコマンドと区分の規則 |
| [ガントの日程と着手判断をJSONで取得する](docs/parallel-work.md#ガントの日程と着手判断をjsonで取得する) | 指定したマイルストーンの完了見込み・クリティカルパス・着手可能なIssueなどを1行で取得するコマンド |
| [クラウド共有保存](docs/cloud-workspace.md) | 認証、端末間の共有、移行と障害時の操作 |
| [クラウドの本番確認](docs/cloud-release-verification.md#本番で残る確認) | 公開前に必要な確認と未確認事項 |
| [テスト計画の作成・変更](docs/test-plan-editor.md) | 対象版・実施条件とケースの選択、担当、完了・再開・履歴 |
| [テストケースの登録・編集](docs/test-case-editor.md) | ローカルDBへのケース保存、カテゴリ絞込み、競合時の操作 |
| [要求とテストの点検](docs/test-design-coverage.md) | 要因・水準と必要な組を、保存済みのケース・結果と照合 |
| [デシジョンテーブル](docs/decision-tables.md) | 原本と自動・手のケースの結果をWebで比較し、同じ入力版のExcelを書き出す |
| [テストケース作成の方針](docs/test-case-design.md) | テストレベルごとの対象、良いケースの基準、観点から組み合わせを絞ってケースを導く手順 |
| [要求からテスト結果までの設計手順](docs/test-process.md) | 要求ごとの検証の深さ、ケース、結果、次の確認を決める手順 |
| [バグ報告](docs/bug-reporting.md) | 報告の初期設定、GitHub登録、修正版の確認 |

## ライセンス

[MIT License](LICENSE)
