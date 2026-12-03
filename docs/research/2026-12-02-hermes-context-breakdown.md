# Hermes `session.context_breakdown` は純正 dsh リングの入力になるか

対象: Hermes インストール `508a82ca0c8dc77d` の環境 `d6bee75ba82d4a35a4965fe06a3772bd/workspace` と、インストール済み dsh `0.2.2-rc.5`。以下の Hermes パスはその workspace、dsh パスは dsh の `node_modules/@deepseek-ai` を起点とする。

## 結論

追加プラグインなしで「Hermes が見積もった、会話が窓に占める割合」を取得できる。これは「最後の API リクエストの入力」でも「そのターンの消費量」でもない。RPC の出力を dsh の assistant usage として保存してはいけない。既存の純正リングに通すには、dsh 側の入力契約の問題が別に残る。

## セッション RPC の契約

- `session.context_breakdown` に対象の `session_id` を指定する。返るのは `context_used`、`context_max`、整数の `context_percent`、`context_source`、`context_estimated`、モデル、カテゴリ推定と `estimated_total` など。カテゴリ推定の和は `context_used` と一致する保証がない。要求 ID、各要求の入出力・キャッシュ明細は返さない。〔`tui_gateway/contracts/sessions.py:514–552`; `agent/context_breakdown.py:143–211`〕
- リクエスト時のセッション履歴をロック下でコピーして計算する。モデルへの推論要求ではないが、プロンプト構成とファイル情報を組み立てるため、割合だけを得るためにストリームの各断片で呼ぶのは避けたい。ファイル情報は丸には不要。エージェント未構築ならカテゴリは空で、使用量スナップショットか既定値を使う。`context_max == 0` のとき、`context_percent == 0` は「空」ではなく「割合不明」。〔`tui_gateway/methods_session.py:1479–1510`〕
- 通常のツールループでは第1応答の実測入力＋出力を基準にし、その後の履歴の増分を概算する。後続リクエストで再送された思考トークンがターン終了後まで残るように見せないため。基準が合わなければ最新応答の基準 → コンプレッサの `last_prompt_tokens` → ローカル推定の順。履歴先頭部分のフィンガープリントが変われば古い基準は使わない。既知の上限を超える値は切り詰める。`provider_usage` でも、基準を使った場合は出力を含み得る。〔`agent/turn_usage.py:130–145`; `agent/usage_anchor.py:67–121,162–190`; `agent/context_breakdown.py:170–211`〕

## オフライン実測

インストール済み Hermes の `capture_usage_anchor` と `compute_session_context_breakdown` を直接実行した。履歴は user `hi` → assistant ツール呼出 `call_1` → tool `ok` → assistant `done`。2応答の実測値を入力/出力 `8000/23`, `12000/37` として注入し、上限は100000。システムプロンプト部品は空に固定。隣の列は同じコンプレッサに対する実物の `context_usage_fields`。WebSocket 経由の測定ではない。

| 状態 | breakdown: 使用量 / 上限 | 出所 | 完了通知側の使用量 / 上限 |
| --- | ---: | --- | ---: |
| 両方の基準あり | 8,048 / 100,000 (8%) | provider_usage_plus_estimate | 12,000 / 100,000 |
| 最新応答の基準のみ | 12,037 / 100,000 (12%) | provider_usage | 12,000 / 100,000 |
| 基準なし、実測入力あり | 12,000 / 100,000 (12%) | provider_usage | 12,000 / 100,000 |
| 基準なし、同じ数値がローカル推定 | 12,000 / 100,000 (12%) | local_estimate | 12,000 / 100,000（推定） |
| 推定あり、上限不明 | 12,000 / 0 (戻り値は0%) | local_estimate | フィールドなし |

この履歴の `estimated_total` は全行で52、ターンの入力累計は20,000。8%、12%、累計の20,000はそれぞれ違う問いへの答え。

## 隔離 WebUI の2会話から読んだ実 RPC 値

`node packages/pshermes/probes/run.mjs hermes-breakdown-ui` は終了コード0。ローカルの模擬モデルと本物の Hermes Gateway を使い、`pshermes-usage` は有効にしなかった。WebUI で別々に開いた2会話の ID と Hermes の保存 ID を照合し、ツールターンの保存直後に試験用アダプターから RPC を読んだ。数値を表示する UI は追加していない。

| 会話 | 使用量 / 上限 | Hermes の判定 |
| --- | ---: | --- |
| ツールを1回実行し、最終応答を受けた会話 | 8,148 / 100,000（8%） | `provider_usage_plus_estimate`、推定あり |
| 入力を送っていない隣の会話 | 12,671 / 100,000（13%） | `local_estimate`、プロバイダーによる実測なし |

隣の会話にはすでに固有の Hermes セッションがあり、試験はそれを新規作成も再開もせずに読めた。13% はモデルへの入力実績ではない。Hermes のローカル推定は会話本文以外のシステムプロンプトやツール定義も対象とするが、今回はカテゴリごとの内訳までは採取していない。2会話を異なる ID で読んだ結果であり、隣の値の経時不変性や、すべての空チャットで同じ割合になることを示す試験ではない。

