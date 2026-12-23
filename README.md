# ShellGeiAI

ShellGeiAI は、シェル芸の問題文を入力として受け取り、AI に候補コマンドを作らせ、安全な実行環境で検証しながら最終回答を組み立てる CLI です。

## 特徴

- シェル芸の問題文から候補コマンドを生成して検証できます
- OpenRouter を既定の LLM 接続先として使い、OpenAI や互換 gateway に切り替えられます
- `api` / `mock` の Worker engine を切り替えられます（`openai` は `api` の互換 alias）
- 既定では Docker runner で安全性を優先して実行します
- 危険コマンドやネットワーク系コマンドを実行前にブロックします
- `shellgeiai web` でローカルのブラウザから例題を解き、Worker ごとの候補とスコアを確認できます
- `shellgeiai solve` の実行ログは `logs/` に残り、あとから `logs show` で確認できます
- planner / judge / selector を分離した構成で、今後の並列化や強化を進めやすくしています

## インストール

- Node.js 22 以上（SQLite の native module を利用します）
- npm

```bash
npm install -g shellgeiai
```

既定の接続先は OpenRouter の `https://openrouter.ai/api/v1` です。Planner と Worker はどちらも `openai/gpt-6.1-sol` を使います。

現在のシェルだけで有効にする場合:

```bash
export OPENROUTER_API_KEY="your-openrouter-api-key"
```

永続化する場合は、使っている shell の設定ファイルに追記してください。

`bash`:

```bash
echo 'export OPENROUTER_API_KEY="your-openrouter-api-key"' >> ~/.bashrc
source ~/.bashrc
```

`zsh`:

```bash
echo 'export OPENROUTER_API_KEY="your-openrouter-api-key"' >> ~/.zshrc
source ~/.zshrc
```

### LLM 接続先とモデル

接続先は `LLM_BASE_URL`、または `solve --llm-base-url` で変更できます。OpenAI に直接接続する場合は URL と key を設定してください。model を省略すると Planner / Worker ともに `gpt-6.1-sol` に切り替わります。

```bash
export LLM_BASE_URL="https://api.openai.com/v1"
export OPENAI_API_KEY="your-openai-api-key"
shellgeiai solve "123を表示せよ"
```

OpenRouter に戻す場合は `LLM_BASE_URL=https://openrouter.ai/api/v1` を設定します。接続先を選ぶのは URL です。`--engine openai` を指定しても OpenAI の URL には切り替わりません。

その他の gateway には明示的な key と model が必要です。provider の key を未知の接続先へ自動転送することはありません。

```bash
export LLM_BASE_URL="https://gateway.example/v1"
export SHELLGEIAI_LLM_API_KEY="your-gateway-api-key"
export SHELLGEIAI_LLM_MODEL="gateway-model-id"
shellgeiai solve "123を表示せよ"
```

model ID を明示した場合はそのまま送信します。OpenRouter の `openai/` prefix を付け外しする処理はありません。Planner のみ別 model にする場合は `SHELLGEIAI_PLANNER_MODEL` または `--planner-model` を指定できます。

```bash
shellgeiai solve "123を表示せよ" \
  --llm-base-url https://openrouter.ai/api/v1 \
  --llm-model openai/gpt-6.1-sol \
  --planner-model openai/gpt-6.1-sol \
  --llm-timeout 30000 --llm-max-retries 2
```

各設定は CLI / 明示 option、次の環境変数、適用可能な旧設定、既定値の順に優先します。

- `LLM_BASE_URL`: API の base URL。既定は `https://openrouter.ai/api/v1`
- `SHELLGEIAI_LLM_API_KEY`: 共通の明示 key。OpenRouter の `OPENROUTER_API_KEY`、OpenAI の `OPENAI_API_KEY` より優先
- `SHELLGEIAI_LLM_MODEL`: Worker model。既定は OpenRouter で `openai/gpt-6.1-sol`、OpenAI で `gpt-6.1-sol`
- `SHELLGEIAI_PLANNER_MODEL`: Planner model。省略時は解決済み Worker model を継承
- `SHELLGEIAI_LLM_TIMEOUT_MS`: SDK request の timeout。既定 30000 ms、正の整数（SDK timer の上限は 2147483647 ms）
- `SHELLGEIAI_LLM_MAX_RETRIES`: SDK の HTTP retry 回数。既定 2、0～5 の整数

