#!/usr/bin/env python3
"""meiseki の各工程の所要時間を、文書の長さごとに測る(npm run bench:pipeline)。

工程を 2 つに分けて測る。
    文書の整形      textlint(書き換え前・後の 2 回)、markdownlint
    意味の判定      決定論の検算(meiseki-invariants.js)、Jev による判定(jev-meaning.js)
LLM による書き換えそのものの時間は、ホストとモデルで大きく変わるので含めない。

文書は、調整用サンプル(experiments/fidelity-benchmark/cases/)を 1・5・20・50・150・300 個つなげて作る。
50 個を超える分は同じサンプルを繰り返す(節の見出しは重ならないように番号を付ける)。300 個で約 9.5 万字。
書き換え後は、各サンプルの意味を保った書き換え(preserve)をつなげたもの。

Jev のキーは、測定の前に 1 回だけ取得して環境変数で各プロセスに渡す。1Password などの
シークレットマネージャからの取得時間を、測定値に含めないためである(取得時間は別に表示する)。
検証用(holdout)は使わない(1 回だけ測ると決めているため)。

Jev は、この測定のために書き起こした架空のサンプルだけを送る(スコープ rikai・--consented)。
--no-jev で Jev を使わずに測る。

    python3 scripts/bench/bench-pipeline.py [--runs 3] [--sizes 1,5,20,50] [--no-jev] [--save]
"""
import argparse
import importlib.util
import json
import os
import statistics
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
BENCH = os.path.join(ROOT, "experiments", "pipeline-benchmark")
_spec = importlib.util.spec_from_file_location("bench_fidelity", os.path.join(ROOT, "scripts", "bench", "bench-fidelity.py"))
bf = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(bf)


def timed(cmd, env=None):
    t = time.time()
    r = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, env={**os.environ, **(env or {})})
    return (time.time() - t) * 1000, r


def textlint(path):
    return timed(["npm", "run", "-s", "lint", "--", path])


def mdlint(path):
    return timed(["npm", "run", "-s", "lint:md", "--", path])


def invariants(b, a):
    return timed(["node", "scripts/core/meiseki-invariants.js", "--before", b, "--after", a, "--json"])


def jev(b, a, parallel):
    return timed(["node", "scripts/core/jev-meaning.js", "--before", b, "--after", a, "--scope", "rikai", "--consented", "--json"],
                 env={"MEISEKI_JEV_PARALLEL": str(parallel)})


def step6(b, a, with_jev):
    """Step 6 と同じく、textlint・markdownlint(・Jev)を同時に走らせたときの待ち時間。"""
    t = time.time()
    with ThreadPoolExecutor(max_workers=3) as ex:
        fs_ = [ex.submit(textlint, a), ex.submit(mdlint, a)]
        if with_jev:
            fs_.append(ex.submit(jev, b, a, 8))
        for f in fs_:
            f.result()
    return (time.time() - t) * 1000


def build(bases, n):
    picked = [(i, bases[i % len(bases)]) for i in range(n)]
    before = "\n\n".join("## %d %s\n\n%s" % (i + 1, b["id"], b["before"].strip()) for i, b in picked) + "\n"
    after = "\n\n".join("## %d %s\n\n%s" % (i + 1, b["id"], b["preserve"]["after"].strip()) for i, b in picked) + "\n"
    return before, after


def resolve_key_once():
    """キーを 1 回だけ取得する。取得にかかった時間も返す(測定値には含めない)。"""
    t = time.time()
    r = subprocess.run(["node", "-e", "const k=require('./scripts/core/jev-judge.js').resolveKey(); if(!k) process.exit(3); process.stdout.write(k)"],
                       cwd=ROOT, capture_output=True, text=True)
    return (r.stdout if r.returncode == 0 else None), (time.time() - t) * 1000


def med(xs):
    return statistics.median(xs) if xs else None