## 上限だけを純正リングに渡した実画面

`node packages/pshermes/probes/run.mjs hermes-capacity-ui` は終了コード0。`pshermes-usage` を入れず、試験用アダプターが完了通知の `context_max`（100,000）だけを `request/context.contextWindow` に載せた。使用量の集計も純正 UI も変更していない。

| 模擬モデルの入力 | dsh がそのターンで記録した入力 | 純正リングの実表示 |
| --- | ---: | ---: |
| 単発の500 | 500 | 1% |
| ツールの前に8,000、後に12,000 | 20,000（1件） | 20% |

隣の未使用チャットにリングは出なかった。上限だけでリングは表示できる。ただし2回目の表示はターン合計に対応し、直近入力の12%ではない。これは `session.context_breakdown` の値をリングに渡した試験ではない。

## プラグインを使わない場合の選択

- **Hermes 自身のコンテキスト表示**が目的なら、そのセッションからこの RPC をオンデマンドで読み、推定のときは推定と示す。請求・累計のイベントには書かない。
- **直近入力の割合だけ**なら、通常の `message.complete.usage` も候補。`prompt_turn.py:945` は `server.py:2192–2206` の `_get_usage` を載せ、こちらは軽量な `context_usage_fields(comp)` を使う。`last_prompt_tokens` と上限が正なら、累計とは別に `context_used/max/source/estimated` が入る。コンプレッサは本物の入力で更新されるが、事前推定でも値をセットできる。これは詳細 RPC と同義ではない。〔`agent/context_compressor.py:2898–2907,2944`; `agent/context_breakdown.py:119–141`〕
- **既存の dsh 純正リング＋正しい累計**が目的なら、上のどちらも単体では直接の代替ではない。`request/context` は `contextWindow` を受けるが使用量の絶対値は受けない。分子は assistant usage の入力＋キャッシュと、その後の会話の増減から計算し、同じ usage は累計にも使う。純正 UI はこの計算結果を読む。独立した表示値を受ける公式経路ができるか、正当な要求別明細を別経路で得られるなら再検討できる。〔dsh: `dsh-session/src/types.ts:260–269`; `dsh-token-meter/src/usage-projection.ts:20–43,78–79,149–209`; `dsh-client-ui-conversation/src/client/context-occupancy.ts:16–24`〕

今回の試験用変更は普段の環境には反映していない。モデル切替、圧縮、再開、Codex 経路では未検証。

## 使用量の途中値を保存して差を取れるか（12月3日）

上と同じ隔離環境で `pshermes-usage` を入れず、実 Gateway の対象会話のイベントを観測した。`tool.start` と `tool.complete` の受信時に `session.usage` を問い合わせた。速いツール、内部で2.5秒待つツールを各1回実行。上限は100,000、両方とも前ターン終了時の入力累計は500、呼び出し回数は1。模擬プロバイダーにキャッシュ入力はない。

| ツール | 自動の途中通知 | 開始時の問い合わせ | 最終 `message.complete.usage` |
| --- | --- | --- | --- |
| 待ちなし（ターン346 ms） | なし | 280 msに累計8,500・2回 | 累計20,500・3回、`context_used=12,000` |
| 2.5秒待ち（ターン2,792 ms） | 1,041 msに累計8,500・2回 | 214 msに累計8,500・2回 | 累計20,500・3回、`context_used=12,000` |

どちらもツール終了時の問い合わせも累計8,500。差を取ると初回は `8,500 − 500 = 8,000`、最後は `20,500 − 8,500 = 12,000`。ただし最後の応答では差し引く必要もなく、`usage.context_used` が12,000、`context_source` が `provider_usage` だった。ターンの入力合計は20,000であり、それとは別の値である。両試験でツール実行は1回、最終応答を確認し、プロバイダープロセスと設定9件のハッシュは変化なし。試験ログ: Pi タスク `bc00b1b6a`。

**契約上の限界:** `session.usage` の通知は既定1秒周期であり、完了前に停止する。ツールイベントに使用量は付かず、問い合わせはイベント発生時点ではなく読み取り時点のカウンターを返す。モデルのリクエスト ID も要求単位のキャッシュ内訳もない。今回の差分成功は、すべての応答の境界を拾える保証ではない。〔`tui_gateway/server.py:2192–2226,3468–3491`; `tui_gateway/methods_session.py:1448–1463`; `tui_gateway/tool_progress.py:276–302,324–362`; `tui_gateway/prompt_turn.py:928–946`〕

**用途:** 前回確認した割合を残すだけなら、完了時の `context_used`、`context_max`、出所・推定フラグ、対象会話・モデル・ターンをセットで保存する。上限不明なら割合は不明とし、古い値を現在値として扱わない。この保存方法は未実装。純正リングの使用量入力と累計の関係は変わらないため、12,000を消費量20,000に上乗せしない。今回の観測は通常のツール経路の数値であり、純正リングに12%を表示させた試験ではない。