`--llm-max-retries` は初回に追加する retry の回数です。通常の command 生成で非 JSON 応答を受けた場合の再生成にも同じ回数を使いますが、HTTP retry は SDK だけが担当し、Engine 側で HTTP の再試行を重ねません。API Worker が中断されると、SDK が再試行を待っている間でも応答待ちを終了します。Worker の実行失敗に対する自己修正 attempt は別の制限です。

互換 API は Responses API、Planner の Structured Outputs、Worker の Function Calling をサポートする必要があります。Chat Completions への fallback はありません。base URL は HTTPS、または loopback の HTTP のみ利用でき、URL 内の userinfo / query / fragment は拒否します。redirect に認証情報を転送しません。

旧 `OPENAI_BASE_URL` は `--llm-base-url` / `LLM_BASE_URL` が未指定のときだけ読み込み、非推奨警告を出します。`OPENAI_MODEL`、`OPENAI_PLANNER_MODEL`、`OPENAI_TIMEOUT_MS`、`OPENAI_MAX_RETRIES` は OpenAI 直接接続時だけ互換設定として読み込みます。既存の `OPENAI_API_KEY` だけで OpenAI を使っていた場合も、今後は `LLM_BASE_URL=https://api.openai.com/v1` を追加してください。

## ローカル Web 版

Docker を起動し、上記の環境変数で LLM を設定してください。既定の接続先では `OPENROUTER_API_KEY` を使います。実行イメージを初回に取得してから起動します。

```bash
docker pull theoldmoon0602/shellgeibot
shellgeiai web
```