def main(argv=None):
    ap = argparse.ArgumentParser(description="meiseki の工程別の所要時間")
    ap.add_argument("--runs", type=int, default=3)
    ap.add_argument("--sizes", default="1,5,20,50,150,300")
    ap.add_argument("--no-jev", action="store_true")
    ap.add_argument("--save", action="store_true")
    args = ap.parse_args(argv)
    bases = bf.load_cases()
    rows = []
    if not args.no_jev:
        key, key_ms = resolve_key_once()
        if not key:
            print("Jev のキーを取得できません。--no-jev で測るか、キーを設定してください。")
            return 3
        os.environ["TYPESAFE_API_KEY"] = key  # 子プロセスはこのキーを使い、シークレットマネージャを呼ばない
        print("キーの取得: %.0f ms(1 回だけ。以下の測定値には含めない)" % key_ms, file=sys.stderr)
    for n in [int(x) for x in args.sizes.split(",")]:
        before, after = build(bases, n)
        rec = {"bases": n, "chars": len(before), "textlint": [], "mdlint": [], "invariants": [],
               "jev_seq": [], "jev_par": [], "requests": None, "overlap": [], "step6_lint": [], "step6_all": []}
        with tempfile.TemporaryDirectory() as d:
            b, a = os.path.join(d, "before.md"), os.path.join(d, "after.md")
            open(b, "w", encoding="utf-8").write(before)
            open(a, "w", encoding="utf-8").write(after)
            for run in range(args.runs):
                rec["textlint"].append(textlint(a)[0])
                rec["mdlint"].append(mdlint(a)[0])
                rec["invariants"].append(invariants(b, a)[0])
                rec["step6_lint"].append(step6(b, a, False))
                if args.no_jev:
                    continue
                ms, r = jev(b, a, 1)
                rec["jev_seq"].append(ms)
                ms, r = jev(b, a, 8)
                rec["jev_par"].append(ms)
                rec["step6_all"].append(step6(b, a, True))
                try:
                    rec["requests"] = json.loads(r.stdout).get("requests_sent")
                except ValueError:
                    pass
                # スキルと同じく、textlint の再実行と Jev を同時に走らせたときの待ち時間
                t = time.time()
                with ThreadPoolExecutor(max_workers=2) as ex:
                    f1 = ex.submit(textlint, a)
                    f2 = ex.submit(jev, b, a, 8)
                    f1.result(), f2.result()
                rec["overlap"].append((time.time() - t) * 1000)
                print("  %d base, run %d" % (n, run + 1), file=sys.stderr)
        rows.append(rec)

    lines = ["工程別の所要時間(ミリ秒、%d 回の中央値。node・npx の起動を含む)" % args.runs, "",
             "### 文書の整形", "",
             "| 文書 | 文字数 | textlint 1 回 | markdownlint 1 回 | 整形の検査の合計(textlint 2 回 + markdownlint 2 回) |",
             "|---|---:|---:|---:|---:|"]
    for r in rows:
        tl, md = med(r["textlint"]), med(r["mdlint"])
        lines.append("| %d base | %d | %.0f | %.0f | %.0f |" % (r["bases"], r["chars"], tl, md, 2 * tl + 2 * md))
    lines += ["", "### 意味の判定", "",
              "| 文書 | 文字数 | 決定論の検算 | Jev | リクエスト数 | textlint と Jev を同時に実行 | Jev で増える待ち時間 |",
              "|---|---:|---:|---:|---:|---:|---:|"]
    for r in rows:
        tl = med(r["textlint"])
        if args.no_jev:
            lines.append("| %d base | %d | %.0f | - | - | - | - |" % (r["bases"], r["chars"], med(r["invariants"])))
            continue
        ov = med(r["overlap"])
        lines.append("| %d base | %d | %.0f | %.0f | %s | %.0f | %.0f |" % (
            r["bases"], r["chars"], med(r["invariants"]), med(r["jev_seq"]), r["requests"], ov, ov - tl))
    lines += ["", "### Step 6 を同時に実行したときの待ち時間", "",
              "| 文書 | 文字数 | 順に実行(textlint + markdownlint) | 同時に実行(textlint ∥ markdownlint) | Jev(逐次) | Jev(8 並列) | 同時に実行(textlint ∥ markdownlint ∥ Jev) | Jev で増える待ち時間 |",
              "|---|---:|---:|---:|---:|---:|---:|---:|"]
    for r in rows:
        seq = med(r["textlint"]) + med(r["mdlint"])
        s6 = med(r["step6_lint"])
        if args.no_jev:
            lines.append("| %d base | %d | %.0f | %.0f | - | - | - | - |" % (r["bases"], r["chars"], seq, s6))
        else:
            s6a = med(r["step6_all"])
            lines.append("| %d base | %d | %.0f | %.0f | %.0f | %.0f | %.0f | %.0f |" % (
                r["bases"], r["chars"], seq, s6, med(r["jev_seq"]), med(r["jev_par"]), s6a, s6a - s6))
    report = "\n".join(lines)
    print(report)
    if args.save:
        d = os.path.join(BENCH, "results")  # results/pipeline.json・pipeline.md に上書きで保存する
        os.makedirs(d, exist_ok=True)
        json.dump(rows, open(os.path.join(d, "pipeline.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
        open(os.path.join(d, "pipeline.md"), "w", encoding="utf-8").write(report + "\n")
        print("保存しました: %s" % os.path.relpath(d, ROOT))
    return 0


if __name__ == "__main__":
    sys.exit(main())
