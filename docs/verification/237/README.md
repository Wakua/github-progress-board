# #237 開発側の確認

基点は main `ea913eace5cd58ad08555ff3d5566e92ecf81dbd`。テストケース作成スキルからDraftの取込表を作り、通常画面で確認・計画作成・結果記録へ進める。[スキルの入口](../../../.agents/skills/test-case-design/SKILL.md) · [操作と入力形式](../../../.agents/skills/test-case-design/references/board-workflow.md)

仕様から導いた今回の案、取込時の編集とIDの対応は[仕様から取込表まで](spec-to-import.md)を参照。4要求を[取込入力](cases.json)の6件で扱う。R-04は元計画が完了・保管・削除の各水準を独立したケースとして登録する。個別優先度、復元直後の状態、取消対象0件時の操作可否は判定に使わない。

## 起動と操作

試験担当が用意した隔離環境のURLを使う。別に再現する場合は、専用worktreeのルートで Node.js 24 を使う。次のコマンドは毎回一時領域を分け、ループバックに空きポートで起動する。

```powershell
$env:GPB237_QA_DIR = Join-Path ([IO.Path]::GetTempPath()) ("gpb237-qa-" + [guid]::NewGuid())
node --input-type=module -e 'import {join} from "node:path"; import {createProgressServer} from "./server.mjs"; const dir=process.env.GPB237_QA_DIR; const server=createProgressServer({repositories:[], dataDir:join(dir,"bugs"), testDataDir:join(dir,"tests")}); server.listen(0,"127.0.0.1",()=>console.log("http://127.0.0.1:"+server.address().port+"/testing/"));'
```

別のPowerShellから取込表を作る。

```powershell
$qaTable = Join-Path ([IO.Path]::GetTempPath()) ('gpb237-cases-' + [guid]::NewGuid() + '.tsv')
node .agents/skills/test-case-design/scripts/draft-import.mjs docs/verification/237/cases.json > $qaTable
Get-Content -LiteralPath $qaTable -Raw | Set-Clipboard
```

1. 「一括取込」→「Excel」で表を貼り、全件Draftであることを確認して登録する。再読込し、「補足」で製品ID・生成ID、事前条件、テスト種別、状態を確認する。
2. Draftが計画の候補に出ないことを確認する。使用するケースだけを通常画面で確認してActiveとして保存する。新しい計画で対象版・実施条件を設定し、確認済みのケースIDを追加する。
3. 計画の再読込で全件未実施を確認してから実施を開始する。ケースの操作に使う計画と、結果を記録する計画を分ける。実際に観察した結果を該当ケース・実施条件に保存し、表示を再読込する。

## 今回の開発検証

2026-12-15 06:21 JST、基点 `ea913eace5cd58ad08555ff3d5566e92ecf81dbd` の作業ツリー。Chrome 158.0.8127.108、ループバック、架空データ専用SQLiteで実施した。

1. Excel貼り付けで6件をDraft・Manualとして登録し、再読込で状態、備考の生成IDと区分、展開した事前条件を照合した。全Draftが計画の追加候補に出ないことを確認した。
2. 開発試験で使う6件を通常画面からActiveにし、結果記録用計画 `TP-1` の1実施条件へ追加した。再読込で同じ6製品ID、全件未実施を確認した。
3. 別の架空データを操作し、下表の結果を各ケースへ合格として保存した。計画 `TP-1` を再読込し、6件すべての判定と実施者・日時を照合した。

| 要求・生成ID | 結果記録先の製品ケース | 架空の対象を操作した結果 |
| --- | --- | --- |
| R-01・TC-19 | `TC-1` | 取込4の確認で隠す1・外す1・残す2を表示。取込先 `TP-4` だけに属していた結果未記録のA `TC-9` が一覧と計画から消えた。B `TC-10` の合格と実施者を画面で確認し、保存側で日時を含む結果と既存計画履歴7件の値を差分照合した。C `TC-11` の条件あり `TP-5` と条件なし `TP-6` への関連、別取込5とD `TC-12` のID・`TP-4` との関連を保存側で照合した。 |
| R-02・TC-20 | `TC-2` | 架空計画 `TP-2` は取消後に画面で0件。同じID・対象版・実施条件・既存履歴を保存側で照合し、別ケース `TC-8` を追加して同じ計画を実施中にできた。 |
| R-03・TC-21 | `TC-3` | 取消対象 `TC-7` を同じID・内容で復元。自動追加がないことを照合し、画面から指定先 `TP-3` へ追加した。同じIDと未実施を再読込後に確認した。 |
| R-04・S-D01-A | `TC-4` | 元計画 `TP-7` を完了にした。画面の「計画へ追加」で元計画は選択肢に出ず、復元した `TC-13` を `TP-8` にだけ追加できた。 |
| R-04・S-D01-B | `TC-5` | 元計画 `TP-10` を完了後に保管した。画面で元計画は選択肢に出ず、復元した `TC-15` を `TP-11` にだけ追加できた。 |
| R-04・S-D01-C | `TC-6` | 結果のない0件の下書き `TP-13` を通常画面から削除した。元計画は選択肢に出ず、復元した `TC-17` を `TP-14` にだけ追加できた。 |

R-04の完了・保管は、対象取り消し後に対照ケースだけの結果を通常画面から記録して準備した。3件とも復元直後の状態は今回の観察値としてActiveだった。ID・内容、復元時の自動追加なし、指定先の画面で「未実施」、保存側で実施者・日時が空、元計画の準備済み状態と非指定先の保持を各水準で照合した。試験を操作したChrome、ループバックのサーバーと一時SQLiteは終了・削除済み。

取込回帰8件、全体テスト987件、`npm run check` は成功。R-04は[定義した組](r4-rows.json)の全3組を機械点検した。先に実施した旧4件の開発確認ではTC-20とTC-21だけを結果に記録していた。今回は改訂した6件で新たに実施・記録した。[#235の先行製品試験](../235/screen-retrial-supplement.md#補完5件の製品試験)

TC-19の結果記録だけが確認後に増える経路、結果訂正履歴、空欄Draftの復元は今回の6件には含まない。取消対象0件時の操作可否と、復元直後の状態を仕様として決める判断も残る。開発側の確認とは別に、独立した4条件の通し確認とWakuaの受入判断が残る。