リポジトリからは `npm run web` で起動できます。[http://127.0.0.1:3000](http://127.0.0.1:3000) を開き、CSV 例題のまま「解く」を押すと、`sample.csv` の3列目を合計した結果を `123` と照合します。「自由入力」ではファイルなしで問題を解けます。ポート変更は `shellgeiai web --port 3100` または `npm run web -- --port 3100`、終了は Ctrl+C です。

- **判定**　Judge は終了コード、標準出力、標準エラーを確認し、期待出力を指定した場合は前後の空白を除いて照合します。空欄での合格は「実行チェック通過・正解未検証」です。シェル芸スコアは合格したコマンドの短さや技巧を評価します。
- **通信と料金**　問題文と期待出力は設定先の LLM に送信されます。秘密情報を入力しないでください。API キーはサーバー側の環境変数で管理します。Planner と Worker が API を使い、再試行や中断前に送ったリクエストにも料金が発生する場合があります。
- **入力と実行**　問題文は UTF-8 で 8 KiB、期待出力は 16 KiB まで。API Engine と DockerRunner に限定し、2 Worker × 各1試行、Knowledge は OFF です。ジョブは同時に1件、全体で60秒、コマンドは各5秒までです。中断するには「中断」を押してください。タブを閉じても実行は続きます。
- **隔離**　ジョブごとに空の一時領域を作り、選択した例題の入力だけを読み取り専用で共有します。コンテナは非 root、ネットワーク無効、ルートファイルシステムは読み取り専用です。各実行は CPU 1個相当、メモリ 256 MiB、PID 64 個までで、標準出力・標準エラーがそれぞれ 64 KiB を超えると停止します。Web からのファイルアップロード、ホストのパスやデバイス、イメージ、モデル、接続先、ポリシーの指定はできません。
- **保存期間**　結果と簡易ログはメモリ上で最大15分、最新32件まで保持し、サーバー終了時に消えます。Web のセッションは `logs/` に保存しません。

### Tailscale 経由でスマホから開く

既定では `127.0.0.1` で待ち受けます。スマホから使う場合は、PC の Tailscale IP（例では `100.75.235.126`）を `--host` に指定して、次のどちらかで起動します。

```bash
shellgeiai web --host 100.75.235.126 --port 3000
npm run web -- --host 100.75.235.126 --port 3000
```

同じ Tailscale ネットワークに接続したスマホのブラウザで、起動時に表示される URL（この例では `http://100.75.235.126:3000`）を開きます。Host・Origin の検証には指定したアドレスと待ち受けポートを使います。別のホスト名でアクセスすると拒否されます。

**ユーザー認証はありません。** CSRF 対策はありますが、接続できる人は誰でも有料 API を使うジョブを実行できます。信頼できるネットワークでのみ使い、ポート転送やインターネットへの公開は避けてください。ループバック以外では起動時に警告が出ます。

`--host` には PC に割り当てられた IPv4・IPv6 アドレス（角括弧なし）または `localhost` を指定できます。全インターフェースで待ち受ける `0.0.0.0` や `::` は指定できません。

## 使い方

問題文から回答候補を生成して検証する:

```bash
shellgeiai solve "標準入力の行順を逆順にして表示せよ"
```

保存済みログを確認する:

```bash
shellgeiai logs show <run-id>
```

よく使うオプション:

- `--engine <api|openai|mock>`: Worker engine を選びます。既定は `api`、`openai` は同じ API engine の互換 alias
- `--llm-base-url <url>`: Planner / Worker 共通の API base URL
- `--llm-model <model>`: Worker model（Planner の既定にも使用）
- `--planner-model <model>`: Planner model のみ上書き
- `--llm-timeout <ms>`: LLM request の timeout
- `--llm-max-retries <number>`: LLM request の追加 retry 回数（0～5）
- `--runner <docker|local>`: 実行環境を切り替えます。既定は `docker` です
- `--max-iter <number>`: worker ごとの試行回数の上限（既定 3）。失敗時の再試行と成功後の改善も含みます
- `--workdir <path>`: 実行対象の作業ディレクトリを指定します
- `--writable-workdir`: workdir への書き込みを許可します
- `--docker-device-readonly <path>` / `--device-ro <path>`: ホストデバイスを Docker 内の同じパスへ読み取り専用で共有します
- `--time-budget <ms>`: 実行時間の上限を指定します
- `--selector <name>`: 既定の `best-score-wins` は新しいシェル芸スコアで比較します。`first-pass-wins` は最初に成功した worker を選びます
- `--shellgei-score-mode <mode>`: 既定は `simple`。`artistry` / `robustness` も互換指定として受け付けますが、すべて同じ採点式を使います
- `--command-policy <path>`: カスタム command policy を読み込みます
- `--sandbox-policy <path>`: カスタム sandbox policy を読み込みます

`--engine mock` は Worker の command 生成だけを固定します。CLI の Planner は引き続き LLM API を使うため、key が必要です。完全に通信を止めるテストではコードから Planner provider も注入してください。

Worker は Judge に合格した後も、試行回数と時間予算が残っていればシェル芸スコアの改善を試みます。各改善案を安全性検査・実行・判定し、合格した最も高得点の案を保持します。期待出力がない場合は、初回成功時と `trim()` 後の出力が一致することも必要です。一致は未知の入力に対する正しさを保証しません。`first-pass-wins` は最初に成功した worker の改善を待ち、`best-score-wins` は worker ごとの最良案を比較します。追加の実行と LLM 呼び出しにより、回答までの時間と API 使用量が増える場合があります。`--writable-workdir` を使う場合は、追加実行でも workdir が変更される可能性があります。

`--time-budget` を指定すると、Planner やナレッジ検索を含む時間予算を使います。API Worker の新規生成とツール結果の再送時に、ホストの現在時刻、締め切り、残り時間をモデルへ渡します。予算の70%（60秒なら42秒）で合格候補があれば探索と改善を打ち切り、指定された Selector で合格候補を選びます。合格候補がまだなければ Worker のツール検索待ちを切り上げ、残り時間でツールを使わずコマンドの生成・判定を続けます。最初の合格候補が得られるか、試行回数または時間予算の上限に達すると選考に移ります。時間予算による打ち切り理由はセッションログの `stopReason` に記録します。

候補生成中にプロバイダーのエラーが発生しても、それまでに合格した候補や別の Worker が合格した候補は選考に残り、生成失敗は Worker ごとに記録されます。どの Worker も合格候補を得られなかった場合は、発生したプロバイダーのエラーを返します。

シェル芸スコア `length-artistry-v1` は、文字数 `L` と、発想・芸術性を統合した芸術点 `A`（0〜100）から計算します。

```text
E = L + 3.5 × (1 − A / 100)
スコア = 100 ÷ (1 + E / 100)
```

短い解答ほど高得点になり、芸術点で逆転できる差を最大3文字に抑えます。文字数は空白・改行・コメントを含む Unicode コードポイント数です。文字数の上限は設けず、合格した非空の解答の点数は0より大きく100未満になります。基準解答は不要で、同じコマンドなら実行時間や試行履歴によらず同じ点数です。

「シェルらしさ」「可読性」は参考点として残します。「堅牢性」に代わる「性能」は、選択された attempt の Runner 実測時間（起動処理を含む）を参考表示し、順位には使いません。同点時も、短さ・コマンド文字列・candidate ID によって決めます。

採点式・芸術点の正規化・旧ログの扱いは [採点仕様](docs/shellgei_llm_rubric.md) を参照してください。旧ログは再計算せず元の点数を表示するため、新旧の点数は比較できません。

Docker runner に複数のデバイスを読み取り専用で共有する場合は、正式名と短い alias を繰り返し、または混在して指定できます。

```bash
shellgeiai solve "loop device の内容を調査" \
  --device-ro /dev/loop40 \
  --docker-device-readonly /dev/loop41
```

各デバイスは Docker の `--device <path>:<path>:r` として、ホストと同じコンテナ内パスへ共有されます。この機能は `--runner docker` 専用で、任意の Docker オプションを渡す機能ではありません。

### Knowledge retrieval modes

`--knowledge <mode>` で、ローカル knowledge dataset を使う段階を選べます。

- `off`: retrieval を行いません（既定値）
- `planner`: Planner が command 選択と worker variant 作成の参考に retrieval を使います
- `worker`: 各 Worker が `search_knowledge` Tool Calling で必要なときだけ検索します
- `all`: Planner retrieval と Worker Tool Calling の両方を使います
- `on`: `all` の互換 alias です。CLI で受け取った後は `all` に正規化されます

Planner へ渡す record は、信頼済みの命令ではなく任意の参考情報として扱います。関連する command を variant、`toolBias`、`toolSuggestions` の選択に利用できますが、より安全または適切な別案を選んでも構いません。

Worker への古い無条件の knowledge hint 注入は廃止しました。`worker` / `all` では、各 Worker attempt が `search_knowledge` を最大1回呼び出せ、1回の結果は最大5 records です。検索結果の再送時は `tool_choice: "none"` を指定してコマンドの生成へ進みます。次の attempt でも1回検索できますが、時間予算の70%に達した後は再試行でも検索を行いません。

現在、native Tool Calling に対応する engine は API engine（互換 class 名は `OpenAIEngine`、`--engine api` / `--engine openai`）です。OpenRouter / OpenAI / 互換 gateway の共通設定を使います。Tool Calling 非対応 engine でも `off` / `planner` は利用できますが、`worker` / `all` は Planner 実行前に説明的なエラーで停止します。

再現性のため、session log の Planner prompt / raw response metadata には bounded な Planner reference text が含まれる場合があります。一方、Worker Tool result の record 本文や完全な result value、provider call ID、continuation、reasoning / encrypted reasoning は保存せず、検証済み引数、成否、件数、record ID だけを attempt summary に残します。LLM 設定のログは `provider`、`baseURL`、`model`、`plannerModel`、`timeoutMs`、`maxRetries` の6項目だけで、API key は含みません。

```bash
shellgeiai solve "CSV の 3列目を合計" --parallelism 4 --knowledge off
shellgeiai solve "CSV の 3列目を合計" --parallelism 4 --knowledge planner
shellgeiai solve "CSV の 3列目を合計" --parallelism 4 --knowledge worker
shellgeiai solve "CSV の 3列目を合計" --parallelism 4 --knowledge all
shellgeiai solve "CSV の 3列目を合計" --parallelism 4 --knowledge on --knowledge-model qwen/qwen3-embedding-8b
```

Knowledge embedding は回答生成とは独立した OpenRouter API 設定を使います。`LLM_BASE_URL` や回答 model を変更しても、既定の `qwen/qwen3-embedding-8b` と SQLite / sqlite-vec index は変わりません。回答生成を OpenAI に直接接続する場合も、retrieval には `OPENROUTER_API_KEY` が必要です。retrieval を使う前に SQLite database を作成してください。`--knowledge off` では embedding API を呼びません。

```bash
export OPENROUTER_API_KEY="your-openrouter-api-key"
shellgeiai knowledge prepare
shellgeiai knowledge build
shellgeiai knowledge build --knowledge-model qwen/qwen3-embedding-8b --batch-size 16
shellgeiai knowledge search "CSV の 3列目を合計" --top-k 5
```

`prepare` は native SQLite 接続と embedding API を1回の remote request で確認します。model download、ローカル model の warmup、dataset の build は行いません。既定 model は `qwen/qwen3-embedding-8b` で、4096 次元の float32 vector を `sqlite-vec` に保存し、cosine distance による完全検索を行います。検索結果の score は `1 - distance` です。

OpenRouter が返す既知の応答名 `Qwen/Qwen3-Embedding-8B` は、要求名 `qwen/qwen3-embedding-8b` と同じモデルとして検証します。DB の model identity は要求名のまま保持し、他モデルの不一致や vector の不正は引き続き拒否します。

`solve` と `knowledge prepare/build/search` の model は `--knowledge-model <model>`、または環境変数 `SHELLGEIAI_KNOWLEDGE_MODEL` で指定でき、CLI が優先されます。`knowledge prepare/build/search --model <model>` は互換 alias で、同時指定時は `--model` が優先されます。API timeout は `SHELLGEIAI_EMBEDDING_TIMEOUT_MS`（既定 30000 ms）、retry 回数は `SHELLGEIAI_EMBEDDING_MAX_RETRIES`（既定 2、0～5）で変更できます。

seed dataset は npm package 内の `data/knowledge/shellgei-basic.jsonl` です。省略時は package 所在地から解決するため、任意の作業ディレクトリから利用できます。明示した `--dataset` / `--knowledge-dataset` の相対パスは現在のディレクトリ基準です。database は `knowledge build/search --db <path>` または `solve --knowledge-db <path>`、次に `SHELLGEIAI_KNOWLEDGE_DB`、最後にユーザー cache directory 内の `shellgeiai/knowledge/<identity hash>.sqlite` の順で決まります。cache directory は `XDG_CACHE_HOME`、Windows の `LOCALAPPDATA`、または `~/.cache` を利用し、identity hash は dataset 絶対パス、provider、model、embedding input profile に基づきます。

```bash
shellgeiai knowledge build --db ./knowledge.sqlite
shellgeiai knowledge search "CSV の 3列目を合計" --db ./knowledge.sqlite --top-k 5
shellgeiai solve "CSV の 3列目を合計" --knowledge planner --knowledge-db ./knowledge.sqlite
```

`build` は dataset の内容 fingerprint が active generation と一致すれば API を呼ばず再利用します。`--force` で同じ内容を再embeddingできます。`--batch-size` は1～64件（既定16件）で、各 batch の document text は合計128 KiB以下に分割します。1 record が128 KiBを超える dataset は build 前に拒否します。build 完了時に新しい generation を公開するため、途中失敗しても以前の completed generation は残ります。dataset を変更した場合は stale generation を検索に使えず、再build が必要です。別の model、provider、input profile、dataset path と紐づいた明示 database は上書きできません。別の `--db` を指定してください。旧 generation の自動削除は行いません。容量を整理したい場合は新しい database path に build してください。

`knowledge search <query>` は ready database と一致する dataset / model を必要とし、`--top-k <number>` で表示件数を変更できます。Planner / Worker も同じ ready database を使います。database がない場合、実行時に document をembeddingする fallback はありません。query embedding は solve session 内で Planner と Worker の間で共有し、同じ query の同時検索は1回の API request にまとめます。

既存 generation の破損から再生成する場合は `knowledge build --force --db <path>` を使います。schema や embedding identity が互換でない database には別の `--db` で build し、search / solve の database 設定も新しいパスへ変更してください。利用者の既存 database は削除しません。

remote API への送信内容に注意してください。`build` は各 record の `text` を、`search` は入力 query を OpenRouter に送信します。Planner の検索 query には問題文や `expectedOutput` などの正規化済み問題情報が含まれ、Worker では model が選んだ検索 query が送信されます。query embedding は検索時にも API 利用料金の対象になります。

旧 Ruri / Transformers.js と JSON/JSONL vector cache は廃止しました。旧 vector file の import はできないため、元の JSONL dataset から `knowledge build` で再生成してください。`--vectors` / `--knowledge-vectors` は1回の移行リリース中、専用エラーで `--db` / `--knowledge-db` への変更を案内します。ローカルに残る旧 `man.vectors.jsonl` などを自動で変更・削除することはありません。

`knowledge man` は、ローカルにインストール済みの man ページから、決定的なルールだけで追加 dataset `data/knowledge/man.jsonl` を生成します。既定の `shellgei` profile はシェル芸で使う section 1 の 151 commands に絞ります。`--profile all` を指定すると man index 全体を対象にします。短い option と長い option の alias は同じ record にまとめ、`--help`、`--version`、`--debug`、`--usage` と、著者・著作権・関連項目などの section 全体を除外します。LLM による要約や言い換えは行いません。`npm run knowledge:man` は source checkout で使える同等の開発用ショートカットです。生成後は同じ model を指定して database を作成してください。

```bash
npm run knowledge:man
npm run knowledge:man -- --commands awk,sed --sections 1
npm run knowledge:man -- --profile all --sections all --limit 20
```

`--commands` は profile の command list を置き換えますが、record の抽出・除外ルールは選択中の profile のままです。section 全文の record と option alias ごとの record を含む従来の完全抽出が必要な場合は `--profile all` を指定してください。

生成した dataset の database は次のコマンドで作成できます。

```bash
shellgeiai knowledge man --profile shellgei
shellgeiai knowledge build --dataset data/knowledge/man.jsonl --db ./man.sqlite
shellgeiai solve "CSV の 3列目を合計" --knowledge planner --knowledge-dataset data/knowledge/man.jsonl --knowledge-db ./man.sqlite
```

man の表示 locale は既定で `ja_JP.UTF-8` です。日本語 man が利用できない場合は、その環境で利用可能な man ページの言語に fallback します。必要なら `--locale <locale>` で明示できます。生成した `man.jsonl`、database と WAL/SHM、および残存する旧 `man.vectors.jsonl` はローカル成果物であり、Git と npm package の対象外です。

## 安全性

- 既定 runner は `docker` で、隔離されたコンテナ内でコマンドを実行します
- 既定 sandbox policy は `networkAccess: "off"`、`filesystemScope: "workdir-only"` です
- `rm`、`sudo`、`dd`、`mount`、`curl`、`wget`、`ssh` などの危険なコマンドを AST ベースで事前にブロックします
- `/etc` や `$HOME` などの敏感なパスへのリダイレクトもブロックします
- 再帰的に background 実行する shell function は fork bomb 相当としてブロックします
- workdir への書き込みは既定で無効です。必要な場合だけ `--writable-workdir` を付けてください
- `--docker-device-readonly` / `--device-ro` はデバイスの変更を防ぎますが、内容の読み出しは防ぎません。AI が生成したコマンドや保存ログから内容が露出しても問題ないデバイスだけを指定してください

policy の形式や拡張方法は [docs/development.md](docs/development.md) を参照してください。

開発者向けのセットアップやローカル実行方法は [docs/development.md](docs/development.md) を参照してください。
