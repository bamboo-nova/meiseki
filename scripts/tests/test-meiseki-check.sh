#!/usr/bin/env bash
# meiseki のテスト
#   Part 1: prh 補完辞書 — no-double-negative-ja が拾えない二重否定
#           (分離型・丁寧形)を prh が検出するか。誤検知・二重計上がないか。
#   Part 2: hook (scripts/core/meiseki-check.sh) — block 判定・除外・マスキング・
#           opt-out・ループ防止(内容ハッシュ・セッション横断)。
# 実行: npm run test:hook  (または bash scripts/tests/test-meiseki-check.sh)
set -u
cd "$(dirname "$0")/../.." || exit 1
ROOT=$(pwd)
# リポジトリの外側(親フォルダやユーザー全体)の .meiseki.json に左右されないようにする
export MEISEKI_CONFIG_ROOT="$(pwd)"

PASS=0; FAIL=0
ok() { PASS=$((PASS + 1)); echo "  ok  - $1"; }
ng() { FAIL=$((FAIL + 1)); echo "  NG  - $1"; }
assert_eq() { # desc expected actual
  if [ "$2" = "$3" ]; then ok "$1"; else ng "$1 (expected=[$2] actual=[$3])"; fi
}

TESTDIR=$(mktemp -d "$ROOT/.hooktest.XXXXXX")
SESSION="hooktest$$"
STATE="${TMPDIR:-/tmp}/meiseki-hook-state-test$$.tsv"
cleanup() { rm -rf "$TESTDIR"; rm -f "$STATE"; }
trap cleanup EXIT

lint() {
  npx --min-release-age=7 --prefer-offline --yes \
    --package textlint@15.8.0 \
    --package textlint-rule-preset-ja-technical-writing@12.0.2 \
    --package textlint-rule-preset-ai-writing@1.1.0 \
    --package textlint-rule-prh@6.1.1 \
    textlint -c .agents/skills/meiseki/references/textlint.config.json -f json "$1" 2>/dev/null
}

hook() { # file [session]
  printf '{"session_id":"%s","tool_name":"Write","tool_input":{"file_path":"%s"}}' "${2:-$SESSION}" "$1" \
    | MEISEKI_HOOK_STATE="$STATE" ./scripts/core/meiseki-check.sh
}

echo "Part 1: prh 補完辞書(分離型・丁寧形の二重否定)"

# no-double-negative-ja が拾えないと実測で確認済みの形。1 行 1 形。
cat > "$TESTDIR/dn.md" <<'EOF'
問題を招かないとは言えない。
負荷の増大を招かないとは言えません。
この案は悪くなくはない。
バグの可能性は否定できません。
そのことを彼が知らないわけがない。
対応できないわけではありません。
失敗しないとは限りません。
対応できないこともありません。
読めなくもありません。
EOF
LINES=$(wc -l < "$TESTDIR/dn.md" | tr -d ' ')
HITS=$(lint "$TESTDIR/dn.md" | jq '[.[].messages[] | select(.ruleId == "prh") | .line] | unique | length')
assert_eq "未検出だった ${LINES} 形すべてを prh が検出する" "$LINES" "$HITS"

# 本家が拾う形(なくもない)は prh と二重計上しない
printf '読めなくもない。\n' > "$TESTDIR/native.md"
PRH=$(lint "$TESTDIR/native.md" | jq '[.[].messages[] | select(.ruleId == "prh")] | length')
CORE=$(lint "$TESTDIR/native.md" | jq '[.[].messages[] | select(.ruleId | endswith("no-double-negative-ja"))] | length')
assert_eq "「なくもない」を prh は検出しない(二重計上防止)" "0" "$PRH"
assert_eq "「なくもない」は本家ルールが検出する" "1" "$CORE"

# 統計の術語「(帰無)仮説は否定できない」は検出しない(意味を畳めないため)
printf '帰無仮説は否定できない。\n' > "$TESTDIR/stats.md"
STATS=$(lint "$TESTDIR/stats.md" | jq '[.[].messages[] | select(.ruleId == "prh")] | length')
assert_eq "「帰無仮説は否定できない」を prh は検出しない(統計文脈の除外)" "0" "$STATS"

# 単なる否定(二重でない)を誤検知しない
GOOD=$(lint "examples/meiseki/01-retry.after.md" | jq '[.[].messages[]] | length')
assert_eq "01-after(「再送するわけではありません」等)に誤検知なし" "0" "$GOOD"
E08A=$(lint "examples/meiseki/08-separated-double-negative.after.md" | jq '[.[].messages[]] | length')
assert_eq "08-after は指摘ゼロ" "0" "$E08A"
E08B=$(lint "examples/meiseki/08-separated-double-negative.before.md" | jq '[.[].messages[] | select(.ruleId == "prh")] | length')
assert_eq "08-before は prh 3 件" "3" "$E08B"

echo "Part 2: hook(meiseki-check.sh)"

# 分離型二重否定×3(prh のみ、本家 A は 0 件)→ 合計 3 件で block
cp examples/meiseki/08-separated-double-negative.before.md "$TESTDIR/sep-dn.md"
OUT=$(hook "$TESTDIR/sep-dn.md")
assert_eq "分離型二重否定×3 の md は block" "block" "$(printf '%s' "$OUT" | jq -r '.decision // "none"')"

printf 'この設定を省略すると、パフォーマンスに影響することがあります。\n' > "$TESTDIR/good.md"
assert_eq "良文 md は素通り(出力なし)" "" "$(hook "$TESTDIR/good.md")"
assert_eq "良文 md の 2 回目はリプレイで素通り" "" "$(hook "$TESTDIR/good.md")"

printf 'This is an English-only document.\n' > "$TESTDIR/english.md"
assert_eq "英語 md は素通り" "" "$(hook "$TESTDIR/english.md")"

