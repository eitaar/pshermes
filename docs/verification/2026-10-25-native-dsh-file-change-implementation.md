# native dsh の write/edit 変更表示（実装確認）

対象はローカル導入済み `0.2.1-rc.3`。以下の `P/` は正確に
`C:/Users/eitab/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/`
を表す（リポジトリ相対ではない）。`dsh-tool-fs/package.json:4`、`dsh-fs-local/package.json:4`、`dsh-client-ui-tool/package.json:4` で版を確認した。
`docs/agents/domain.md`、`CONTEXT.md`、ADR-0001、既存の `2026-10-25-pi-change-presentation-contracts.md` を踏まえた一次ソース調査。per-tool 部分は scout が調査し、ターン全体の workspace-changes は親セッションが追加確認した。

## 取得した主要コードと流れ

| 段階 | 一次ソース（P 配下）と確認内容 |
| --- | --- |
| 実際の write | `dsh-fs-local/lib/index.js:864–882`：対象キーのロック内で既存ファイルと expected version を確認し、変更前を読んで atomic write。その後の `after` はディスク再読込ではなく、成功した書込入力の LF 正規化。`operation` は create/update。 |
| 実際の edit | `dsh-fs-local/lib/index.js:883–901`：同じロック内で version を確認、ファイル全体を読み、literal replacement を適用して atomic write。`before` は読んだ本文、`after` は適用結果。`readForEdit` はバイナリを拒否し LF 化、書戻しでは元の改行形式を復元（同ファイル `579–631`）。要求 old/new の単純表示ではなく、実際に置換した全体から差分を作る。 |
| sandbox provider | `dsh-fs-sandbox/lib/index.js:69–136`：LocalFileSystem を継承し、mutation の policy fence 後に super へ委譲。before/after の取得方式は共通。 |
| tool 成功値 | `dsh-tool-fs/lib/index.js:482–502,604–614,746–762`：`ctx.fs.writeText/editText` の outcome を返し、version は `fs/observed` へ、canonical path は `ctx.fs.processPath(target)` から付加。 |
| presentationMeta | `dsh-tool-fs/lib/index.js:394–454,588–601,734–744`：全体 before/after を `structuredPatch(...,{context:3})` に渡し、hunk ごとの `{path,oldText,newText}` を保存。散在する置換は複数 hunk。no-newline marker は捨て、挿入側に対応する旧行がなければ oldText=null。write は operation/path/diffs、edit は path/diffs。 |
| result → event | `dsh-tools/lib/index.js:3636–3666`：成功値を snapshot・schema 検証・freeze 後、render と presentationMeta を別々に snapshot。`dsh-agent-loop/lib/index.js:690–707`：モデル向け message は content/isError、UI metadata はイベントの独立した `tool/result.data.meta` として append。before/after 全体をそのまま履歴へ残す方式ではない。 |
| tool presenters | `dsh-tool-fs/lib/index.js:616–641,764–785`：presentCall は引数由来の予定差分。成功後 presentResult は meta の適用済み hunk を採用。error は結果 view なし。write は meta 不在・不正・空なら引数 content の全体追加表示へ fallback、edit は有効な非空 meta がなければ結果 view なし。型の意図は `dsh-tools/lib/types/presentation.d.ts:1–6,24–36,100–120`。 |
| stock chat UI | `dsh-client-ui-chat/lib/client.js:10178–10232`：履歴イベントの meta を root/child tool-result block へ運ぶ。`dsh-client-ui-tool/lib/client.js:463–576` の `diffCardModel` が call 引数と meta を直接解釈する。**stock write/edit 行は presenter 関数を呼ぶ一本の経路ではない**。同ファイル `2642–2686` の FileMutationRow がこのモデルを ToolRow に渡す。 |
| 永続化 | `dsh-session-persistence-jsonl/lib/index.js:949–961,3268–3282`：イベントを current-format codec 経由の JSONL として materialize/append（設定により zstd）。したがって保存済み tool/result.meta の hunk は履歴再投影で利用でき、現在ファイルの再取得や一時 before ファイルを必要としない。 |

## 行数・リンク・重要な限界

