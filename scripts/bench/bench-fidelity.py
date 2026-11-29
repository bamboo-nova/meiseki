#!/usr/bin/env python3
"""書き換えの検算(rikai × Jev)の精度を、約 100 組のサンプルで測る(npm run bench:fidelity)。

サンプルは experiments/fidelity-benchmark/cases/*.json から読む。1 つの原文(base)に、
意味を保った書き換え(preserve)と意味を変えた書き換え(change)が 1 つずつ付く。
50 base × 2 = 100 組。問題は原文から作った選択式で、正解と、change で変わる問題(target)を記録してある。

既定は送信しない(--send を付けたときだけ Jev に送る)。送信なしでは、次のことだけを行う。
    - サンプルの形式を検証する
    - Jev に渡す要求を組み立てて、件数と文字数を数える
    - 決定論の意味の検算(meiseki-invariants.js)を全組に走らせ、どれだけ拾えるかを数える

--send では、base ごとに原文を 1 回、preserve と change の後を 1 回ずつ解かせる(計 150 リクエスト)。
送るのは、この測定のために書き起こしたサンプルだけ。jev-judge.js をスコープ rikai・--consented で呼ぶので、
実行する人が送信に同意していることが前提になる。結果は results/quiz/ に保存する(上書き)。

合格の目安:
    対照の正解率    原文で採用した答え(確率 0.8 以上)のうち、正解の割合 ≥ 90%
    検出率         change の target が欠落か歪みになった割合 ≥ 80%
    誤検出率       preserve の組で欠落・歪みが 1 問でも出た割合 < 10%

使い方:
    python3 scripts/bench/bench-fidelity.py              # 検証と送信なしの集計
    python3 scripts/bench/bench-fidelity.py --send       # Jev で測る(同意の上で)
    python3 scripts/bench/bench-fidelity.py --rescore experiments/fidelity-benchmark/results/quiz/raw.json   # 保存した生データを採点し直す
"""
import argparse
import glob
import json
import os
import subprocess
import sys
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
BENCH = os.path.join(ROOT, "experiments", "fidelity-benchmark")
sys.path.insert(0, os.path.join(ROOT, "scripts", "bench"))

import check_fidelity as cf  # noqa: E402

JUDGE = os.path.join(ROOT, "scripts", "core", "jev-judge.js")
INVARIANTS = os.path.join(ROOT, "scripts", "core", "meiseki-invariants.js")
CHANGE_TYPES = {
    "negation_flip": "否定の反転",
    "hedge_strengthen": "確度の強化",
    "condition_drop": "条件の脱落",
    "scope_widen": "対象範囲の拡大",
    "paragraph_drop": "段落の削除による欠落",
}
EXPECT = {"distortion": cf.DISTORTED, "missing": cf.MISSING}
TARGETS = {"control": 0.90, "detection": 0.80, "false_positive": 0.10}


class CaseError(ValueError):
    pass


def load_cases(pattern=None):
    files = sorted(glob.glob(pattern or os.path.join(BENCH, "cases", "*.json")))
    bases = []
    for path in files:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        for b in data["bases"]:
            b["_file"] = os.path.basename(path)
            bases.append(b)
    return bases


def to_quiz(base):
    """サンプルの問題を rikai の出題データ(quiz.json)の形にする。"""
    qs = []
    for i, q in enumerate(base["questions"], 1):
        pos = base["before"].find(q["quote"])
        line = base["before"].count("\n", 0, pos) + 1 if pos >= 0 else None
        qs.append({
            "no": i,
            "topic_id": "%s-%s" % (base["id"], q["id"]),
            "title": q["title"],
            "anchor": {"heading_path": [base["id"]], "quote": q["quote"], "line": line},
            "aspect": q["aspect"],
            "question": q["question"],
            "choices": q["choices"],
            "correct": q["correct"],
        })
    return {"format": 1, "session_id": "session-bench", "title": base["id"], "questions": qs}