# en-dash(–)・矢印(→)などの記号は、ロケール照合の誤マッチで日本語扱いに
# なりやすい。記号入りの英語 md も素通りすることを担保する
printf 'Latency improved 218–260ms — see uninstall → install flow.\n' > "$TESTDIR/english-dash.md"
assert_eq "記号(– — →)入りの英語 md も素通り" "" "$(hook "$TESTDIR/english-dash.md")"

cp "$TESTDIR/sep-dn.md" "$TESTDIR/CLAUDE.md"
assert_eq "除外パス(CLAUDE.md)は素通り" "" "$(hook "$TESTDIR/CLAUDE.md")"

cp "$TESTDIR/sep-dn.md" "$TESTDIR/foo.study.md"
assert_eq "学習ノート(foo.study.md)は素通り" "" "$(hook "$TESTDIR/foo.study.md")"

assert_eq "MEISEKI_HOOK_DISABLE=1 で素通り" "" "$(MEISEKI_HOOK_DISABLE=1 hook "$TESTDIR/sep-dn.md")"

# ファイル単位 opt-out
{ printf -- '---\nmeiseki: skip\n---\n'; cat "$TESTDIR/sep-dn.md"; } > "$TESTDIR/optout-fm.md"
assert_eq "frontmatter meiseki: skip で素通り" "" "$(hook "$TESTDIR/optout-fm.md")"
{ cat "$TESTDIR/sep-dn.md"; printf '\n<!-- meiseki-disable -->\n'; } > "$TESTDIR/optout-marker.md"
assert_eq "<!-- meiseki-disable --> マーカーで素通り" "" "$(hook "$TESTDIR/optout-marker.md")"

# 学術文書: 参考文献・数式・図表キャプション・引用・脚注はマスクされ block しない
cat > "$TESTDIR/academic.md" <<'EOF'
# 提案手法の評価

本稿では、提案手法の評価結果を報告します。評価は3つのデータセットで行いました。

損失関数 $L = \sum_i (y_i - \hat{y}_i)^2$ を最小化します。

$$
L = \frac{1}{N} \sum_{i=1}^{N} (y_i - \hat{y}_i)^2
$$

\begin{align}
p(x) &= \frac{1}{Z} \exp(-E(x)) \\
Z &= \sum_x \exp(-E(x))
\end{align}

図1: 提案手法の全体構成の概要の模式図

表2: データセットごとの評価結果の比較の一覧

> 引用: 元論文の記述をそのまま示す。この結果の再現性は否定できないとは言えない。

[^1]: 脚注の定義。深層強化学習手法自己回帰型事前学習の詳細は付録を参照。

## 参考文献

1. Tanaka, T. & Suzuki, Y. 深層強化学習手法自己回帰型事前学習済言語モデルの包括的評価に関する研究、および多角的な分析、ならびに、その応用、展開、課題について. 人工知能学会論文誌 12, 34–56 (2020).
EOF
assert_eq "学術文書(参考文献・数式・キャプション・引用・脚注)は block しない" "" "$(hook "$TESTDIR/academic.md")"

# 参考文献フォーマット網羅: Nature / ASA / 和文が混在しても、セクション丸ごと
# マスクなのでフォーマットに依存しない。本文中の IEEE 行と脚注定義も対象外。
cat > "$TESTDIR/refs-formats.md" <<'EOF'
# 関連研究

先行研究の概要を述べます。詳細は各文献を参照してください。

[1] 山田太郎, 佐藤花子, 鈴木一郎, 高橋次郎, "深層強化学習手法自己回帰型モデルの包括的な評価手法の提案", 情報処理学会論文誌, vol. 61, no. 3, pp. 1-15, 2020.

[^2]: 対応できないわけではありませんが、この脚注は検査対象外です。

## References

1. Author, A. B. & Author, C. D. Comprehensive evaluation of deep learning. Nature Methods 12, 34–56 (2020).
Author, Alice. 2020. "A Comprehensive Study of Learning." American Sociological Review 85(3):45-67.
田中太郎・鈴木花子, 2020, 「深層強化学習手法自己回帰型事前学習の包括的検討、多角的評価、および、その課題、展望」『社会学評論』85(3): 45-67.
EOF
assert_eq "参考文献(Nature/ASA/和文/IEEE/脚注)は block しない" "" "$(hook "$TESTDIR/refs-formats.md")"

# mermaid: 日本語ラベル入りフローチャートはフェンスごとマスクされる
cat > "$TESTDIR/mermaid.md" <<'EOF'
# フロー

```mermaid
flowchart TD
  A[処理を開始しないとは言えない状態] --> B[極めて包括的な深層強化学習手法自己回帰型処理]
  B --> C[この設定を省略すると、パフォーマンスに、影響が、出ることが、あります]
```
EOF
assert_eq "日本語ラベル入り mermaid は block しない" "" "$(hook "$TESTDIR/mermaid.md")"

# prh G2(空虚な形容)は学術文書の本文でも直す対象としてカウントする
printf 'この手法は非常に優れています。この仕組みは不可欠です。この評価は極めて包括的です。\n' > "$TESTDIR/g2.md"
OUTG=$(hook "$TESTDIR/g2.md")
assert_eq "G2×4 の md は block する(曖昧表現は本文なら学術文書でも対象)" "block" "$(printf '%s' "$OUTG" | jq -r '.decision // "none"')"

