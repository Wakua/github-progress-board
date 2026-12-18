# ケースと試験の対応

各ケースの条件・操作・期待結果は[#296のケース一覧](../296/生成/ケース一覧.md)を参照する。
試験のリンクは、期待結果を検証するファイルを示す。
「#296の種別」は設計時の分類で、CI-07-7・CI-07-8とCI-10-1〜4の確認にはChromeを使う。
名前を組み立てて登録する試験も、JSONには実際の名前が出る。

| ID | #296の種別 | #296での照合 | 試験と、確かめる期待結果 |
| --- | --- | --- | --- |
| CI-01-1 | 単体 | 既存試験とIDの対応を確認 | [BOM付きCRLFのPICT入力は2行を読み、未知の列名を組み合わせに割り当てる](../../../tests/test-case-import-model.test.mjs)<br>ケースの数：2件（1行1ケース）。セルの文字列：コピーした文字列のまま |
| CI-01-2 | 単体 | 既存試験とIDの対応を確認 | [LFのExcel貼り付けで引用符内の改行、タブ、引用符を保つ](../../../tests/test-case-import-model.test.mjs)<br>ケースの数：2件（1行1ケース）。セルの文字列：コピーした文字列のまま |
| CI-02-1 | 単体 | 既存試験とIDの対応を確認 | [PICTの因子名がケースの項目名と同じでも組み合わせに初期対応する](../../../tests/test-case-import-model.test.mjs)<br>初期の対応：組み合わせ |
| CI-02-2 | 単体 | 既存試験とIDの対応を確認 | [BOM付きCRLFのPICT入力は2行を読み、未知の列名を組み合わせに割り当てる](../../../tests/test-case-import-model.test.mjs)<br>初期の対応：組み合わせ |
| CI-03-1 | 単体 | 既存試験とIDの対応を確認 | [対応づけた全列の値を登録内容に入れる](../../../tests/test-case-import-model.test.mjs)<br>対応した列の値：選んだ項目に入る |
| CI-03-2 | 単体 | 試験を追加 | [取り込まない列の値を登録内容から外す](../../../tests/test-case-import-model.test.mjs)<br>対応した列の値：選んだ項目に入る。取り込まない列の値：登録されない |
| CI-04-1 | 単体 | 既存試験とIDの対応を確認 | [状態を指定しない行も入力した手順と期待結果を保持する](../../../tests/test-case-import-model.test.mjs)<br>入力した手順・期待結果：そのまま登録内容になる |
| CI-04-2 | 単体 | 不足する検証を追加 | [手順と期待結果がそろわない行は入力値を保ったDraftになる](../../../tests/test-case-import-model.test.mjs)<br>状態：Draft。空の手順・期待結果：空のまま登録内容になる。入力した手順・期待結果：そのまま登録内容になる |
| CI-04-3 | 単体 | 試験を追加 | [手順と期待結果がそろわない行は入力値を保ったDraftになる](../../../tests/test-case-import-model.test.mjs)<br>状態：Draft。空の手順・期待結果：空のまま登録内容になる。入力した手順・期待結果：そのまま登録内容になる |
| CI-04-4 | 単体 | 不足する検証を追加 | [手順と期待結果がそろわない行は入力値を保ったDraftになる](../../../tests/test-case-import-model.test.mjs)<br>状態：Draft。空の手順・期待結果：空のまま登録内容になる |
| CI-05-1 | 単体 | 不足する検証を追加 | [行が空欄なら共通の手順と期待結果を使い、指定した優先度を保持する](../../../tests/test-case-import-model.test.mjs)<br>使う手順・期待結果：共通の入力。優先度：High。登録：できる |
| CI-05-2 | 単体 | 不足する検証を追加 | [手順と期待結果がそろっていても誤記した優先度を拒否する](../../../tests/test-case-import-model.test.mjs)<br>登録：拒否する |
| CI-05-3 | 単体 | 不足する検証を追加 | [共通入力も行の値もなければ、手順・期待結果・優先度が空のDraftになる](../../../tests/test-case-import-model.test.mjs)<br>使う手順・期待結果：空（Draft）。優先度：空。登録：できる |
| CI-06-1 | 単体 | 試験を追加 | [タイトルの上限500文字を保持する](../../../tests/test-case-import-model.test.mjs)<br>登録：できる |
| CI-06-2 | 単体 | 試験を追加 | [タイトルの上限を1文字超えた行を拒否する](../../../tests/test-case-import-model.test.mjs)<br>登録：拒否する |
| CI-06-3 | 単体 | 試験を追加 | [カテゴリの上限120文字を保持する](../../../tests/test-case-import-model.test.mjs)<br>登録：できる |
| CI-06-4 | 単体 | 試験を追加 | [カテゴリの上限を1文字超えた行を拒否する](../../../tests/test-case-import-model.test.mjs)<br>登録：拒否する |
| CI-06-5 | 単体 | 試験を追加 | [関連する仕様の上限2000文字を保持する](../../../tests/test-case-import-model.test.mjs)<br>登録：できる |
| CI-06-6 | 単体 | 試験を追加 | [関連する仕様の上限を1文字超えた行を拒否する](../../../tests/test-case-import-model.test.mjs)<br>登録：拒否する |
| CI-06-7 | 単体 | 試験を追加 | [手順の上限20000文字を保持する](../../../tests/test-case-import-model.test.mjs)<br>登録：できる |
| CI-06-8 | 単体 | 試験を追加 | [手順の上限を1文字超えた行を拒否する](../../../tests/test-case-import-model.test.mjs)<br>登録：拒否する |
| CI-07-1 | 単体 | 既存試験とIDの対応を確認 | [the two Excel epochs give the same calendar date and differ at their beginning](../../../tests/test-case-import-dates.test.mjs)<br>文字列の形：YYYY-MM-DD |
| CI-07-2 | 単体 | 既存試験とIDの対応を確認 | [the two Excel epochs give the same calendar date and differ at their beginning](../../../tests/test-case-import-dates.test.mjs)<br>文字列の形：YYYY-MM-DD |
| CI-07-3 | 単体 | 既存試験とIDの対応を確認 | [time and date-time formats keep values outside the two Excel serial ranges](../../../tests/test-case-import-dates.test.mjs)<br>文字列の形：HH:mm:ss |
| CI-07-4 | 単体 | 既存試験とIDの対応を確認 | [time and date-time formats keep values outside the two Excel serial ranges](../../../tests/test-case-import-dates.test.mjs)<br>文字列の形：HH:mm:ss |
| CI-07-5 | 単体 | 既存試験とIDの対応を確認 | [the two Excel epochs give the same calendar date and differ at their beginning](../../../tests/test-case-import-dates.test.mjs)<br>文字列の形：YYYY-MM-DD HH:mm:ss |
| CI-07-6 | 単体 | 既存試験とIDの対応を確認 | [the two Excel epochs give the same calendar date and differ at their beginning](../../../tests/test-case-import-dates.test.mjs)<br>文字列の形：YYYY-MM-DD HH:mm:ss |
| CI-07-7 | 単体 | 既存試験とIDの対応を確認 | [Excelの1900年方式で日付・時刻をプレビューから登録して再読込できる](../../../tests/test-case-import-browser-qa.mjs)<br>文字列の形：ミリ秒まで |
| CI-07-8 | 単体 | 既存試験とIDの対応を確認 | [Excelの1904年方式で日付・時刻をプレビューから登録して再読込できる](../../../tests/test-case-import-browser-qa.mjs)<br>文字列の形：ミリ秒まで |
| CI-08-1 | 単体 | 既存試験とIDの対応を確認 | [number formats distinguish date, clock, elapsed time, and ordinary numeric values](../../../tests/test-case-import-dates.test.mjs)<br>読んだ値：セルの保存値 |
| CI-08-2 | 単体 | 既存試験とIDの対応を確認 | [number formats distinguish date, clock, elapsed time, and ordinary numeric values](../../../tests/test-case-import-dates.test.mjs)<br>読んだ値：セルの保存値 |
| CI-08-3 | 単体 | 既存試験とIDの対応を確認 | [number formats distinguish date, clock, elapsed time, and ordinary numeric values](../../../tests/test-case-import-dates.test.mjs)<br>読んだ値：セルの保存値 |
| CI-08-4 | ブラウザー | 既存試験とIDの対応を確認 | [Excelの1900年方式で日付・時刻をプレビューから登録して再読込できる](../../../tests/test-case-import-browser-qa.mjs)<br>読んだ値：セルの保存値 |
| CI-08-5 | 単体 | 既存試験とIDの対応を確認 | [invalid Excel dates keep the original text](../../../tests/test-case-import-dates.test.mjs)<br>読んだ値：セルの保存値 |
| CI-09-1 | ブラウザー | 既存試験とIDの対応を確認 | [狭い画面でExcelの列を対応づけ、Draftをプレビューできる](../../../tests/test-case-import-browser-qa.mjs)<br>取り込む対象：選んだシートの行（1行1ケース） |
| CI-09-2 | ブラウザー | 試験を追加 | [2番目のワークシートからだけ1行ずつ登録候補を作る](../../../tests/test-case-import-browser-qa.mjs)<br>取り込む対象：選んだシートの行（1行1ケース） |
| CI-09-3 | ブラウザー | 既存試験とIDの対応を確認 | [Excel貼り付けの列対応と、差し替え失敗後のシート選択を確認する](../../../tests/test-case-import-browser-qa.mjs)<br>取り込む対象：なし（何も登録されない） |
| CI-09-4 | ブラウザー | 既存試験とIDの対応を確認 | [Excel貼り付けの列対応と、差し替え失敗後のシート選択を確認する](../../../tests/test-case-import-browser-qa.mjs)<br>取り込む対象：なし（何も登録されない） |
| CI-10-1 | 画面 | 不足する検証を追加 | [2件のプレビューで状態、追加先、未保存を確認する](../../../tests/test-case-import-browser-qa.mjs)<br>登録前の保存：何も登録されない。件数と状態：画面で確かめられる。Activeの追加先：指定できる |
| CI-10-2 | 画面 | 試験を追加 | [11件のプレビューで状態、追加先、未保存を確認する](../../../tests/test-case-import-browser-qa.mjs)<br>登録前の保存：何も登録されない。件数と状態：画面で確かめられる。11件目の内容：確かめられる。Activeの追加先：指定できる |
| CI-10-3 | 画面 | 不足する検証を追加 | [2件のプレビューで状態、追加先、未保存を確認する](../../../tests/test-case-import-browser-qa.mjs)<br>登録前の保存：何も登録されない。件数と状態：画面で確かめられる。Activeの追加先：指定する対象がない |
| CI-10-4 | 画面 | 試験を追加 | [11件のプレビューで状態、追加先、未保存を確認する](../../../tests/test-case-import-browser-qa.mjs)<br>登録前の保存：何も登録されない。件数と状態：画面で確かめられる。11件目の内容：確かめられる。Activeの追加先：指定する対象がない |
| CI-11-1 | 単体 | 不足する検証を追加 | [追加先を指定せずActiveとDraftを登録し、履歴だけを増やす](../../../tests/test-case-import-store.test.mjs)<br>ケースの登録：ActiveとDraftの2件。取込履歴：1件増える。計画に入るケース：なし |
| CI-11-2 | 単体 | 不足する検証を追加 | [実施条件のある下書きにActiveだけを追加し、履歴と未実施の組を作る](../../../tests/test-case-import-store.test.mjs)<br>ケースの登録：ActiveとDraftの2件。取込履歴：1件増える。計画に入るケース：Activeだけ。実施条件との組の結果：Not Run |
| CI-11-3 | 単体 | 試験を追加 | [実施中の計画へActiveだけを追加し、未実施の組と取込履歴を作る](../../../tests/test-case-import-store.test.mjs)<br>ケースの登録：ActiveとDraftの2件。取込履歴：1件増える。計画に入るケース：Activeだけ。実施条件との組の結果：Not Run |
| CI-11-4 | 単体 | 不足する検証を追加 | [実施条件のない下書きにActiveだけを追加し、取込履歴を作る](../../../tests/test-case-import-store.test.mjs)<br>ケースの登録：ActiveとDraftの2件。取込履歴：1件増える。計画に入るケース：Activeだけ |
| CI-12-1 | 単体 | 既存試験とIDの対応を確認 | [受付キーの再送では保存を一回分に保つ](../../../tests/test-case-import-store.test.mjs)<br>受付：同じ結果を返す。保存内容：1回分だけ |
| CI-12-2 | 単体 | 不足する検証を追加 | [受付キーの再送では保存を一回分に保つ](../../../tests/test-case-import-store.test.mjs)<br>受付：拒否する。保存内容：1回分だけ |
| CI-12-3 | 単体 | 既存試験とIDの対応を確認 | [保存途中の失敗から再送し、取込とケースを1回分だけ残す](../../../tests/test-case-import-store.test.mjs)<br>受付：成功する。保存内容：1回分だけ |
| CI-12-4 | 単体 | 既存試験とIDの対応を確認 | [受付キーの再送では保存を一回分に保つ](../../../tests/test-case-import-store.test.mjs)<br>受付：同じ結果を返す。保存内容：1回分だけ |
| CI-13-1 | API | 既存試験とIDの対応を確認 | [同じOriginの一括取込を受け付け、取込履歴を1件増やす](../../../tests/test-case-api.test.mjs)<br>応答：受け付ける。保存内容：取込が1件増える |
| CI-13-2 | API | 既存試験とIDの対応を確認 | [4MiBを超す一括取込を拒否し、データを変えない](../../../tests/test-case-api.test.mjs)<br>応答：大きさの超過で拒否する。保存内容：変わらない |
| CI-13-3 | API | 不足する検証を追加 | [一括取込を別Originから送ると拒否され、既存の取込とケースを保持する](../../../tests/test-case-api.test.mjs)<br>応答：送信元で拒否する。保存内容：変わらない |
| CI-14-1 | 単体 | 既存試験とIDの対応を確認 | [下書きだけで使う未実施ケースを確認の件数どおり取り消す](../../../tests/test-case-import-store.test.mjs)<br>対象ケース：一覧から隠れる。追加先の計画のケース：外れる。確認の件数：隠す1・外す1・残す0 |
| CI-14-2 | 単体 | 不足する検証を追加 | [別計画での利用だけがあるケースを残す](../../../tests/test-case-import-store.test.mjs)<br>対象ケース：残る。追加先の計画のケース：残る。ほかの計画：変わらない。確認の件数：隠す0・外す0・残す1 |
| CI-14-3 | 単体 | 不足する検証を追加 | [結果の記録だけがあるケースを残す](../../../tests/test-case-import-store.test.mjs)<br>対象ケース：残る。追加先の計画のケース：残る。記録した結果：そのまま残る。確認の件数：隠す0・外す0・残す1 |
| CI-14-4 | 単体 | 試験を追加 | [結果の記録と別計画での利用があるケースを残す](../../../tests/test-case-import-store.test.mjs)<br>対象ケース：残る。追加先の計画のケース：残る。記録した結果：そのまま残る。ほかの計画：変わらない。確認の件数：隠す0・外す0・残す1 |
| CI-15-1 | 単体 | 既存試験とIDの対応を確認 | [追加先なしの取込を隠す](../../../tests/test-case-import-store.test.mjs)<br>対象ケース：一覧から隠れる。確認の件数：隠す1・外す0・残す0 |
| CI-15-2 | 単体 | 既存試験とIDの対応を確認 | [実施条件のない下書きでケースを外して隠し、計画を残す](../../../tests/test-case-import-store.test.mjs)<br>対象ケース：一覧から隠れる。確認の件数：隠す1・外す1・残す0。追加先の計画：ケースが外れて残る |
| CI-15-3 | 単体 | 不足する検証を追加 | [削除済みの追加先の取込を隠す](../../../tests/test-case-import-store.test.mjs)<br>対象ケース：一覧から隠れる。確認の件数：隠す1・外す0・残す0 |
| CI-16-1 | 単体 | 既存試験とIDの対応を確認 | [下書きだけで使う未実施ケースを確認の件数どおり取り消す](../../../tests/test-case-import-store.test.mjs)<br>確定：取り消す |
| CI-16-2 | 単体 | 不足する検証を追加 | [確認後に結果だけを記録したら再確認を求める](../../../tests/test-case-import-store.test.mjs)<br>確定：取り消さず再確認を求める。変化した対象：残る |
| CI-16-3 | 単体 | 不足する検証を追加 | [確認後に別計画での利用だけを追加したら再確認を求める](../../../tests/test-case-import-store.test.mjs)<br>確定：取り消さず再確認を求める。変化した対象：残る |
| CI-17-1 | 単体 | 既存試験とIDの対応を確認 | [0件の計画を開き直し、同じケースの復元と元計画への明示追加を確かめる](../../../tests/test-case-import-store.test.mjs)<br>計画の名前・対象版・条件・履歴：残る。操作：できる |
| CI-17-2 | 単体 | 既存試験とIDの対応を確認 | [取消で0件になった実施中の計画を残し、完了を拒否する](../../../tests/test-case-import-store.test.mjs)<br>計画の名前・対象版・条件・履歴：残る。操作：できない |
| CI-17-3 | 単体 | 試験を追加 | [0件になった計画に別のActiveを追加し、同じ計画の実施を開始する](../../../tests/test-case-import-store.test.mjs)<br>計画の名前・対象版・条件・履歴：残る。操作：できる |
| CI-17-4 | 単体 | 既存試験とIDの対応を確認 | [0件の計画を開き直し、同じケースの復元と元計画への明示追加を確かめる](../../../tests/test-case-import-store.test.mjs)<br>計画の名前・対象版・条件・履歴：残る。操作：できる。戻るケース：同じIDと内容。復元後の計画のケース：自動では追加されない |
| CI-17-5 | 単体 | 試験を追加 | [空欄のDraftを同じIDと本文で復元し、0件の計画へ自動追加しない](../../../tests/test-case-import-store.test.mjs)<br>操作：できる。戻るケース：同じIDと内容。復元後の計画のケース：自動では追加されない |
| CI-17-6 | 単体 | 試験を追加 | [復元した取込を再び取り消しても0件の計画と履歴を保持する](../../../tests/test-case-import-store.test.mjs)<br>計画の名前・対象版・条件・履歴：残る。操作：できる |
| CI-18-1 | 単体 | 既存試験とIDの対応を確認 | [0件の計画を開き直し、同じケースの復元と元計画への明示追加を確かめる](../../../tests/test-case-import-store.test.mjs)<br>指定した計画：Activeのケースが入る |
| CI-18-2 | 単体 | 既存試験とIDの対応を確認 | [完了した元計画を変えず、別の計画へケースを追加する](../../../tests/test-case-import-store.test.mjs)<br>指定した計画：Activeのケースが入る。元の計画の結果と内容：変わらない |
| CI-18-3 | 単体 | 試験を追加 | [保管した元計画の内容と結果を変えず別の計画に追加する](../../../tests/test-case-import-store.test.mjs)<br>指定した計画：Activeのケースが入る。元の計画の結果と内容：変わらない |
| CI-18-4 | 単体 | 既存試験とIDの対応を確認 | [削除済みの元計画から別の計画にケースを追加する](../../../tests/test-case-import-store.test.mjs)<br>指定した計画：Activeのケースが入る |
| CI-19-1 | ブラウザー | 既存試験とIDの対応を確認 | [取込履歴から取消の件数を確認し、キャンセル・Escape・確定を区別する](../../../tests/test-case-import-browser-qa.mjs)<br>隠す・外す・残すの件数：実行前に示す。取込の状態：取り消される |
| CI-19-2 | ブラウザー | 試験を追加 | [取込履歴から取消の件数を確認し、キャンセル・Escape・確定を区別する](../../../tests/test-case-import-browser-qa.mjs)<br>隠す・外す・残すの件数：実行前に示す。取込の状態：変わらない |
| CI-19-3 | ブラウザー | 既存試験とIDの対応を確認 | [取込履歴から取消の件数を確認し、キャンセル・Escape・確定を区別する](../../../tests/test-case-import-browser-qa.mjs)<br>隠す・外す・残すの件数：実行前に示す。取込の状態：変わらない |
| CI-19-4 | ブラウザー | 既存試験とIDの対応を確認 | [名前だけの計画にPICTのケースを追加し、取り消しと復元を経て同じ計画へ戻せる](../../../tests/test-case-import-browser-qa.mjs)<br>取込の状態：復元して指定先に入る |
| CI-19-5 | ブラウザー | 試験を追加 | [元の計画が完了した取込を復元し、別の下書き計画を選んで追加する](../../../tests/test-case-import-browser-qa.mjs)<br>取込の状態：復元して指定先に入る |
| CI-20-1 | ブラウザー | 既存試験とIDの対応を確認 | [取込履歴から取消の件数を確認し、キャンセル・Escape・確定を区別する](../../../tests/test-case-import-browser-qa.mjs)<br>対象の取込：表示され、操作できる |
| CI-20-2 | ブラウザー | 既存試験とIDの対応を確認 | [非表示ケースから1件だけの取込履歴を開き、対象を復元する](../../../tests/test-design-coverage-browser-qa.mjs)<br>対象の取込：表示され、操作できる |

## 手動で確認するケース

次の2件は手元のPICT出力やExcelから実際にコピーしたときに、プレビューが元のデータと一致するかを確認する。
自動結果の対象は上の80件。

| ID | 操作 | 期待結果 |
| --- | --- | --- |
| CI-21-1 | PICTの出力からコピーして貼り付け、プレビューする | プレビュー：行の数と内容がコピー元と一致する |
| CI-21-2 | Excelのセル範囲（改行を含む）からコピーして貼り付け、プレビューする | プレビュー：行の数と内容がコピー元と一致する |