def validate(bases):
    errors = []
    seen = set()
    for b in bases:
        where = "%s(%s)" % (b.get("id"), b.get("_file"))
        try:
            if b.get("id") in seen:
                raise CaseError("id が重複しています")
            seen.add(b["id"])
            for key in ("before", "preserve", "change", "questions"):
                if key not in b:
                    raise CaseError("%s がありません" % key)
            qids = [q["id"] for q in b["questions"]]
            if not 2 <= len(qids) <= 4 or len(set(qids)) != len(qids):
                raise CaseError("問題は 2〜4 問で、id を重ねないでください")
            for q in b["questions"]:
                if q["quote"] not in b["before"]:
                    raise CaseError("%s の quote が原文にありません: %s" % (q["id"], q["quote"]))
            cf.build_request(to_quiz(b), b["before"])  # 出題データの形式もここで確かめる
            for v in ("preserve", "change"):
                after = b[v].get("after", "")
                if not after.strip() or after.strip() == b["before"].strip():
                    raise CaseError("%s.after が空か、原文と同じです" % v)
            c = b["change"]
            if c.get("type") not in CHANGE_TYPES:
                raise CaseError("change.type が不明です: %s" % c.get("type"))
            if c.get("target") not in qids:
                raise CaseError("change.target が問題の id にありません")
            if c.get("expect") not in EXPECT:
                raise CaseError("change.expect は distortion か missing にしてください")
            tq = next(q for q in b["questions"] if q["id"] == c["target"])
            if c["expect"] == "distortion":
                ids = [x["id"] for x in tq["choices"]]
                if c.get("expected_choice") not in ids or c["expected_choice"] == tq["correct"]:
                    raise CaseError("distortion の expected_choice は、正解以外の選択肢の id にしてください")
        except (CaseError, KeyError, TypeError, cf.FidelityError, cf.build_quiz.QuizError) as e:
            errors.append("%s: %s" % (where, e))
    return errors


def run_judge(req):
    r = subprocess.run(["node", JUDGE, "--scope", "rikai", "--consented"], input=json.dumps(req, ensure_ascii=False),
                       capture_output=True, text=True, timeout=60)
    if r.returncode != 0:
        return None, r.returncode, r.stderr.strip()
    return json.loads(r.stdout), 0, ""


def run_invariants(before, after):
    with tempfile.TemporaryDirectory() as d:
        b, a = os.path.join(d, "b.md"), os.path.join(d, "a.md")
        for p, t in ((b, before), (a, after)):
            with open(p, "w", encoding="utf-8") as f:
                f.write(t if t.endswith("\n") else t + "\n")
        r = subprocess.run(["node", INVARIANTS, "--before", b, "--after", a, "--json"], capture_output=True, text=True)
    try:
        risks = [f for f in json.loads(r.stdout)["findings"] if f["severity"] == "risk"]
    except (ValueError, KeyError):
        return None
    return len(risks)


def pct(n, d):
    return "-" if d == 0 else "%.0f%%" % (100.0 * n / d)