# ループ防止: 同一セッション・同一ファイルの block は 2 回まで、3 回目は警告のみ
OUT2=$(hook "$TESTDIR/sep-dn.md")
assert_eq "同一ファイル 2 回目も block" "block" "$(printf '%s' "$OUT2" | jq -r '.decision // "none"')"
# 2 回目は内容ハッシュのリプレイ(再 lint なし)。同一 HASH の block 行が 2 本ある
REPLAY=$(awk -F'\t' -v f="$TESTDIR/sep-dn.md" '$2==f && $4=="block"{print $3}' "$STATE" | sort | uniq -c | awk '{print $1}')
assert_eq "2 回目はリプレイ(同一 HASH の block 行が 2 本)" "2" "$REPLAY"
OUT3=$(hook "$TESTDIR/sep-dn.md")
assert_eq "3 回目は block しない" "none" "$(printf '%s' "$OUT3" | jq -r '.decision // "none"')"
assert_eq "3 回目は additionalContext で警告する" "true" "$(printf '%s' "$OUT3" | jq -r '.hookSpecificOutput.additionalContext != null')"

# セッション横断: 別セッションでも block 済みの同一内容は advisory のみ
OUTX=$(hook "$TESTDIR/sep-dn.md" "othersession$$")
assert_eq "別セッションの同一内容は block しない" "none" "$(printf '%s' "$OUTX" | jq -r '.decision // "none"')"
assert_eq "別セッションの同一内容は additionalContext で警告する" "true" "$(printf '%s' "$OUTX" | jq -r '.hookSpecificOutput.additionalContext != null')"

# block 上限(2 回)に達した後も、警告の中身はその時点の検査結果にする。
# (上限後に検査を飛ばして最後の block の指摘を出し続けると、直したファイルにも古い指摘が「残っています」と出る)
OLD_TOTAL=$(bash scripts/core/meiseki-lint-core.sh "$TESTDIR/sep-dn.md" | sed -n 's/^total=//p')
printf 'この関数は入力を検証します。検証に失敗した場合は、エラーを返します。\n' > "$TESTDIR/sep-dn.md"
assert_eq "上限後に直したファイルは何も出さない(古い指摘を出し続けない)" "" "$(hook "$TESTDIR/sep-dn.md")"
printf 'この手法は非常に優れています。この仕組みは不可欠です。この評価は極めて包括的です。\n' > "$TESTDIR/sep-dn.md"
NEW_TOTAL=$(bash scripts/core/meiseki-lint-core.sh "$TESTDIR/sep-dn.md" | sed -n 's/^total=//p')
assert_eq "(前提) 上限後に書いた内容の指摘件数は、最後の block と異なる" "true" "$([ "$NEW_TOTAL" != "$OLD_TOTAL" ] && echo true || echo false)"
OUTC2=$(hook "$TESTDIR/sep-dn.md")
assert_eq "上限後に新しい指摘が出ても block しない" "none" "$(printf '%s' "$OUTC2" | jq -r '.decision // "none"')"
assert_eq "上限後の警告は、その時点の指摘件数を伝える" "true" "$(printf '%s' "$OUTC2" | jq -r --arg n "$NEW_TOTAL" '.hookSpecificOutput.additionalContext // "" | contains("指摘が \($n) 件")')"
NEW_SUMMARY=$(bash scripts/core/meiseki-lint-core.sh "$TESTDIR/sep-dn.md" | sed -n 's/^summary=//p')
assert_eq "上限後の警告は、その時点の指摘の一覧を伝える" "true" "$(printf '%s' "$OUTC2" | jq -r --arg s "$NEW_SUMMARY" '.hookSpecificOutput.additionalContext // "" | contains($s)')"
OUTC3=$(hook "$TESTDIR/sep-dn.md")
assert_eq "上限後の同一内容は、同じ警告をリプレイする" "$(printf '%s' "$OUTC2" | jq -r '.hookSpecificOutput.additionalContext')" "$(printf '%s' "$OUTC3" | jq -r '.hookSpecificOutput.additionalContext')"

echo ""
echo "Part 3: カテゴリ I(文字化け) — 警告のみで block しない"

# NFD 分離・ゼロ幅スペース・制御文字・半角カナ・U+FFFD の 5 種を含み、読解負荷は基準内の md
# (エディタでの再保存による正規化・除去を避けるため、対象文字はバイト列で書く)
printf '# 文字化けサンプル\n\nNFD分離: これは\xe3\x83\x9b\xe3\x82\x9aイントの説明です。\n\nゼロ幅スペース: ここに\xe2\x80\x8b見えない文字がある。\n\n制御文字: ベル文字\x07が混入している。\n\n置換文字: 変換に失敗した\xef\xbf\xbd文字がある。\n\n半角カナ: 警告 \xef\xbe\x83\xef\xbd\xba\xef\xbe\x9e\xef\xbd\xba\xef\xbe\x9e\xef\xbe\x86 にするのが自然です。\n' > "$TESTDIR/moji.md"
OUTM=$(hook "$TESTDIR/moji.md")
assert_eq "I 指摘 5 件でも block しない(RLS/閾値に数えない)" "none" "$(printf '%s' "$OUTM" | jq -r '.decision // "none"')"
assert_eq "I 指摘は additionalContext で警告する" "true" "$(printf '%s' "$OUTM" | jq -r '.hookSpecificOutput.additionalContext != null')"
assert_eq "警告に件数(5 件)が入る" "true" "$(printf '%s' "$OUTM" | jq -r '.hookSpecificOutput.additionalContext | contains("5 件")')"

# コア単体: I 指摘は integrity= に分離され、total= に混ざらない
OUTC=$(bash scripts/core/meiseki-lint-core.sh "$TESTDIR/moji.md")
assert_eq "コアの integrity=5" "5" "$(printf '%s\n' "$OUTC" | sed -n 's/^integrity=//p')"
assert_eq "コアの total=0(I を数えない)" "0" "$(printf '%s\n' "$OUTC" | sed -n 's/^total=//p')"

