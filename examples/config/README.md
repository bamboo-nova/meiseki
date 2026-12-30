# `.meiseki.json` の設定例

meiseki の設定を、プロジェクトごとにまとめて書く設定ファイルの例です。同じフォルダの [`.meiseki.json`](./.meiseki.json) を、使いたいプロジェクトのルートにコピーして使います。どの項目も省略でき、省略した項目は既定値になります。

```json
{
  "jev": {
    "meiseki": "ask",
    "yorisoi": "ask",
    "meaning": "allow",
    "rikai": "ask"
  },
  "jevOptions": {
    "parallel": 8,
    "timeoutMs": null
  },
  "hook": {
    "enabled": true,
    "totalMax": 3,
    "primaryMax": 0,
    "primaryRule": "no-double-negative-ja",
    "mask": true
  },
  "yorisoi": {
    "jevLevel": false
  }
}
```

## 項目の一覧

### `jev`: Jev へ送ってよいか（スコープごと）

| スコープ | 送る内容 | 既定値 | この例の値 |
|---|---|---|---|
| `meiseki` | 指摘箇所の文・段落の抜粋と質問 | `allow` | `ask` |
| `yorisoi` | 文書の先頭 48,000 文字（ほぼ全文） | `ask` | `ask` |
| `meaning` | 書き換えで変わった段落の原文と書き換え後（文書の大半になることがある） | `allow` | `allow` |
| `rikai` | 測定用のベンチマークのサンプル（スキルからは使わない） | `ask` | `ask` |

値の意味は次のとおりです。設定にないスコープ名は `ask` として扱います。

| 値 | 動き |
|---|---|
| `allow` | キーが設定されていれば、確認せずに送る |
| `ask` | スキルがユーザーに確認し、同意を得たときだけ送る。確認できない環境（CI・自律実行）では送らない |
| `deny` | 同意があっても送らない |

すべてのスコープをまとめて止める場合は、`{ "jev": "deny" }` と値を 1 つだけ書きます。

送った文章の保持を避けたい場合は、TypeSafe に申請して組織の ZDR（ゼロデータ保持）を有効にできます。無料で、どの組織でも申請できます。この例では、意味の判定（`meaning`）を素通しにし、それ以外は送るかどうかを都度選べるように `ask` にしています。外部へ一切送ってはいけない文書を扱う場合は、`deny` にするか、下の「設定ファイル以外で止める方法」を使ってください。

### `jevOptions`: Jev の送り方

| 項目 | 意味 | 既定値 | 対応する環境変数 |
|---|---|---|---|
| `parallel` | 意味の判定で、同時に送るリクエストの数（1〜8） | `8` | `MEISEKI_JEV_PARALLEL` |
| `timeoutMs` | 1 リクエストの待ち時間の上限（ミリ秒）。`null` なら各スクリプトの既定（文脈判断 10 秒、意味の判定 30 秒） | `null` | `TYPESAFE_JEV_TIMEOUT_MS` |

### `hook`: 書き込み時の自動検査（プラグイン利用時）

| 項目 | 意味 | 既定値 | 対応する環境変数 |
|---|---|---|---|
| `enabled` | 自動検査を使うか。`false` にすると、このフォルダより下では検査しない | `true` | `MEISEKI_HOOK_DISABLE=1`（`false` と同じ） |
| `pipeline` | 自動で動かす工程のリスト。新しく作った `.md` にはリストをそのまま求め、既存の `.md` の書き換えには `tensaku` を除いたリストを求める。`[]` で何も求めない | `["tensaku", "meiseki", "meaning-check"]` | `MEISEKI_HOOK_PIPELINE`（カンマ区切り。`none` で空） |
| `totalMax` | 指摘がこの件数以上なら、スキルの適用を求める | `3` | `MEISEKI_LINT_TOTAL_MAX` |
| `primaryMax` | 主要ルールの指摘を何件まで許すか | `0` | `MEISEKI_LINT_PRIMARY_MAX` |
| `primaryRule` | 主要ルール（ルール名の末尾一致） | `no-double-negative-ja` | `MEISEKI_LINT_PRIMARY_RULE` |
| `mask` | コード・引用・参考文献などを検査から外すか | `true` | `MEISEKI_LINT_NO_MASK=1`（`false` と同じ） |

`.meiseki.json` は、編集されたファイルのフォルダから親へさかのぼって探します。

`pipeline` の工程は、`tensaku`（添削）・`meiseki`（明晰化）・`meaning-check`（意味の確認）の 3 つです。次のどれかに当たるリストは使わず、既定のリストで進めて、理由をフックの通知に書きます。

