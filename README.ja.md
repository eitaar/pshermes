<div align="center">

# <img src=".github/assets/pshermes-header.svg" alt="pshermes" width="520">

**dsh、Pi、Hermesを同じdsh WebUIで使う**

ハーネスとモデルを選び、同じ入力欄とセッション一覧から操作できます。

[English](README.md) · 日本語

[導入](#導入) · [使い始める](#使い始める) · [現在の制限](#現在の制限)

</div>

pshermesは既存のdsh WebUIにHermesとPiの会話を追加するプラグインです。
エージェントの実行ループと会話履歴は各ハーネスが管理します。
モデル一覧、プロバイダ設定、pshermesで管理するChatGPTの認証情報を3つのハーネスで共有できます。

## 導入

Node.jsは22.x系の22.19以降、または24以降が必要です。
既存のdsh WebUIプロファイル、`hermes serve`を使えるセットアップ済みのHermes、1.4.0以降のPiのマネージドインストールを用意してください。
Piはインストール済みスキーマとRPCの互換性チェックにも通る必要があります。
[Windowsでの導入検証（英語）](docs/verification/2026-11-12-ordinary-install.md)にはnpmでインストールしたdsh `0.2.2-rc.1`を使用しました。

パッケージはこのリポジトリからインストールします。
リポジトリのルートで、2つのtarballを作成してください。

```sh
npm pack ./packages/pshermes-session ./packages/pshermes-hermes-adapter
```

両方を既存のプロファイルにインストールします。
次のPowerShellの例では`web`プロファイルを使用します。

```powershell
$pshermesDshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $HOME ".dsh" }
$pshermesProfile = Join-Path $pshermesDshHome "profiles/web"
npm install --prefix "$pshermesProfile" ./pshermes-session-0.0.1.tgz ./pshermes-hermes-adapter-0.0.1.tgz
```

プロファイルの`package.json`にある`dsh.profile.bundles`の既存の項目を残し、`@pshermes/session`、`@pshermes/hermes-adapter`の順で追加してください。
両方のパッケージが必要です。
アダプタだけではパッチの参照先が不足します。

## 使い始める

管理対象の会話を開く前に、共有する設定を用意します。
以下は先ほどのPowerShellの例の続きで、dshをnpmでグローバルインストールした環境を想定しています。

```powershell
$env:PSHERMES_MODEL_CONFIG_DIR = Join-Path $env:LOCALAPPDATA "pshermes/config"
$pshermesCli = Join-Path $pshermesProfile "node_modules/.bin/pshermes.cmd"
$pshermesDshEntry = Join-Path (npm root -g) "@deepseek-ai/dsh/lib/bin.js"
```

1. この設定ディレクトリをGitの管理対象外に作成します。
   [モデル一覧のテンプレート](docs/examples/central-models.yml)を使い、実際のプロバイダURL、モデルID、対応機能、各ハーネスの設定ディレクトリや設定ファイルのパスを記入した`models.yml`を用意してください。
   `defaults.dsh`、`defaults.pi`、`defaults.hermes`には各ハーネスで利用できるモデルを指定します。
   APIキーを使うプロバイダは、`models.yml`の隣に置く`.env`から指定した名前のキーを読み込みます。
   テンプレートの例示用エンドポイントは使用前に置き換えてください。
2. ChatGPTの認証情報を共有する場合は、プロバイダ`openai`に`auth: chatgpt`、`api: openai-responses`、`baseUrl: https://api.openai.com/v1`を設定し、`apiKeyEnv`は指定しません。
   次のコマンドで一度ログインしてください。
   APIキーだけを使う場合、このコマンドは不要です。

   ```powershell
   & $pshermesCli auth login --config-dir "$env:PSHERMES_MODEL_CONFIG_DIR" --consent
   ```

3. 各ハーネスの設定をバックアップし、対象のハーネスを停止してから、設定を検証して反映します。

   ```powershell
   & $pshermesCli --config-dir "$env:PSHERMES_MODEL_CONFIG_DIR" --dsh-entry "$pshermesDshEntry" --profile web --check
   & $pshermesCli --config-dir "$env:PSHERMES_MODEL_CONFIG_DIR" --dsh-entry "$pshermesDshEntry" --profile web --stopped
   ```

   `--check`は設定の書き込みやdshの起動をせずに検証します。
   `--stopped`は管理対象の設定を書き込み、指定したdshプロファイルを起動します。
   作業したいプロジェクトのディレクトリから実行してください。
4. dshが表示するWebUIのアドレスを開きます。
   サイドバーのハーネスメニューで「Hermes」「Pi」「DeepSeek Harness」のいずれかを選び、入力欄でモデルを選択してメッセージを送ってください。

ハーネスは明示的に選択します。
モデルを選んでも別のハーネスには切り替わらず、`pshermes`モードと`modelRoutes`テーブルはありません。
通常の「New session」ではdshの会話を作成します。

## 会話の操作

| 操作 | 動作 |
| --- | --- |
| 逐次表示と停止 | 同じチャット画面で応答、思考過程、ツール出力を確認できます。実行中の応答やハーネスのコマンドを停止できます。 |
| モデルと推論強度の選択 | HermesとPiでは設定済みのモデルと対応する推論強度を選べます。別のモデルを選ぶと新しい会話を作成し、推論強度だけの変更なら同じ会話を続けます。dshでは標準のモデル選択が動作します。 |
| 履歴の再表示 | 元のハーネスで同じ会話を開き直します。履歴は元のハーネスに残ります。 |
| スキルとコマンド | 入力欄から利用できるスキルやハーネスのコマンドを実行できます。Piのターミナル専用UIは再現しません。 |
| Piの質問とファイル変更 | 対応する質問に入力欄で回答し、直接のファイル書き込みや編集で記録された変更を確認できます。 |

## 共有する設定と認証

| 設定 | 用途 |
| --- | --- |
| `PSHERMES_MODEL_CONFIG_DIR` | dshのプロセスとCLIが使う設定ディレクトリを指定します。代わりにアダプタの設定項目`modelRegistryDir`で明示することもできます。 |
| `models.yml` | プロバイダ、モデルの対応機能、ハーネス別の推論強度、各ハーネスの既定モデルを定義します。モデルの配布先は`exclude`で制限できます。 |
| `.env` | `apiKeyEnv`で参照するAPIキーを保存します。Gitの管理対象外に置いてください。 |
| `.pshermes-auth/` | `auth login`で作成したChatGPTの登録情報を保存します。 |

`auth login`を`auth status`に置き換えると、トークンを伏せたアカウント情報を確認できます。
`auth logout`はローカルの認証情報を削除します。
どちらも`--consent`は付けません。
Hermesは既存のホームディレクトリを使い、標準の`key_cmd`から管理対象のトークンを取得します。
ChatGPTを既定モデルに選ぶ場合、Hermes本来の既定モデルは変更しません。
APIキーを使うモデルを既定に選ぶ場合は、Hermesの設定にも反映します。
pshermesの会話ごとに選択したモデルを固定します。

設定の変更時も対象のハーネスを停止し、`--check`と`--stopped`で反映してください。
反映後は同じ設定ディレクトリと必要なAPIキーの環境変数を引き継げば、通常のdsh起動でもプラグインを読み込めます。
1つの設定ディレクトリを複数のpshermesインスタンスで同時に使うことはできません。

## 現在の制限

- ローカルのプレビューです。
  Windowsでの導入と実際の応答の記録はありますが、他のOSでは同等の一連の動作を確認していません。
- コンテキスト、使用量、添付ファイル、ツールの詳細表示の対応範囲はハーネスごとに異なります。
  同じUIから操作できても、すべての機能や権限管理が統一されるわけではありません。
- ハーネス間の履歴移行と、HermesからPiやdshへのタスク委譲は未完成です。
  結果が不明な処理を自動で再送しません。
- 別途[会話削除プラグイン](packages/pshermes-session-deletion/README.md)を導入すると、条件を満たす管理対象のPiの会話をアーカイブした際に、会話履歴と記録された変更を完全に削除します。
  上記の2パッケージの導入には含まれません。

以前の設計文書や検証記録は、それぞれの時点の状態を説明しています。
現在のハーネス選択の設計は[明示的なハーネス選択の決定（英語）](docs/adr/0142-the-harness-is-chosen-explicitly.md)を参照してください。

## ライセンス

[MIT](LICENSE)