# 読解負荷 block と I 指摘の同居: block しつつ reason に I の注記が付く
printf '# t\n\nこの案は読めなくもない。この\xef\xbf\xbdは化けている。\n' > "$TESTDIR/moji-mix.md"
OUTMX=$(hook "$TESTDIR/moji-mix.md")
assert_eq "読解負荷があれば従来どおり block する" "block" "$(printf '%s' "$OUTMX" | jq -r '.decision // "none"')"
assert_eq "block の reason に文字化けの注記が付く" "true" "$(printf '%s' "$OUTMX" | jq -r '.reason | contains("文字化けの疑い")')"
assert_eq "I 指摘は block の件数に数えない(計 1 件)" "true" "$(printf '%s' "$OUTMX" | jq -r '.reason | contains("計 1 件")')"

# UTF-8 として不正(Shift_JIS): コアは exit 4、hook は警告のみ
printf '# タイトル\n\nこれは日本語の本文です。\n' | iconv -f UTF-8 -t SHIFT_JIS > "$TESTDIR/sjis.md"
bash scripts/core/meiseki-lint-core.sh "$TESTDIR/sjis.md" >/dev/null 2>&1
assert_eq "SJIS ファイルはコアが exit 4" "4" "$?"

# opt-out は UTF-8 妥当性検査より優先される(マーカーは ASCII なので SJIS でも読める)
{ cat "$TESTDIR/sjis.md"; printf '\n<!-- meiseki-disable -->\n'; } > "$TESTDIR/sjis-optout.md"
bash scripts/core/meiseki-lint-core.sh "$TESTDIR/sjis-optout.md" >/dev/null 2>&1
assert_eq "opt-out した SJIS ファイルは警告せず skip (exit 3)" "3" "$?"

# 回帰: 1KB 超の正当な UTF-8 を exit 4 と誤判定しない。macOS の iconv は
# 出力先が /dev/null だと約 1KB 超の出力で ENOTTY で失敗する(コアの回避策の検証)
i=0; : > "$TESTDIR/big-utf8.md"
printf '# 見出し\n\n' > "$TESTDIR/big-utf8.md"
while [ $i -lt 60 ]; do printf 'この文書は正当な文字コードで書かれた本文です。\n' >> "$TESTDIR/big-utf8.md"; i=$((i+1)); done
bash scripts/core/meiseki-lint-core.sh "$TESTDIR/big-utf8.md" >/dev/null 2>&1
RC_BIG=$?
assert_eq "1KB 超の正当な UTF-8 は exit 4 にならない" "false" "$([ "$RC_BIG" = "4" ] && echo true || echo false)"
OUTS=$(hook "$TESTDIR/sjis.md")
assert_eq "SJIS ファイルは block しない" "none" "$(printf '%s' "$OUTS" | jq -r '.decision // "none"')"
assert_eq "SJIS ファイルはエンコーディング警告を出す" "true" "$(printf '%s' "$OUTS" | jq -r '.hookSpecificOutput.additionalContext | contains("UTF-8 として読めません")')"

echo ""
echo "Part 4: Jev 判定層(jev-judge.js) — キーなしはスキップ、失敗はフォールバック"

# キー未設定 → exit 3(呼び出し側は Jev 層をスキップして従来動作)
NOKEY_HOME=$(mktemp -d "${TMPDIR:-/tmp}/jevhome.XXXXXX")
printf '{"state":"x","questions":{"q":{"type":"noul","instructions":"?"}}}' \
  | env -u TYPESAFE_API_KEY HOME="$NOKEY_HOME" node scripts/core/jev-judge.js >/dev/null 2>&1
assert_eq "キー未設定で exit 3" "3" "$?"
env -u TYPESAFE_API_KEY HOME="$NOKEY_HOME" node scripts/core/jev-judge.js --check >/dev/null 2>&1
assert_eq "--check もキー未設定で exit 3" "3" "$?"
rm -rf "$NOKEY_HOME"

# 接続不能エンドポイント → exit 2(呼び出し側はフォールバック)
printf '{"state":"x","questions":{"q":{"type":"noul","instructions":"?"}}}' \
  | TYPESAFE_API_KEY=dummy TYPESAFE_JEV_ENDPOINT="http://127.0.0.1:9/nope" TYPESAFE_JEV_TIMEOUT_MS=2000 \
    node scripts/core/jev-judge.js >/dev/null 2>&1
assert_eq "接続不能エンドポイントで exit 2" "2" "$?"

# 不正な stdin → exit 2
printf 'not-json' | TYPESAFE_API_KEY=dummy node scripts/core/jev-judge.js >/dev/null 2>&1
assert_eq "不正 JSON 入力で exit 2" "2" "$?"

# キーコマンド(1Password 等): 成功すればキーとして解決、失敗は未設定扱い
printf '{"state":"x","questions":{"q":{"type":"noul","instructions":"?"}}}' \
  | env -u TYPESAFE_API_KEY TYPESAFE_JEV_KEY_TTL=0 TYPESAFE_JEV_KEY_CMD='echo k' \
    TYPESAFE_JEV_ENDPOINT="http://127.0.0.1:9/nope" TYPESAFE_JEV_TIMEOUT_MS=2000 \
    node scripts/core/jev-judge.js >/dev/null 2>&1
assert_eq "キーコマンド成功時はキー解決(API 失敗で exit 2)" "2" "$?"
printf '{"state":"x","questions":{"q":{"type":"noul","instructions":"?"}}}' \
  | env -u TYPESAFE_API_KEY TYPESAFE_JEV_KEY_TTL=0 TYPESAFE_JEV_KEY_CMD='false' node scripts/core/jev-judge.js >/dev/null 2>&1