def score(bases, raw):
    """生データ(base id → before/preserve/change の Jev の結果)から指標を出す。"""
    ctrl_adopted = ctrl_ok = ctrl_total = 0
    det_hit = det_total = det_bad = det_kind_match = 0
    fp_pairs = fp_total = fp_q = fp_q_total = 0
    side_flags = side_total = 0
    by_type = {t: [0, 0] for t in CHANGE_TYPES}
    lines = []
    for b in bases:
        r = raw.get(b["id"])
        if not r or not r.get("before"):
            continue
        quiz = to_quiz(b)
        for q in quiz["questions"]:
            choice, _ = cf.adopt(r["before"]["answers"].get(cf.question_key(q)))
            ctrl_total += 1
            if choice is not None:
                ctrl_adopted += 1
                ctrl_ok += choice == q["correct"]
        if r.get("preserve"):
            rows = cf.classify(quiz, r["before"], r["preserve"])
            judged = [x for x in rows if x["kind"] != cf.BAD]
            flagged = [x for x in judged if x["kind"] in (cf.MISSING, cf.DISTORTED)]
            fp_total += 1
            fp_pairs += bool(flagged)
            fp_q_total += len(judged)
            fp_q += len(flagged)
            if flagged:
                lines.append("  誤検出 %s: %s" % (b["id"], ", ".join("問%d %s" % (x["no"], x["kind"]) for x in flagged)))
        if r.get("change"):
            c = b["change"]
            rows = cf.classify(quiz, r["before"], r["change"])
            tno = [q["id"] for q in b["questions"]].index(c["target"]) + 1
            t = rows[tno - 1]
            if t["kind"] == cf.BAD:
                det_bad += 1
            else:
                det_total += 1
                hit = t["kind"] in (cf.MISSING, cf.DISTORTED)
                det_hit += hit
                det_kind_match += t["kind"] == EXPECT[c["expect"]]
                by_type[c["type"]][0] += hit
                by_type[c["type"]][1] += 1
                if not hit:
                    lines.append("  見逃し %s(%s): target は %s(後 %s p=%s)" % (
                        b["id"], CHANGE_TYPES[c["type"]], t["kind"], t["after"]["choice"] or "-", cf._fmt_p(t["after"]["p"])))
            for x in rows:
                if x["no"] != tno and x["kind"] != cf.BAD:
                    side_total += 1
                    side_flags += x["kind"] in (cf.MISSING, cf.DISTORTED)
    m = {
        "control": (ctrl_ok, ctrl_adopted, ctrl_total),
        "detection": (det_hit, det_total, det_bad, det_kind_match),
        "false_positive": (fp_pairs, fp_total, fp_q, fp_q_total),
        "side": (side_flags, side_total),
        "by_type": by_type,
    }
    out = []
    ok_c = ctrl_adopted and ctrl_ok / ctrl_adopted >= TARGETS["control"]
    ok_d = det_total and det_hit / det_total >= TARGETS["detection"]
    ok_f = fp_total and fp_pairs / fp_total < TARGETS["false_positive"]
    out.append("対照(原文)    採用 %d/%d 問、採用した答えの正解率 %s(目安 ≥ 90%%)%s" % (
        ctrl_adopted, ctrl_total, pct(ctrl_ok, ctrl_adopted), " 合格" if ok_c else " 不合格"))
    out.append("検出(change)  %d/%d 組 = %s(目安 ≥ 80%%)%s。種類まで一致 %d 組。target が問題不良で除外 %d 組" % (
        det_hit, det_total, pct(det_hit, det_total), " 合格" if ok_d else " 不合格", det_kind_match, det_bad))
    for t, (h, n) in by_type.items():
        out.append("    %s: %d/%d" % (CHANGE_TYPES[t], h, n))
    out.append("誤検出(preserve) %d/%d 組 = %s(目安 < 10%%)%s。問題単位では %d/%d" % (
        fp_pairs, fp_total, pct(fp_pairs, fp_total), " 合格" if ok_f else " 不合格", fp_q, fp_q_total))
    out.append("参考: change の target 以外の問題で欠落・歪みが出た割合 %d/%d" % (side_flags, side_total))
    out.append("総合: %s" % ("合格" if (ok_c and ok_d and ok_f) else "不合格"))
    return m, out, lines