- stock ToolRow はカードの `diffs` に `diffTotals` を適用して `+added / -removed` を表示する（`P/dsh-client-ui-tool/lib/client.js:1625–1633,1673–1684`）。集計対象は表示差分であり、workspace 全体の実変更集計ではない。`diffTotals` 本体の独立 package source はこの導入ツリーに見つからず、内部行分割アルゴリズムまでは断定しない。
- 実行中は引数由来の予定差分。成功後は適用済み meta 優先だが、stock も write の meta 不在・不正・空を引数由来の全体表示へ fallback する。edit の同条件は generic 側へ。root のみ専用 diff 対象で、parentCallId がある場合や error は対象外（`P/dsh-client-ui-tool/lib/client.js:486–576`）。単に緑の行数があることは observed before の存在証明にならない。
- write の before は best effort。既定上限 **10 MiB 未満**で、新しい content の UTF-8 byte 数も上限未満の場合のみ旧本文を読む。旧ファイルが非 regular、上限以上、binary、invalid UTF-8、読取不能、descriptor 上のサイズ変化なら null。create、証拠欠落、同一内容 overwrite は空 diffs になり得て、fallback の全体追加表示と区別が必要（`P/dsh-fs-local/lib/index.js:633–684,717–718,872–879`、`P/dsh-tool-fs/lib/index.js:593–600`）。
- before/after は LF 正規化されたテキスト証拠であり byte-level diff ではない。after は成功した計算結果であって独立した post-write readback ではなく、外部プロセスとの完全な排他・事後改変の検証まで保証しない。hunk の保存形には元ファイルの行番号や no-newline marker も残らない（上表 provider と computeHunkDiffs）。
- 行のリンク先は成功後の `meta.path`（absolute）の優先利用。表示パスは引数側へ戻す場合がある（`P/dsh-client-ui-tool/lib/client.js:307–327,565–575`）。クリックは `onOpenFile(path)`、chat では session/cwd/path の file address を sidebarRight.openResource で開く（同ファイル `1629–1633`、`P/dsh-client-ui-chat/lib/client.js:13243–13249`）。歴史的 before/after を指定するリンクではない。error/stopped では行数とリンクを抑止する。
- replay は「保存済みイベントと対応 call が読み込める」条件付き。stock `diffCardModel` は call を必要とし、windowless result は generic へ落ち得る（`P/dsh-client-ui-tool/lib/client.js:342–355,558–576`、`P/dsh-client-ui-chat/lib/client.js:10178–10199`）。Host 再起動試験・障害時の保存保証・ブラウザー実測は今回していない。

## ターン全体の変更ファイル一覧（親セッション確認）

これは per-tool meta の単純合計ではなく、`dsh-workspace-changes` plugin の別経路。

- `P/dsh-workspace-changes/lib/index.js:260–308,625–652`：`turn/start` から Git 作業ツリーを private index/object store に snapshot。変更済み・未追跡ファイルを含み、ignored は除外する。ユーザーの index、object store、refs、作業ファイルは変更しない。
- 同ファイル `655–669,1067–1100`：native `tools/pre-execute` と `fs/write-intent` / `fs/edit-intent` で、対象ファイルの初回 before を capture し、処理が完了するまで native tool を待たせる。Git が覆わない ignored 対象等も補完する。
- 同ファイル `674–696,815–894`：turn stopping/end で after snapshot/capture と比較し、各パスの net change と added/deleted をまとめる。Git がなければ直接 capture できた file-tool 対象だけになる。Git snapshot 内の差は取得できても、すべてを特定ツールが起こしたと証明するものではない。
- 同ファイル `877–893,1019–1022`：履歴には `workspace/changes: {turn}` の通知のみ append。summary と diff の sources は private map/一時ファイルで保持し、`workspaceChanges.summary/diff` が配信する。
- `P/dsh-client-ui-deliverables/lib/index.js:174–242`：stock `/api/changes.summary`, `/api/changes.diff`, `/api/changes.open` がその service を読む。file open は現在のファイル、diff はそのターンの retained evidence。
- `P/dsh-workspace-changes/lib/index.js:755–763`：dispose で records と temporary files を消す。per-tool hunk の履歴保存とは異なり、過去の aggregate list は Host restart 後には復元されない。上流の [deliverables documentation](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/deliverables.md) もこの制限を明記する。

## Pi 連携への含意（可否の断定ではない）

既存 stock UI の `intendedDiff` は `write/edit` 名だけでなく、`file_path` や `old_string/new_string` という dsh 形状も要求する（`P/dsh-client-ui-tool/lib/client.js:486–576`）。Pi の `path` や `edits` をそのまま流し、`details` だけ追加してもその枝には入らない。表示用 call 形状と applied meta の両方を確認する必要がある。

また、native workspace observer 自体は Session events を監視するため、外部登録APIの不在だけで plugin-only 連携全体を不可能とは結論できない。Pi の Session events に既存 observer がどこまで乗るか、snapshot/capture の待機境界や要件との差は別途検証が必要。dsh source 変更はユーザーに却下されており、この調査は変更の許可ではない。

## 結論 / 次に開く場所

最初に `P/dsh-tool-fs/lib/index.js:550–785` を開くと、provider の成功値 → 保存用 meta → presenter の契約を一度に追える。stock UI の対応箇所は別の `P/dsh-client-ui-tool/lib/client.js:463–576`。
per-tool の適用済み hunk は replay 可能な履歴 metadata に載る一方、fallback の予定差分まで「実変更」と扱うのは誤り。この契約だけからターン集約や全 plugin-only composition の可否は判断できない。

未実施：モデル呼出し、native write/edit の実行、ブラウザー操作、Host 再起動、コード・導入 package・tracker の変更。今回の唯一の書込みは本調査ノート。