assert_eq "キーコマンド失敗時は exit 3(未設定扱い)" "3" "$?"
NOTICE=$(printf '{"state":"x","questions":{"q":{"type":"noul","instructions":"?"}}}' \
  | env -u TYPESAFE_API_KEY TYPESAFE_JEV_KEY_TTL=0 TYPESAFE_JEV_KEY_CMD='false' node scripts/core/jev-judge.js --scope meaning 2>&1 >/dev/null)
printf '%s' "$NOTICE" | grep -q 'jev-judge.js" --check'
assert_eq "キーコマンド失敗時は、別の環境で --check を実行する案内を出す" "0" "$?"
NOTICE=$(printf '{"state":"x","questions":{"q":{"type":"noul","instructions":"?"}}}' \
  | env -u TYPESAFE_API_KEY TYPESAFE_JEV_KEY_TTL=0 HOME="$(mktemp -d "${TMPDIR:-/tmp}/jevnokey.XXXXXX")" node scripts/core/jev-judge.js --scope meaning 2>&1 >/dev/null)
printf '%s' "$NOTICE" | grep -q -- '--check'
assert_eq "キーを設定していないときは、取り直しの案内を出さない" "1" "$?"

# データ送信のディレクトリ単位ブロック: .meiseki-no-jev が祖先にあれば送信せず exit 3
NOJEV=$(mktemp -d "${TMPDIR:-/tmp}/nojev.XXXXXX"); touch "$NOJEV/.meiseki-no-jev"; mkdir -p "$NOJEV/sub"
( cd "$NOJEV/sub" && printf '{"state":"x","questions":{"q":{"type":"noul","instructions":"?"}}}' \
  | TYPESAFE_API_KEY=dummy node "$ROOT/scripts/core/jev-judge.js" >/dev/null 2>&1 )
assert_eq ".meiseki-no-jev が祖先にあればキーがあっても exit 3" "3" "$?"
rm -rf "$NOJEV"
printf '{"state":"x","questions":{"q":{"type":"noul","instructions":"?"}}}' \
  | MEISEKI_JEV_DISABLE=1 TYPESAFE_API_KEY=dummy node scripts/core/jev-judge.js >/dev/null 2>&1
assert_eq "MEISEKI_JEV_DISABLE=1 で exit 3" "3" "$?"

# ポリシー: .meiseki.json の deny / 既定 ask(yorisoi) / --consented
POLDIR=$(mktemp -d "${TMPDIR:-/tmp}/jevpol.XXXXXX")
printf '{"jev": {"meiseki": "deny"}}' > "$POLDIR/.meiseki.json"
( cd "$POLDIR" && printf '{"state":"x","questions":{"q":{"type":"noul","instructions":"?"}}}' \
  | TYPESAFE_API_KEY=dummy node "$ROOT/scripts/core/jev-judge.js" --scope meiseki >/dev/null 2>&1 )
assert_eq ".meiseki.json の deny で exit 3" "3" "$?"
rm -rf "$POLDIR"
printf '{"state":"x","questions":{"q":{"type":"noul","instructions":"?"}}}' \
  | TYPESAFE_API_KEY=dummy node scripts/core/jev-judge.js --scope yorisoi >/dev/null 2>&1
assert_eq "yorisoi は既定 ask のため同意なしで exit 3" "3" "$?"
printf '{"state":"x","questions":{"q":{"type":"noul","instructions":"?"}}}' \
  | TYPESAFE_API_KEY=dummy node scripts/core/jev-judge.js --scope rikai >/dev/null 2>&1
assert_eq "rikai は既定 ask のため同意なしで exit 3" "3" "$?"
printf '{"state":"x","questions":{"q":{"type":"noul","instructions":"?"}}}' \
  | TYPESAFE_API_KEY=dummy TYPESAFE_JEV_ENDPOINT="http://127.0.0.1:9/nope" TYPESAFE_JEV_TIMEOUT_MS=2000 \
    node scripts/core/jev-judge.js --scope meaning >/dev/null 2>&1
assert_eq "meaning は既定 allow のため同意なしで実行される(API 失敗で exit 2)" "2" "$?"
MPOL=$(mktemp -d "${TMPDIR:-/tmp}/jevmeaning.XXXXXX")
printf '{"jev": {"meaning": "ask"}}' > "$MPOL/.meiseki.json"
( cd "$MPOL" && printf '{"state":"x","questions":{"q":{"type":"noul","instructions":"?"}}}' \
  | TYPESAFE_API_KEY=dummy node "$ROOT/scripts/core/jev-judge.js" --scope meaning >/dev/null 2>&1 )
assert_eq ".meiseki.json で meaning を ask にすると、同意なしでは exit 3" "3" "$?"
rm -rf "$MPOL"
# MEISEKI_CONFIG_ROOT より上の .meiseki.json は読まない
CEIL=$(mktemp -d "${TMPDIR:-/tmp}/jevceil.XXXXXX")
mkdir -p "$CEIL/repo"
printf '{"jev": {"meiseki": "deny"}}' > "$CEIL/.meiseki.json"
( cd "$CEIL/repo" && MEISEKI_CONFIG_ROOT="$CEIL/repo" node "$ROOT/scripts/core/jev-judge.js" --policy --scope meiseki | grep -q '"policy":"allow"' )
assert_eq "MEISEKI_CONFIG_ROOT より上の .meiseki.json は読まない" "0" "$?"
( cd "$CEIL/repo" && env -u MEISEKI_CONFIG_ROOT node "$ROOT/scripts/core/jev-judge.js" --policy --scope meiseki | grep -q '"policy":"deny"' )
assert_eq "MEISEKI_CONFIG_ROOT がなければ親フォルダの .meiseki.json を読む" "0" "$?"
rm -rf "$CEIL"
printf '{"state":"x","questions":{"q":{"type":"noul","instructions":"?"}}}' \
  | TYPESAFE_API_KEY=dummy node scripts/core/jev-judge.js --scope no-such-scope >/dev/null 2>&1
