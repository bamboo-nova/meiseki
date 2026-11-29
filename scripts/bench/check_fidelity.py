#!/usr/bin/env python3
"""書き換えの検算(第 1 回の方式。ベンチの比較用): 原文から作った選択式の問題を、書き換えの前と後で解かせて答えを比べる。

採用したのは scripts/core/jev-meaning.js(観点別の質問)で、この方式は検出率が目安に届かなかった。
experiments/fidelity-benchmark/ の比較のためだけに残している。

人間は解かない。答えるのは Jev(TypeSafe の判定モデル)で、本文と問題しか見ないので、
書き換え前の記憶で中身を補うことがない。このスクリプトは Jev を呼ばない。
Jev への送信は scripts/core/jev-judge.js(スコープ rikai)が行い、ここは前後の変換だけを受け持つ。

使い方:
    # 1. 出題データ(quiz.json)と本文から、Jev に渡す要求を作る(前・後で 1 回ずつ)
    python3 check_fidelity.py request --quiz x.quiz.json --doc before.md > req.before.json
    python3 check_fidelity.py request --quiz x.quiz.json --doc after.md  > req.after.json
    # 2. jev-judge.js で解かせる(ユーザーの同意を得てから)
    node scripts/core/jev-judge.js --scope rikai --consented < req.before.json > res.before.json
    node scripts/core/jev-judge.js --scope rikai --consented < req.after.json  > res.after.json
    # 3. 答えを突き合わせて分類する
    python3 check_fidelity.py judge --quiz x.quiz.json --before res.before.json --after res.after.json [--json]

分類(before の答えを対照にする):
    保持   before も after も正解
    欠落   after で「本文からは判断できない」を選んだ
    歪み   after で別の選択肢を選んだ
    保留   after の答えの確率が閾値未満(欠落・歪みには数えない)
    問題不良 before で正解を選べなかった(不正解・判断できない・確率不足)。集計から外す

答えの採用: 最も確率の高い選択肢の確率が閾値(既定 0.8)以上のときだけ採用する。

標準ライブラリだけで動く(Python 3.8+)。
終了コード: 0=欠落・歪みなし / 1=欠落または歪みあり / 2=判定不能(入力の誤り・問題不良が半数超)
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), ".agents", "skills", "rikai", "scripts"))

import build_quiz  # noqa: E402

UNKNOWN_ID = "none"
UNKNOWN_TEXT = "本文からは判断できない"
THRESHOLD = 0.8
MAX_STATE_CHARS = 48000
INSTRUCTION_SUFFIX = (
    "\n本文に書かれていることだけに基づいて答える。"
    "本文から答えが決まらない場合は「" + UNKNOWN_TEXT + "」を選ぶ。"
)

KEPT, MISSING, DISTORTED, HELD, BAD = "保持", "欠落", "歪み", "保留", "問題不良"


class FidelityError(ValueError):
    """入力が形式に合わないときに送出する。"""


def question_key(q):
    return "q%d" % q["no"]


def build_request(quiz, text, max_chars=MAX_STATE_CHARS):
    """出題データと本文から、jev-judge.js に渡す {state, questions} を作る。"""
    build_quiz.validate_quiz(quiz)
    questions = {}
    for q in quiz["questions"]:
        criteria = {}
        for c in q["choices"]:
            if c["id"] == UNKNOWN_ID:
                raise FidelityError("選択肢の id に %r は使えません(問 %s)" % (UNKNOWN_ID, q["no"]))
            criteria[c["id"]] = c["text"]
        criteria[UNKNOWN_ID] = UNKNOWN_TEXT
        questions[question_key(q)] = {
            "type": "choice",
            "instructions": q["question"] + INSTRUCTION_SUFFIX,
            "criteria": criteria,
        }
    return {"state": text[:max_chars], "questions": questions}


def adopt(answer, threshold=THRESHOLD):
    """Jev の Choice の答えから、採用する選択肢の id を返す。確率が足りなければ None。"""
    if not isinstance(answer, dict):
        return None, None
    probs = answer.get("probabilities")
    if isinstance(probs, dict) and probs:
        best = max(probs, key=lambda k: probs[k])
        p = float(probs[best])
    else:
        best = answer.get("choice")
        p = answer.get("confidence")
        p = float(p) if isinstance(p, (int, float)) else None
    if best is None or p is None:
        return None, p
    return (best if p >= threshold else None), p


def classify(quiz, before, after, threshold=THRESHOLD):
    """before・after の Jev の結果を突き合わせ、問ごとの分類を返す。"""
    b_ans = (before or {}).get("answers")
    a_ans = (after or {}).get("answers")
    if not isinstance(b_ans, dict) or not isinstance(a_ans, dict):
        raise FidelityError("Jev の結果に answers がありません")
    rows = []
    for q in quiz["questions"]:
        key = question_key(q)
        b_choice, b_p = adopt(b_ans.get(key), threshold)
        a_choice, a_p = adopt(a_ans.get(key), threshold)
        if b_choice != q["correct"]:
            kind = BAD
        elif a_choice is None:
            kind = HELD
        elif a_choice == q["correct"]:
            kind = KEPT
        elif a_choice == UNKNOWN_ID:
            kind = MISSING
        else:
            kind = DISTORTED
        rows.append({
            "no": q["no"],
            "title": q["title"],
            "aspect": q["aspect"],
            "anchor": q["anchor"],
            "correct": q["correct"],
            "before": {"choice": b_choice, "p": b_p},
            "after": {"choice": a_choice, "p": a_p},
            "kind": kind,
        })
    return rows


def summarize(rows):
    counts = {k: 0 for k in (KEPT, MISSING, DISTORTED, HELD, BAD)}
    for r in rows:
        counts[r["kind"]] += 1
    total = len(rows)
    if total == 0 or counts[BAD] * 2 > total:
        status = "undecidable"
    elif counts[MISSING] or counts[DISTORTED]:
        status = "changed"
    else:
        status = "ok"
    return {"total": total, "counts": counts, "status": status}


def _fmt_p(p):
    return "-" if p is None else "%.2f" % p


def render_text(rows, summary):
    c = summary["counts"]
    lines = [
        "書き換えの検算: 保持 %d / 欠落 %d / 歪み %d / 保留 %d / 問題不良 %d(全 %d 問)"
        % (c[KEPT], c[MISSING], c[DISTORTED], c[HELD], c[BAD], summary["total"])
    ]
    if summary["status"] == "undecidable":
        lines.append("問題不良が半数を超えたため、判定しません。問題の作り方を見直してください。")
        return "\n".join(lines)
    for r in rows:
        if r["kind"] in (KEPT,):
            continue
        a = r["anchor"]
        where = " > ".join(a["heading_path"])
        if a.get("line"):
            where += " (L%d)" % a["line"]
        lines.append(
            "[問%d] %s %s: %s(前 %s p=%s / 後 %s p=%s)"
            % (r["no"], r["kind"], r["aspect"], r["title"],
               r["before"]["choice"] or "-", _fmt_p(r["before"]["p"]),
               r["after"]["choice"] or "-", _fmt_p(r["after"]["p"]))
        )
        lines.append("      原文: %s「%s」" % (where, a["quote"]))
    lines.append("判定していないもの: 問題にしなかった論点の変化(何も出ないことは、すべての意味が保たれたことを意味しない)")
    return "\n".join(lines)


def _load_json(path, what):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError) as e:
        raise FidelityError("%s を読めません: %s (%s)" % (what, path, e))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd")
    r = sub.add_parser("request", help="Jev に渡す要求を作る")
    r.add_argument("--quiz", required=True)
    r.add_argument("--doc", required=True)
    r.add_argument("--max-chars", type=int, default=MAX_STATE_CHARS)
    j = sub.add_parser("judge", help="前後の答えを突き合わせる")
    j.add_argument("--quiz", required=True)
    j.add_argument("--before", required=True)
    j.add_argument("--after", required=True)
    j.add_argument("--threshold", type=float, default=THRESHOLD)
    j.add_argument("--json", action="store_true")
    args = ap.parse_args(argv)
    if not args.cmd:
        ap.print_help(sys.stderr)
        return 2
    try:
        quiz = _load_json(args.quiz, "出題データ")
        build_quiz.validate_quiz(quiz)
        if args.cmd == "request":
            try:
                with open(args.doc, encoding="utf-8") as f:
                    text = f.read()
            except OSError as e:
                raise FidelityError("本文を読めません: %s (%s)" % (args.doc, e))
            json.dump(build_request(quiz, text, args.max_chars), sys.stdout, ensure_ascii=False)
            sys.stdout.write("\n")
            return 0
        rows = classify(quiz, _load_json(args.before, "before の結果"),
                        _load_json(args.after, "after の結果"), args.threshold)
    except (FidelityError, build_quiz.QuizError) as e:
        print("判定不能: %s" % e, file=sys.stderr)
        return 2
    summary = summarize(rows)
    if args.json:
        json.dump({"summary": summary, "questions": rows}, sys.stdout, ensure_ascii=False, indent=1)
        sys.stdout.write("\n")
    else:
        print(render_text(rows, summary))
    return {"ok": 0, "changed": 1, "undecidable": 2}[summary["status"]]


if __name__ == "__main__":
    sys.exit(main())
