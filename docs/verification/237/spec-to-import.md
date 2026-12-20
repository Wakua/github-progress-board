# 仕様から取込表まで

[今回の仕様入力](spec-input.md)を起点に、採用済みの4要求の範囲で [test-case-design](../../../.agents/skills/test-case-design/SKILL.md) を適用した。新たに作った案の保全先は[スキル出力](skill-output.md)。そこで得た観点・要因・案と、実施用に整えた[取込入力](cases.json)を次の対応で追える。副次的な観点を採用したり、優先度を確定したりする判断は行っていない。

| 要求 | 今回の案 → 取込入力のID | 条件と判定 | 既存資料を使った引き継ぎ |
| --- | --- | --- | --- |
| R-01 対象取込だけを取り消す | G-01 → TC-19 | 事前条件で対象取込のA・B・Cと別取込のDを区別。手順1で1/1/2、手順2でAだけ非表示・計画から除外、他のID・記録・関連を保持 | [#235のTC-19](../235/design-generated-cases.md#tc-19補完r2両種の計画関連と取込内訳を保持する)と補完5。今回、Aが編集可能な取込先Pにだけ所属し結果未記録と明記。未所属のAだと外す件数は0になる。[件数の実装](../../../server/test-case-import.mjs#L69) |
| R-02 同じ0件の計画で続ける | G-02 → TC-20 | 手順1で同じP・設定・履歴が残る。手順2〜3で別ケースを追加して同じPを開始する | [#235のTC-20](../235/design-generated-cases.md#tc-20-0件後も同じ計画で追加して実施を開始する)と今回の案を照合し、既存のJSON入力を維持 |
| R-03 復元した同一ケースを明示追加する | G-03 → TC-21 | 手順1〜2で取消・復元・自動追加なし、手順3で指定先だけに同じIDと未実施 | [#235のTC-21](../235/design-generated-cases.md#tc-21-復元した同一ケースを指定計画へ追加する)と今回の案を照合し、既存のJSON入力を維持 |
| R-04 元計画を利用できなくても再利用する | G-04-A/B/C → S-D01-A/B/C | 完了・保管・削除ごとに、手順1で同一ID・内容を復元し、手順2で元計画を選べないこと、手順3で指定先のみ同じID・未実施を確認 | [#235のS-D01](../235/four-level-cases.md#s-d01元計画が完了保管削除の場合の別計画への再追加)と[実測のR4-completed・R4-archived・R4-deleted](../235/product-qa-observations.json#L871)。完了・保管の準備は対照ケースだけに結果を用意し、削除は取消後の結果なし下書きで行う。旧実測で対照結果の用意に専用DBを用いた箇所は、登録用の手順では通常画面から準備する。 |

R-04は[組み合わせの入力](r4-model.json)と[選択行の対応](r4-rows.json)を保存した。TC-21の手順1をS-D01-A/B/Cの事前条件に各1回展開する。借用元ケースを先に実施する必要はなく、3件は別の架空データを使う。

1. 担当Codexが仕様から案を作り、R-04の3水準を[組み合わせ補助](../../../.agents/skills/test-case-design/scripts/combinations.mjs)で選択・点検した。ケース本文の選択・整理、既存入力の維持、借用元の指定は担当の作業。
2. [Draft変換補助](../../../.agents/skills/test-case-design/scripts/draft-import.mjs)がJSONを読み、共通準備・借用手順・入力差分・準備完了条件を事前条件に展開する。手順と期待結果を同じ番号にし、生成IDと区分を備考へ、`Manual` と `Draft` を別の列へ出す。
3. 通常画面からDraftを登録する。案のIDと製品ID、実施結果とその記録は[開発側の確認](README.md#今回の開発検証)で照合する。過去の製品試験は準備と観察の根拠として参照する。

```powershell
node .agents/skills/test-case-design/scripts/combinations.mjs docs/verification/237/r4-model.json
node .agents/skills/test-case-design/scripts/combinations.mjs docs/verification/237/r4-model.json --verify docs/verification/237/r4-rows.json
node .agents/skills/test-case-design/scripts/draft-import.mjs docs/verification/237/cases.json
```

## 出力を固定した版

基点は `ea913eace5cd58ad08555ff3d5566e92ecf81dbd`。仕様入力を2026-12-15 06:16 JST、生成原本・取込入力・QA用TSVを同日06:17 JSTに固定した。

| ファイル | SHA-256 |
| --- | --- |
| [仕様入力](spec-input.md) | `0777892b6eb31e300c1c382eadc23f9a64df9bd03fb9fd11ecf74853e95d21af` |
| [スキル出力](skill-output.md) | `ebc9f030868f2bcd52bc75c9aabe7f7334ceb8766b63c74a9a76902e00eba136` |
| [取込入力](cases.json) | `80429f26a44b40a32bc1ff22ebc14075d5aa4fd7a796f372b3a38a9a9028c286` |
| [適用したスキル本文](../../../.agents/skills/test-case-design/SKILL.md) | `f41bc77b70c4757488141464f5744534751014923778a65361cd44efd0ff71cb` |
| 変換スクリプトの標準出力を保存したQA用TSV | `ac4cedc63e138fa07459818c50e2b9eaf48ceb80ae43ddac99b84158db4fdd1a` |