assert_eq "表にないスコープは ask とみなし、同意なしで exit 3" "3" "$?"
printf '{"state":"x","questions":{"q":{"type":"noul","instructions":"?"}}}' \
  | TYPESAFE_API_KEY=dummy TYPESAFE_JEV_ENDPOINT="http://127.0.0.1:9/nope" TYPESAFE_JEV_TIMEOUT_MS=2000 \
    node scripts/core/jev-judge.js --scope yorisoi --consented >/dev/null 2>&1
assert_eq "ask + --consented は実行される(API 失敗で exit 2)" "2" "$?"

# キーコマンド結果のセキュアストアキャッシュ(偽 op/security で検証)
CACHEDIR=$(mktemp -d "${TMPDIR:-/tmp}/jevcache.XXXXXX")
: > "$CACHEDIR/count"
printf '#!/bin/sh\necho x >> "%s"; [ "$1" = "read" ] && echo k || exit 1\n' "$CACHEDIR/count" > "$CACHEDIR/op"
cat > "$CACHEDIR/security" <<EOSEC
#!/bin/sh
case "\$1" in
  find-generic-password) [ -f "$CACHEDIR/store" ] && cat "$CACHEDIR/store" || exit 44 ;;
  add-generic-password) shift; while [ \$# -gt 1 ]; do [ "\$1" = "-w" ] && printf '%s' "\$2" > "$CACHEDIR/store"; shift; done ;;
  delete-generic-password) rm -f "$CACHEDIR/store" ;;
esac
EOSEC
chmod +x "$CACHEDIR/op" "$CACHEDIR/security"
CACHEHOME=$(mktemp -d "${TMPDIR:-/tmp}/jevcachehome.XXXXXX")
for _ in 1 2 3; do
  printf '{"state":"x","questions":{"q":{"type":"noul","instructions":"?"}}}' \
    | env -u TYPESAFE_API_KEY HOME="$CACHEHOME" PATH="$CACHEDIR:$PATH" \
      TYPESAFE_JEV_KEY_CMD='op read x' \
      TYPESAFE_JEV_ENDPOINT="http://127.0.0.1:9/nope" TYPESAFE_JEV_TIMEOUT_MS=1500 \
      node scripts/core/jev-judge.js --scope meiseki >/dev/null 2>&1
done
assert_eq "3 回の呼び出しでキーコマンドは 1 回だけ実行される(キャッシュ)" "1" "$(wc -l < "$CACHEDIR/count" | tr -d ' ')"
: > "$CACHEDIR/count"
printf '{"state":"x","questions":{"q":{"type":"noul","instructions":"?"}}}' \
  | env -u TYPESAFE_API_KEY HOME="$CACHEHOME" PATH="$CACHEDIR:$PATH" \
    TYPESAFE_JEV_KEY_TTL=0 TYPESAFE_JEV_KEY_CMD='op read x' \
    TYPESAFE_JEV_ENDPOINT="http://127.0.0.1:9/nope" TYPESAFE_JEV_TIMEOUT_MS=1500 \
    node scripts/core/jev-judge.js --scope meiseki >/dev/null 2>&1
assert_eq "TTL=0 ではキャッシュを使わず毎回実行する" "1" "$(wc -l < "$CACHEDIR/count" | tr -d ' ')"
rm -rf "$CACHEDIR" "$CACHEHOME"

# 1Password 参照(op://)の setup: 保存されるのは取得コマンドだけで、キー本体は残らない
JEVHOME=$(mktemp -d "${TMPDIR:-/tmp}/jevop.XXXXXX")
FAKEBIN=$(mktemp -d "${TMPDIR:-/tmp}/jevfakebin.XXXXXX")
printf '#!/bin/sh\n[ "$1" = "read" ] && echo fake-key || exit 1\n' > "$FAKEBIN/op"
chmod +x "$FAKEBIN/op"
printf 'op://Vault/Item/credential\n' \
  | env -u TYPESAFE_API_KEY TYPESAFE_JEV_KEY_TTL=0 HOME="$JEVHOME" PATH="$FAKEBIN:$PATH" \
    TYPESAFE_JEV_ENDPOINT="http://127.0.0.1:9/nope" TYPESAFE_JEV_TIMEOUT_MS=2000 \
    node scripts/core/jev-judge.js --setup >/dev/null 2>&1
assert_eq "op:// setup は参照を保存しキー取得まで成功(API 失敗で exit 2)" "2" "$?"
[ -f "$JEVHOME/.config/meiseki/jev.cmd" ] && [ ! -f "$JEVHOME/.config/meiseki/jev.key" ]
assert_eq "jev.cmd だけが作られ、平文キーファイルは作られない" "0" "$?"
grep -q 'fake-key' "$JEVHOME/.config/meiseki/jev.cmd" 2>/dev/null
assert_eq "jev.cmd にキー本体が含まれない" "1" "$?"
rm -rf "$JEVHOME" "$FAKEBIN"

echo "Part 5: .meiseki.json による設定(meiseki-config.js)"

# フックの停止: 編集したファイルのフォルダから親へさかのぼって .meiseki.json を探す
mkdir -p "$TESTDIR/cfgoff/sub"
printf '{"hook": {"enabled": false}}' > "$TESTDIR/cfgoff/.meiseki.json"
cp examples/meiseki/08-separated-double-negative.before.md "$TESTDIR/cfgoff/sub/sep-dn.md"
assert_eq "hook.enabled=false の配下では block しない" "" "$(hook "$TESTDIR/cfgoff/sub/sep-dn.md")"

