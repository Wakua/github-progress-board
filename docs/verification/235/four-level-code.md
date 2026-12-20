# 既存試験を読んで確認した範囲

対象版は `9116fb693a5c5a485f0ce53a75fc5335c3fe16fb`。
以下は観点の十分性の確認に使う記録である。
ケースの期待結果の根拠は [再試行の仕様](four-level-input.md) に記載した仕様。

| ID | 読んだ箇所 | テストが確かめること | この調査で確認できていないこと |
| --- | --- | --- | --- |
| E1 | `tests/test-case-import-model.test.mjs`、PICT・Excelの変換のテスト | 取込モデル単体で、列対応、文字列、入力制約を確認 | 取り消し対象を選ぶ判定をモジュールの単体テストで直接確認した箇所。列変換の十分性は今回の範囲外 |
| E2 | `tests/test-case-import-store.test.mjs` 38・74・94・106・119・132行のテスト | 取込・ケース・計画の保存処理をSQLiteと組み合わせ、対象・件数、記録済み結果と実施条件なしの別計画による保護、確認後に対象が変わった時の拒否、空の計画の情報保持、同じIDと内容の復元、完了済み・削除済みの元計画から別計画へ追加できることを確認 | 未実施のまま実施条件ありとなしの別計画で同時に使うケース、保管済みの元計画からの再追加を取り消しと組み合わせた専用の確認 |
| E3 | `tests/test-case-api.test.mjs` 58行のテスト | 画面側のリポジトリを実際のローカルHTTPと保存処理につなぎ、取込履歴のIDと、取消確認の取り消す件数1を確認 | この内部HTTP試験で除外・保持の件数、確認後に対象が変わった際の取消送信、復元送信の応答を直接確かめる箇所 |
| E4 | `tests/test-case-import-browser-qa.mjs` 68行のテスト | ブラウザーで確認画面の「一覧から隠す」「計画から外す」「残す」の件数とEscape後のフォーカスを確認。下書き計画を保存し、全件を取り消して0件の計画を開き、復元後に同じ計画へ再追加する流れを検証。計画内のID、結果件数、履歴も確認 | 取り消し確認を表示した後に対象を変えるブラウザーの挙動、元の計画が使えない場合に別の計画へ移す一連の操作 |
| E5 | `tests/test-case-import-browser-qa.mjs` 218行のテスト | ブラウザーの確認で「隠す1・外す1・残す2」、実行後に「1件を取り消しました · 2件を保持」を確認。保存側で記録済み結果と条件なしの別計画が保たれたことを照合 | 通常計画と条件なしの下書きで同時に使う場合、取り消す対象が0件の場合の操作可否 |

2026-12-02（JST）に、E1〜E3のファイルを含む3ファイルを `node --test tests/test-case-import-model.test.mjs tests/test-case-import-store.test.mjs tests/test-case-api.test.mjs` で実行した。
23件が成功した。
4区分を反映した試行では、E4とE5のテストコードを読んで確認範囲を把握した。
要求仕様からの見直しでは、E4とE5を含む既存の一括取込ブラウザー試験を、隔離した一時データとChromiumで再実行した。
2026年12月2日（JST）に、`node --test tests/test-case-import-browser-qa.mjs` の4件が成功した。
対象版は上記の製品の版と同じである。
この実行で使ったE4・E5の画面操作と保存側の検証の内訳は[要求と既存試験の対応](requirements.md#要求成功条件既存のシステムテスト)に示す。
追加のDraftは未実施である。


### テストコードの参照先

- E1 [取込モデルのテスト](https://github.com/Wakua/github-progress-board/blob/9116fb693a5c5a485f0ce53a75fc5335c3fe16fb/tests/test-case-import-model.test.mjs)
- E2 [取込と保存のテスト](https://github.com/Wakua/github-progress-board/blob/9116fb693a5c5a485f0ce53a75fc5335c3fe16fb/tests/test-case-import-store.test.mjs#L38)
- E3 [ローカルHTTPのテスト](https://github.com/Wakua/github-progress-board/blob/9116fb693a5c5a485f0ce53a75fc5335c3fe16fb/tests/test-case-api.test.mjs#L58)
- E4・E5 [取り消しのブラウザーテスト](https://github.com/Wakua/github-progress-board/blob/9116fb693a5c5a485f0ce53a75fc5335c3fe16fb/tests/test-case-import-browser-qa.mjs#L68)


### 生成後に読んだ実装

取り消せる件数が0の場合に「取り消す」を無効にし、取り消しの送信後に確認用の値が変わっていた場合は件数を読み直す処理を確認した。
現行仕様は対象が変わった場合の再確認を定めている。
0件時のボタン状態や、どの方法で再確認を促すかは仕様からは確定できない。[取り消し確認の実装](https://github.com/Wakua/github-progress-board/blob/9116fb693a5c5a485f0ce53a75fc5335c3fe16fb/dist/testing/case-import-view.mjs#L277)