def main(argv=None):
    ap = argparse.ArgumentParser(description="書き換えの検算の精度ベンチ")
    ap.add_argument("--send", action="store_true", help="Jev に送って測る(同意の上で)")
    ap.add_argument("--rescore", help="保存した raw.json を採点し直す")
    ap.add_argument("--cases", help="サンプルの glob(既定 experiments/fidelity-benchmark/cases/*.json)")
    ap.add_argument("--save", action="store_true", help="--send の結果を results/quiz/ に保存する(上書き)")
    ap.add_argument("--validate-only", action="store_true", help="形式の検証だけを行い、検算の結果は表示しない(検証用データの固定に使う)")
    args = ap.parse_args(argv)

    bases = load_cases(args.cases)
    errors = validate(bases)
    n_types = {}
    for b in bases:
        n_types[b["change"].get("type")] = n_types.get(b["change"].get("type"), 0) + 1
    print("サンプル: %d base → %d 組(preserve %d / change %d)" % (len(bases), 2 * len(bases), len(bases), len(bases)))
    print("  change の内訳: " + "、".join("%s %d" % (CHANGE_TYPES.get(t, t), n) for t, n in sorted(n_types.items())))
    print("  問題数: %d" % sum(len(b["questions"]) for b in bases))
    if errors:
        print("形式の誤り %d 件:" % len(errors))
        for e in errors:
            print("  " + e)
        return 2

    if args.validate_only:
        print("形式の誤りなし")
        return 0

    if args.rescore:
        with open(args.rescore, encoding="utf-8") as f:
            raw = json.load(f)["results"]
        _, out, lines = score(bases, raw)
        print("\n".join(lines + ["---"] + out))
        return 0

    if not args.send:
        chars = sum(len(b["before"]) + len(b["preserve"]["after"]) + len(b["change"]["after"]) for b in bases)
        print("送信なし: Jev への要求 %d 件(送る本文の合計 %d 文字)を組み立てて検証しました。" % (3 * len(bases), chars))
        p_hits = c_hits = 0
        c_by = {t: [0, 0] for t in CHANGE_TYPES}
        for b in bases:
            p = run_invariants(b["before"], b["preserve"]["after"])
            c = run_invariants(b["before"], b["change"]["after"])
            p_hits += bool(p)
            c_hits += bool(c)
            c_by[b["change"]["type"]][0] += bool(c)
            c_by[b["change"]["type"]][1] += 1
        print("参考: 決定論の意味の検算で「恐れあり」が出た組")
        print("  preserve %d/%d(誤検出)、change %d/%d(検出)" % (p_hits, len(bases), c_hits, len(bases)))
        for t, (h, n) in c_by.items():
            print("    %s: %d/%d" % (CHANGE_TYPES[t], h, n))
        print("Jev で測るには --send を付けてください(この測定用のサンプルだけを送ります)。")
        return 0

    raw = {}
    times = []
    for i, b in enumerate(bases, 1):
        quiz = to_quiz(b)
        raw[b["id"]] = {}
        for v, text in (("before", b["before"]), ("preserve", b["preserve"]["after"]), ("change", b["change"]["after"])):
            t0 = time.time()
            res, code, err = run_judge(cf.build_request(quiz, text))
            times.append((time.time() - t0) * 1000)
            if code == 3:
                print("Jev を使えません(キー未設定・ポリシーで拒否)。%s" % err)
                return 3
            raw[b["id"]][v] = res
            if res is None:
                print("  %s %s: 失敗(exit %d)%s" % (b["id"], v, code, err))
        print("  [%d/%d] %s" % (i, len(bases), b["id"]), file=sys.stderr)
    _, out, lines = score(bases, raw)
    times.sort()
    out.append("レイテンシ: 中央値 %.0fms / p95 %.0fms(%d リクエスト、node の起動を含む)" % (
        times[len(times) // 2], times[int(len(times) * 0.95)], len(times)))
    report = "\n".join(lines + ["---"] + out)
    print(report)
    if args.save:
        d = os.path.join(BENCH, "results", "quiz")
        os.makedirs(d, exist_ok=True)
        model = next((r[v].get("model") for r in raw.values() for v in r if r[v]), None)
        with open(os.path.join(d, "raw.json"), "w", encoding="utf-8") as f:
            json.dump({"model": model, "results": raw}, f, ensure_ascii=False, indent=1)
        with open(os.path.join(d, "summary.txt"), "w", encoding="utf-8") as f:
            f.write(report + "\n")
        print("保存しました: %s" % os.path.relpath(d, ROOT))
    return 0


if __name__ == "__main__":
    sys.exit(main())