- 知らない工程の名前がある、または同じ工程が 2 回ある
- `tensaku` が最初にない
- `meaning-check` が最後にない、または前に書き換える工程（`tensaku` か `meiseki`）がない

新しい `.md` でも添削しない動きにするには、`"pipeline": ["meiseki", "meaning-check"]` と書きます。`meaning-check` は、Jev のキーがなくても数値・識別子などの決定論の検算をします。

### `yorisoi`: やさしい日本語化

| 項目 | 意味 | 既定値 | 対応する環境変数 |
|---|---|---|---|
| `jevLevel` | 難易度の判定に Jev を使うか（`jev.yorisoi` が `deny` なら使わない） | `false` | `MEISEKI_JEV_YORISOI=1`（`true` と同じ） |

## ユーザー全体の設定でだけ書ける項目

次の項目は、プロジェクトの `.meiseki.json` に書いても読みません。プロジェクトのファイルは、他人のリポジトリを取り込んだだけで入ってくるためです。送り先を差し替えられるとキーや文章を別の場所へ送られてしまい、npx のパッケージを差し替えられると任意のコードを実行されてしまいます。ユーザー全体の設定 `~/.config/meiseki/config.json` か、環境変数で指定してください。全項目を書いた例は [`user-config.json`](./user-config.json) です。

| 項目 | 意味 | 既定値 | 対応する環境変数 |
|---|---|---|---|
| `jevOptions.endpoint` | Jev の送り先 | `https://api.typesafe.ai/v1/systemone` | `TYPESAFE_JEV_ENDPOINT` |
| `jevOptions.model` | Jev のモデル（判定の閾値は `jev-1.14.0` で決めた） | `jev-latest` | `TYPESAFE_JEV_MODEL` |
| `jevOptions.keyTtl` | キーをキャッシュする秒数（`0` でキャッシュしない。上限は `86400`） | `86400` | `TYPESAFE_JEV_KEY_TTL` |
| `hook.lintConfig` | 自動検査に使う textlint の設定ファイル | （同梱の設定） | `MEISEKI_LINT_CONFIG` |
| `hook.lintPackages` | 自動検査で npx に渡すパッケージ（`pkg@ver` の配列か空白区切り） | （同梱の構成） | `MEISEKI_LINT_PACKAGES` |

キー本体（`TYPESAFE_API_KEY`）と取得コマンド（`TYPESAFE_JEV_KEY_CMD`）は、どの設定ファイルにも書けません。キーは `node scripts/core/jev-judge.js --setup` で保存するか、環境変数で渡してください。

## 置き場所と読まれる順

項目ごとに、次の順で探して最初に見つかった値を使います。

1. 環境変数（セッション・CI 単位の上書き）
2. 作業ディレクトリ（フックでは編集されたファイルのフォルダ）から親へさかのぼって見つけた `.meiseki.json`
3. ユーザー全体の設定 `~/.config/meiseki/config.json`（書き方は同じ）
4. 既定値

項目ごとに探すので、近い `.meiseki.json` に書いていない項目は、親フォルダの `.meiseki.json` やユーザー全体の設定から読まれます。範囲外の値（たとえば `parallel` に 20）や型の違う値は無視され、次の候補に進みます。

環境変数 `MEISEKI_CONFIG_ROOT` でフォルダを指定すると、探すのはそのフォルダまでで、ユーザー全体の設定も読みません。外側に置いた `.meiseki.json` の影響を受けずにリポジトリのテストを実行するときに使います。

JSON として読めないファイル（末尾のカンマ、コメントなど）は、エラーを出さずに無視されます。

## 設定を確かめる

プロジェクトのルートで次を実行すると、効いている設定と、その値をどこから読んだかが分かります。テキストは送りません。

```bash
node <meiseki のパス>/scripts/core/meiseki-config.js --show
# "hook.totalMax": { "value": 3, "source": "/path/to/project/.meiseki.json" } など

node <meiseki のパス>/scripts/core/jev-judge.js --policy --scope yorisoi
# {"scope":"yorisoi","policy":"ask","source":"/path/to/project/.meiseki.json","key_configured":true}
```

プロジェクトに書いたが読まなかった項目（送り先など）は、`--show` の `ignored` に表示されます。

## 設定ファイル以外で止める方法

- プロジェクトのルートに空の `.meiseki-no-jev` ファイルを置く。親へさかのぼって探されるので、リポジトリ全体で止まる
- 環境変数 `MEISEKI_JEV_DISABLE=1` を設定する（セッション・CI 単位）。`{ "jev": "deny" }` と同じ働き

どちらも `.meiseki.json` より優先され、何も送りません。