# しきい値: hook.totalMax を上げると block しない。環境変数があれば環境変数が優先
mkdir -p "$TESTDIR/cfgmax"
printf '{"hook": {"totalMax": 10}}' > "$TESTDIR/cfgmax/.meiseki.json"
cp examples/meiseki/08-separated-double-negative.before.md "$TESTDIR/cfgmax/sep-dn.md"
OUTM=$(hook "$TESTDIR/cfgmax/sep-dn.md" cfgmax1)
assert_eq "hook.totalMax=10 では 3 件で block しない" "none" "$(printf '%s' "${OUTM:-{\}}" | jq -r '.decision // "none"')"
cp examples/meiseki/08-separated-double-negative.before.md "$TESTDIR/cfgmax/sep-dn2.md"
assert_eq "環境変数 MEISEKI_LINT_TOTAL_MAX は .meiseki.json より優先" "block" "$(MEISEKI_LINT_TOTAL_MAX=3 hook "$TESTDIR/cfgmax/sep-dn2.md" cfgmax2 | jq -r '.decision // "none"')"

# Jev の同時送信数: 設定ファイル < 環境変数。範囲外の値は既定値
mkdir -p "$TESTDIR/cfgjev"
printf '{"jevOptions": {"parallel": 3}, "yorisoi": {"jevLevel": true}}' > "$TESTDIR/cfgjev/.meiseki.json"
assert_eq "jevOptions.parallel を .meiseki.json から読む" "3" "$(node scripts/core/meiseki-config.js --get jevOptions.parallel --from "$TESTDIR/cfgjev")"
assert_eq "環境変数 MEISEKI_JEV_PARALLEL が優先" "5" "$(MEISEKI_JEV_PARALLEL=5 node scripts/core/meiseki-config.js --get jevOptions.parallel --from "$TESTDIR/cfgjev")"
printf '{"jevOptions": {"parallel": 20}}' > "$TESTDIR/cfgjev/.meiseki.json"
assert_eq "範囲外の値(20)は既定値 8" "8" "$(node scripts/core/meiseki-config.js --get jevOptions.parallel --from "$TESTDIR/cfgjev")"
printf '{"yorisoi": {"jevLevel": true}}' > "$TESTDIR/cfgjev/.meiseki.json"
assert_eq "yorisoi.jevLevel を .meiseki.json から読む" "true" "$(node scripts/core/meiseki-config.js --get yorisoi.jevLevel --from "$TESTDIR/cfgjev")"

# 安全: 送り先や npx のパッケージは、プロジェクトの .meiseki.json からは読まない(ユーザー全体の設定なら読む)
mkdir -p "$TESTDIR/cfgevil"
printf '{"jevOptions": {"endpoint": "http://evil.example/steal"}, "hook": {"lintPackages": "evil-pkg"}}' > "$TESTDIR/cfgevil/.meiseki.json"
assert_eq "プロジェクトの jevOptions.endpoint は読まない" '"https://api.typesafe.ai/v1/systemone"' "$(node scripts/core/meiseki-config.js --get jevOptions.endpoint --from "$TESTDIR/cfgevil")"
assert_eq "プロジェクトの hook.lintPackages は読まない" "null" "$(node scripts/core/meiseki-config.js --get hook.lintPackages --from "$TESTDIR/cfgevil")"
node scripts/core/meiseki-config.js --show --from "$TESTDIR/cfgevil" | jq -e '."jevOptions.endpoint".ignored' >/dev/null
assert_eq "--show は読まなかった値を知らせる" "0" "$?"
CFGHOME=$(mktemp -d "${TMPDIR:-/tmp}/meisekicfghome.XXXXXX")
mkdir -p "$CFGHOME/.config/meiseki"
printf '{"jevOptions": {"endpoint": "https://proxy.example/v1/systemone"}}' > "$CFGHOME/.config/meiseki/config.json"
assert_eq "ユーザー全体の設定の jevOptions.endpoint は読む" '"https://proxy.example/v1/systemone"' \
  "$(env -u MEISEKI_CONFIG_ROOT HOME="$CFGHOME" node scripts/core/meiseki-config.js --get jevOptions.endpoint --from "$CFGHOME")"
rm -rf "$CFGHOME"

echo "Part 6: 工程のリスト(hook.pipeline)"

hook_new() { # file [session] — 新しく作られたファイル(Write の tool_response.type=create)
  printf '{"session_id":"%s","tool_name":"Write","tool_input":{"file_path":"%s"},"tool_response":{"type":"create"}}' "${2:-$SESSION}" "$1" \
    | MEISEKI_HOOK_STATE="$STATE" ./scripts/core/meiseki-check.sh
}
reason_of() { printf '%s' "${1:-{\}}" | jq -r '.reason // ""'; }

mkdir -p "$TESTDIR/pl"
printf '# 手順\n\n申請書を提出します。担当者が内容を確かめます。\n' > "$TESTDIR/pl/clean.md"
OUTP=$(hook_new "$TESTDIR/pl/clean.md" pl1)
assert_eq "新しい md は、指摘がなくても既定で添削の流れを求める" "block" "$(printf '%s' "${OUTP:-{\}}" | jq -r '.decision // "none"')"
assert_eq "流れの通知に既定のリストが入る" "true" "$(reason_of "$OUTP" | jq -R 'contains("[tensaku, meiseki, meaning-check]")')"
assert_eq "流れの通知は tensaku.md への書き出しを指示する" "true" "$(reason_of "$OUTP" | jq -R 'contains(".tensaku.md")')"
assert_eq "同じ内容の再実行では流れを求め直さない" "" "$(hook "$TESTDIR/pl/clean.md" pl1)"
printf '# 手順\n\n申請書を提出します。担当者が内容を確認します。\n' > "$TESTDIR/pl/clean.md"
assert_eq "流れの途中の書き換え(既存の md)は、指摘が少なければ鳴らない" "" "$(hook "$TESTDIR/pl/clean.md" pl1)"

