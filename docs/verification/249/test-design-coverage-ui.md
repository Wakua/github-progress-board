# 要求の不足から要因とケースへ戻る画面案

[作業Issue #249](https://github.com/Wakua/github-progress-board/issues/249)の設計案。
テスト担当者は要求を選び、何が足りないかを見て、補うべき要因・水準・ケースへ移る。
2026年12月12日（JST）、Wakuaが画面設計の根拠に使うことを承認した手順案を適用した。
[#248の手順案と対象版](https://github.com/Wakua/github-progress-board/blob/1cb0fe7ceca7a09a2d1cfd45a6217c9100a112fe/docs/test-process.md#ボード設計への受け渡し)

## 観察した操作と設計への反映

| 何を知りたいか | 現行で観察した操作と表示 | 設計で反映すること |
| --- | --- | --- |
| ケースが何を確かめるか | main `0590ba8` のケース一覧で架空のTC-1を選んだ。選択中のケースが一覧に残り、横に手順と期待結果が開いた。表示した詳細に要求や要因への入口はなかった。[選択前](../../screens/249/before-01-case-list.jpg)・[選択後](../../screens/249/before-02-case-detail.jpg) | 選んだ要求を残し、要因分析と関連ケースを同じ要求の中で往復する。手順・期待結果はケースを開いて確認する |
| 要求に対応するケースがあるか | Qaseの公開デモの手順5〜10で、行列の選択、ケースとの関連がない要求の一覧、ケース検索までたどった。既存ケースの状況と、未対応の要求から始める操作を確認した。[Qase Core Demo](https://app.supademo.com/embed/cmmcheiiq0jpmyjk36xntswh7?embed_v=2) | 対応ケースがないときも、要求と必要な組を表示する。0件から同じ分析箇所へ戻れるようにする |

現行画面はChrome 800px、専用SQLiteと架空の3ケースで確認した。
TC-1は試験環境のケースIDであり、設計記録のTC-19は別の識別子である。
外部は公開デモの操作を記録した。
実利用者の行動観察は未実施。
Qaseの画像はローカルの `references/249/` に置いた。

## 何が足りないかを判定する単位

| 表示 | 何を照合するか | 移動先 |
| --- | --- | --- |
| 要因未検討 | 要求の成功条件から挙げた点検項目と要因分析の確認記録 | 要求と未検討の条件 |
| 水準不足 | 仕様から必要と判断した水準と登録済みの水準 | 要求の該当要因と不足する水準 |
| ケース未作成 | 検証方針で必要とした有効な組・シナリオと関連ケース | 組に絞ったケース一覧、または対応0件から同じ組 |
| 期待結果不足 | ケースの手順と、要求から必要とした観察点 | ケース詳細の手順と期待結果 |
| 未実施・失敗 | 既存ケースの対象版・環境に対する実施記録 | ケースの実施結果 |

検証方針には、選んだ深さと理由を置く。
制約で無効な組と、有効で抜き取り対象外とした組は、不足とは別に方針の詳細で確認する。
実施結果は版・環境が対応する場合に使い、設計の不足件数には加えない。

## 旧版の指摘と修正

旧版 `5fe5cdc` の初見操作では、最初の不足が登録済みケースの検索なのか、検証条件の検討なのか区別できなかった。
また、別の取込や下書き計画がどのデータを指すか分からず、TC-19を開くまで期待結果の不足が見えなかった。
選んだ行とキーボードのフォーカスを保って戻れることは確認された。
[旧版の初期画面](https://github.com/Wakua/github-progress-board/blob/5fe5cdc9aea7b06875391224a4845b33154a1242/docs/screens/249/after-01-design-gaps.jpg)・[旧版の試作HTML](https://github.com/Wakua/github-progress-board/blob/5fe5cdc9aea7b06875391224a4845b33154a1242/docs/prototypes/test-design-coverage-249.html)

修正版は、テスト担当者が確認する機能と、架空の午前・午後の一括登録を最初に示す。
設計の不足ごとに、その条件で残るケースや不足している観察と、次に開く内容を示す。
識別子 `I-D01 B` は、対応ケースを確認するときの参照欄に置く。
[初見再確認に使った初期画面](https://github.com/Wakua/github-progress-board/blob/9e46e8808d972b230e00758520fb0b228931b868/docs/screens/249/after-01-design-gaps.jpg)

## 試作で確認したこと

[発見と往復を確認した版](https://github.com/Wakua/github-progress-board/blob/9e46e8808d972b230e00758520fb0b228931b868/docs/prototypes/test-design-coverage-249.html)はダウンロードしてブラウザーで開ける。
[一括取込の設計と製品試験の記録](https://github.com/Wakua/github-progress-board/blob/c7c4b82209dbee7428de2d0bfde297c8ff6c7388/docs/verification/235/design-coverage.md)を題材に、試作用の架空データを用意した。
元の設計にはI-D01 Bの手順があり、製品試験にも実績がある。
試作用データでは対応だけを外した。
画面の実施結果も架空の値である。
[実際の製品試験 R1-stale-result](https://github.com/Wakua/github-progress-board/blob/c7c4b82209dbee7428de2d0bfde297c8ff6c7388/docs/verification/235/product-qa-observations.json#L381)

1. 初期画面で、午前のA・Bは残り、午後のC・Dが今回の取り消しの対象となる登録回にあることを読む。
   「比べる条件を確認」を開くと、午後分だけの場合と午前分も一覧にある場合を比べ、取消後のケース一覧を観察する案が出る。
   [条件を開いた画面](https://github.com/Wakua/github-progress-board/blob/9e46e8808d972b230e00758520fb0b228931b868/docs/screens/249/after-04-factor-detail.jpg)
2. 「ケースの期待結果を確認」を開くと、TC-19でWindows 11の計画にCが残る期待はあり、OSなどが未設定の下書き計画「回帰確認」にもCが残る期待が足りないと分かる。
   [期待結果の不足](https://github.com/Wakua/github-progress-board/blob/9e46e8808d972b230e00758520fb0b228931b868/docs/screens/249/after-03-linked-case.jpg)
3. 「試すケースを確認」を開くと、確認後にCの結果を記録し、別の計画には追加しない条件で、試作用データの対応ケースが0件と分かる。
   「この条件の設計に戻る」で、同じ行に戻る。
   [対応ケース0件](https://github.com/Wakua/github-progress-board/blob/9e46e8808d972b230e00758520fb0b228931b868/docs/screens/249/after-02-missing-case.jpg)

作成担当がChromeの800px・390pxで、初期画面の表示、上記の操作、R-03で空欄のケースを復元する値の不足を確認した。
ケース0件の往復はEnterとTabでも操作し、戻ったときの要求・元の行・フォーカスを確認した。
データの保存、網羅の計算、PICTとの接続、製品試験は今回の試作の範囲外。
発見と往復を確認した版は、後から別の初見AI担当も操作した。
[初見確認の記録](https://github.com/Wakua/github-progress-board/issues/249#進行)

## 不足を直して再確認する試行

旧版 `9e46e88` の初見AI確認では、期待結果の不足を特定できた。
見つけた不足をどこで直すかが次の課題になった。
[旧版の試作](https://github.com/Wakua/github-progress-board/blob/9e46e8808d972b230e00758520fb0b228931b868/docs/prototypes/test-design-coverage-249.html)・[初見確認の記録](https://github.com/Wakua/github-progress-board/issues/249#進行)

| 不足 | この画面から分かる修正先と操作 |
| --- | --- |
| 試す条件が未検討 | R-01の要因表で、他の回のケースが一覧にあるか検討する。水準候補と、一覧で何を見るかを開ける |
| 試す値が不足 | R-03の復元前のケース内容に、手順も期待結果も空欄の値を加える |
| ケース未作成 | 確認後に結果だけが増える条件に、手順と期待結果があるケースを作るか、対応する既存ケースを選ぶ |
| 期待結果が不足 | TC-19を開き、下書き計画「回帰確認」の期待結果を編集する |

この版で編集できたのはTC-19の「回帰確認」に対する期待結果である。
保存した値をこの画面のメモリに置き、再読み込みすると架空データの初期状態に戻る。
[期待結果だけ編集できた版](https://github.com/Wakua/github-progress-board/blob/0f99ec4af0104dbcc2b130534e0848348840cd50/docs/prototypes/test-design-coverage-249.html)をダウンロードしてChromeで新しく開く。
確認したHTMLのSHA-256は `c0ef30ddd41ac107992a092f2d3b91689251cef8589f9fbf94e3339aa12dfc31`。

### TC-19の修正前後

1. 初期画面のR-01から、午後のCを使う下書き計画の期待結果不足を開く。
   TC-19では、Windows 11の計画にCが残る期待があり、「回帰確認」の期待結果は未設定である。
   [編集前](https://github.com/Wakua/github-progress-board/blob/0f99ec4af0104dbcc2b130534e0848348840cd50/docs/screens/249/after-03-linked-case.jpg)
2. 「回帰確認の期待結果を編集」を開き、午後分を取り消した後のCの扱いを選んで保存する。
   [保存前の編集画面](https://github.com/Wakua/github-progress-board/blob/0f99ec4af0104dbcc2b130534e0848348840cd50/docs/screens/249/after-05-edit-expectation.jpg)
3. 「設計の不足を再確認」で戻る。
   TC-19に保存した「回帰確認にCが残る」が要求と一致する場合、解消の根拠が表示され、R-01の不足は3件から2件になる。
   午前分を混ぜる要因の未検討と、確認後に結果だけが増えるケースの未作成は残る。
   [保存後の再確認](https://github.com/Wakua/github-progress-board/blob/0f99ec4af0104dbcc2b130534e0848348840cd50/docs/screens/249/after-06-expectation-resolved.jpg)

作成担当がChromeの800px・390pxで操作した。
編集を取り消す、保存せず戻る、未設定のまま保存する、要求と逆の「Cが残らない」を保存する場合は、R-01に不足3件が残った。
解消後に「回帰確認」の期待結果を未設定に戻すと不足が再表示された。
R-03の不足1件と、TC-19・I-D01 Aの架空の実施結果「未実施」「失敗」は変わらなかった。

実際のケース保存、一般の期待結果の自動判定、製品試験は今回の試作の範囲外。
この版は後から初見のAI担当も操作した。
結果は次の節に記す。

## 4種類の不足を直して再確認する試行

旧版 `0f99ec4` では、テストケースを書けるQA担当のペルソナで初見のAIが、正解を渡されずにTC-19の期待結果を保存し、設計上の解消と未実施を区別できた。
残る3件は修正できる操作がなく、確認を終えられなかった。
[旧版のHTML](https://github.com/Wakua/github-progress-board/blob/0f99ec4af0104dbcc2b130534e0848348840cd50/docs/prototypes/test-design-coverage-249.html)

[4種類の修正を試した版のHTML](https://github.com/Wakua/github-progress-board/blob/10ec3b36ae1bf3798dd78c0fe426a8ef48266e89/docs/prototypes/test-design-coverage-249.html)をダウンロードしてChromeで新しく開く。
保存先は開いている試作の画面内である。
確認HTMLのSHA-256は `7fdc51597d9d15e7e03a8f5e7aef7cdb1610ccc2cdc9d669338438d54c44ccef`。
再読み込みすると、入力と保存済みの変更が初期の架空データに戻る。

| 不足 | 入力して保存した内容 | 再確認した根拠 |
| --- | --- | --- |
| TC-19の期待結果不足 | 下書き計画「回帰確認」にCが残るという期待結果 | ケースに保存した値が表示され、R-01は3件から2件になった。[保存前](https://github.com/Wakua/github-progress-board/blob/10ec3b36ae1bf3798dd78c0fe426a8ef48266e89/docs/screens/249/after-05-edit-expectation.jpg)・[保存後](https://github.com/Wakua/github-progress-board/blob/10ec3b36ae1bf3798dd78c0fe426a8ef48266e89/docs/screens/249/after-06-expectation-resolved.jpg) |
| 午前分もある条件が未検討 | 午後のC・Dだけの場合と、午前のA・Bもある場合の2条件。観察先は取り消し後のケース一覧 | 登録した条件と観察先が表示され、R-01は2件から1件になった。[入力画面](https://github.com/Wakua/github-progress-board/blob/10ec3b36ae1bf3798dd78c0fe426a8ef48266e89/docs/screens/249/after-04-factor-detail.jpg)・[登録後](https://github.com/Wakua/github-progress-board/blob/10ec3b36ae1bf3798dd78c0fe426a8ef48266e89/docs/screens/249/after-07-conditions-saved.jpg) |
| 確認後に結果だけを記録する条件のケースが未作成 | ケース名と手順、および件数の再確認とC・結果の保持の二つの期待結果を同じ条件に登録 | 新規の試作-TC-01を同じ条件から開けた。実施結果は未実施で、R-01は1件から0件になった。[登録前](https://github.com/Wakua/github-progress-board/blob/10ec3b36ae1bf3798dd78c0fe426a8ef48266e89/docs/screens/249/after-02-missing-case.jpg)・[登録後](https://github.com/Wakua/github-progress-board/blob/10ec3b36ae1bf3798dd78c0fe426a8ef48266e89/docs/screens/249/after-08-case-created.jpg) |
| 復元時に空欄のCを試す値が不足 | R-03の復元前のケースCに、手順も期待結果も空欄という値を追加 | 登録済みの値が表示され、R-03は1件から0件になった。[追加後](https://github.com/Wakua/github-progress-board/blob/10ec3b36ae1bf3798dd78c0fe426a8ef48266e89/docs/screens/249/after-09-restore-level-saved.jpg) |

作成担当がChromeの800px・390pxで、初期状態から4件を直し、保存前後を確認した。
取り消して戻る、条件が片方しかない、観察先が取込履歴の件数、期待結果が一つしかない、手順だけ空欄を追加する場合には、該当する不足が残った。
作成したケースに「未実施」が付き、既存のTC-19の「未実施」、I-D01 Aの「失敗」、保存済みのTC-19の期待結果を保持した。
再読み込み後はR-01が3件、R-03が1件に戻り、新規ケースも初期データには存在しないことを確認した。

判定はこの架空例に用意した条件・保存値・ケースの対応を照合する。
当時の範囲は画面内の修正まで。
この版は後から別の初見AI担当も操作した。

## 復元前の値と実施用ケースを分ける

旧版 `10ec3b3` では、初見のQA担当のペルソナでAIが4件を修正した。
既存の失敗、新規の未実施、別タブで初期化されることも区別できた。
最初に迷ったのは、試す条件の登録とケース作成の違いだった。
また、空欄の値を追加すると0件になったが、試作のTC-16は入力済みのC用で、空欄のCを明日どのケースで実施するかを特定できなかった。
[旧版の操作記録](https://github.com/Wakua/github-progress-board/blob/10ec3b36ae1bf3798dd78c0fe426a8ef48266e89/docs/verification/249/test-design-coverage-ui.md#4種類の不足を直して再確認する試行)

空欄のCを同じIDと空欄のまま復元し、自動で計画に追加されないことは、今回の試作で確認する必須シナリオにした。
#235の実際の設計では、TC-16に空欄のDraftを復元する水準が補われている。
この試作に置いた入力済み用TC-16は、その水準を実行するケースには数えない。
保存する値や残す観察先が同じ既存ケースがあれば、その証拠を対応付けて使える。
[#248の手順案](https://github.com/Wakua/github-progress-board/blob/1cb0fe7ceca7a09a2d1cfd45a6217c9100a112fe/docs/test-process.md#ボード設計への受け渡し)・[#235の空欄Draftの設計と結果](https://github.com/Wakua/github-progress-board/blob/c7c4b82209dbee7428de2d0bfde297c8ff6c7388/docs/verification/235/blind-retrial.md#手順と期待結果が空欄のdraftの復元)

| 操作 | 確認した結果 |
| --- | --- |
| R-03で「手順も期待結果も空欄」の値を追加 | 値の不足は解消し、空欄のCを復元する「ケース未作成」が1件残る。入力済み用TC-16を開いても件数は減らない。[値を登録した直後](../../screens/249/after-09-restore-level-saved.jpg) |
| 空欄の復元ケースを書く | その条件に試作-TC-02を作成する。同じID、空欄の保持、計画に自動追加されないことを期待結果に保存する。作成後は手順・期待結果を表示し、結果は未実施になる。[実施用ケース](../../screens/249/after-10-restore-case-ready.jpg) |
| 不足を再確認してケースを開き直す | この条件に試作-TC-02が対応し、点検範囲の不足が0件になる。指定計画への追加後は未点検と示す。作成済みケースから手順と期待結果を読み直せる。[点検範囲とケースへのリンク](../../screens/249/after-11-scoped-coverage.jpg) |

作成担当がChromeの800px・390pxで、値の追加前後、既存TC-16の対象、必要な期待結果が足りない場合の登録拒否、試作-TC-02の作成と再表示を確認した。
R-01の経路と、再読み込みで保存内容が初期状態に戻ることも再確認した。
0件は試作が点検対象にした不足の件数である。
R-01で午前のA・Bが残る場合の既存ケースとの対応と、R-03で指定計画へ追加した後の動作は未点検と表示する。
自由記述の手順の十分性判定、実際の試験、製品の保存、最新版の別担当による初見確認は未確認。

### 初見再確認

対象のペルソナは、要求を読んでテスト条件・手順・期待結果を書けるQA担当で、この画面は初見とする。
課題は「明日の試験に向け、画面から不足を見つけ、必要な修正をした上で、実施するケースの手順・期待結果と、残る未確認点を示してください」とする。
操作経路や正解は事前に伝えない。
[確認用HTML](../../prototypes/test-design-coverage-249.html)をダウンロードして、Chromeで新しく開く。
確認HTMLのSHA-256は `e004f7842650eda2e60dcbcd4e3228960c6958d93ab182f2e1fc622bd285a3d3`。
保存は開いた画面内だけであり、再読み込みすると初期状態に戻る。

## 次の判断

別の初見担当が、修正後に実施するケースと、点検範囲に残る未確認を確認する。
その結果をもとに、Wakuaが製品設計の土台にするかを判断する。
その判断後にCodexが識別子の保存、組み合わせの計算、既存ケースとの対応付けを設計し、見積を更新する。