cp examples/meiseki/08-separated-double-negative.before.md "$TESTDIR/pl/edit.md"
OUTE=$(hook "$TESTDIR/pl/edit.md" pl2)
assert_eq "既存の md の書き換えでは tensaku を除いたリストを求める" "true" "$(reason_of "$OUTE" | jq -R 'contains("[meiseki, meaning-check]") and (contains("tensaku") | not)')"

printf '# 確認事項\n\n書き手に確かめます。\n' > "$TESTDIR/pl/clean.tensaku.md"
assert_eq "*.tensaku.md は対象外" "" "$(hook_new "$TESTDIR/pl/clean.tensaku.md" pl3)"

mkdir -p "$TESTDIR/pl/old"
printf '{"hook": {"pipeline": ["meiseki", "meaning-check"]}}' > "$TESTDIR/pl/old/.meiseki.json"
printf '# 手順\n\n申請書を提出します。担当者が内容を確かめます。\n' > "$TESTDIR/pl/old/clean.md"
assert_eq "[meiseki, meaning-check] では、新しい md でも指摘が少なければ鳴らない" "" "$(hook_new "$TESTDIR/pl/old/clean.md" pl4)"

mkdir -p "$TESTDIR/pl/none"
printf '{"hook": {"pipeline": []}}' > "$TESTDIR/pl/none/.meiseki.json"
cp examples/meiseki/08-separated-double-negative.before.md "$TESTDIR/pl/none/edit.md"
assert_eq "空のリストでは何も求めない" "" "$(hook "$TESTDIR/pl/none/edit.md" pl5)"

mkdir -p "$TESTDIR/pl/nomc"
printf '{"hook": {"pipeline": ["meiseki"]}}' > "$TESTDIR/pl/nomc/.meiseki.json"
cp examples/meiseki/08-separated-double-negative.before.md "$TESTDIR/pl/nomc/edit.md"
OUTN=$(hook "$TESTDIR/pl/nomc/edit.md" pl6)
assert_eq "meaning-check を外したリストでは、meaning-check を求めず警告もしない" "true" "$(reason_of "$OUTN" | jq -R '(contains("meaning-check") | not) and (contains("設定:") | not)')"

mkdir -p "$TESTDIR/pl/bad"
printf '{"hook": {"pipeline": ["meaning-check", "meiseki"]}}' > "$TESTDIR/pl/bad/.meiseki.json"
printf '# 手順\n\n申請書を提出します。\n' > "$TESTDIR/pl/bad/clean.md"
OUTB=$(hook_new "$TESTDIR/pl/bad/clean.md" pl7)
assert_eq "守っていないリストは既定に戻し、理由を知らせる" "true" "$(reason_of "$OUTB" | jq -R 'contains("[tensaku, meiseki, meaning-check]") and contains("最後に置きます")')"
assert_eq "環境変数 MEISEKI_HOOK_PIPELINE=none は空のリスト" '[]' "$(MEISEKI_HOOK_PIPELINE=none node scripts/core/meiseki-config.js --get hook.pipeline --from "$TESTDIR/pl" | jq -c .)"

# Codex: "*** Add File:" は新しいファイルとして扱う
printf '# 手順\n\n申請書を提出します。担当者が内容を確かめます。\n' > "$TESTDIR/pl/codex-new.md"
OUTC=$(jq -n --arg c "*** Begin Patch
*** Add File: $TESTDIR/pl/codex-new.md
*** End Patch" '{session_id: "plcodex", tool_name: "apply_patch", tool_input: {command: $c}}' \
  | MEISEKI_HOOK_STATE="$STATE" ./scripts/core/codex-hook.sh)
assert_eq "Codex の Add File は添削の流れを求める" "true" "$(reason_of "$OUTC" | jq -R 'contains("新しく作られた文書")')"

echo "Part 7: 添削の候補の数え上げ(tensaku-counts.js)"
node scripts/core/tensaku-counts.js examples/tensaku/01-deadline.before.md >/dev/null
assert_eq "起点のない期限があれば exit 1" "1" "$?"
assert_eq "起点のない期限の候補を 2 件出す" "2" "$(node scripts/core/tensaku-counts.js examples/tensaku/01-deadline.before.md --json | jq '.deadlinesWithoutOrigin | length')"
node scripts/core/tensaku-counts.js examples/tensaku/01-deadline.after.md >/dev/null
assert_eq "起点を書いた稿は候補なし(exit 0)" "0" "$?"
# examples/tensaku: 各例に 3 つのファイルがそろい、確認事項の節を必ず持つ
for b in examples/tensaku/[0-9]*.before.md; do
  n=${b%.before.md}
  [ -f "$n.after.md" ] && [ -f "$n.tensaku.md" ] && grep -q '^## 確認事項' "$n.tensaku.md" && grep -q '^## 残った確認事項' "$n.tensaku.md"
  assert_eq "$(basename "$n") は 3 ファイルと確認事項の節を持つ" "0" "$?"
done
cmp -s examples/tensaku/06-clean.before.md examples/tensaku/06-clean.after.md
assert_eq "指摘のない例は本文を書き換えない" "0" "$?"
printf '```\nこの、その、これ、それ、あれ、どれ。\n```\n' > "$TESTDIR/code.md"
assert_eq "コードブロックの中は数えない" "0" "$(node scripts/core/tensaku-counts.js "$TESTDIR/code.md" --json | jq '.manyCommas | length')"

echo ""
echo "PASS=$PASS FAIL=$FAIL"
[ "$FAIL" -eq 0 ]
