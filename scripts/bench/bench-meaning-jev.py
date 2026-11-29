#!/usr/bin/env python3
"""Jev による意味の判定(scripts/core/jev-meaning.js)の精度と速度を測る(npm run bench:meaning-jev)。

方式:
    B  Jev だけ。書き換えで変わった段落をすべて Jev に送り、観点別の質問で判定する(--mode all)
    C  決定論 + Jev。決定論の検算で恐れありなら指摘、要確認・段落の削除があれば Jev で判定(--mode candidates)

データ:
    dev      experiments/fidelity-benchmark/cases/    閾値を決めるのに使う
    holdout  experiments/fidelity-benchmark/holdout/  決めた閾値の合否を確かめる。1 回だけ測る

手順は experiments/fidelity-benchmark/README.md の「第 2 回の測定計画」に固定してある。
    python3 scripts/bench/bench-meaning-jev.py --set dev --send --save          # 調整用で測り、閾値の候補を比べる
    python3 scripts/bench/bench-meaning-jev.py --set dev --rescore experiments/fidelity-benchmark/results/dev/raw.json   # 保存した生データで比べ直す
    python3 scripts/bench/bench-meaning-jev.py --set holdout --send --save --config-b '<json>' --config-c '<json>'
送るのは、この測定のために書き起こした架空のサンプルだけ(スコープ rikai・--consented)。
"""
import argparse
import importlib.util
import itertools
import json
import os
import statistics
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
BENCH = os.path.join(ROOT, "experiments", "fidelity-benchmark")
SETS = {"dev": os.path.join(BENCH, "cases", "*.json"), "holdout": os.path.join(BENCH, "holdout", "*.json")}
JEV_MEANING = os.path.join(ROOT, "scripts", "core", "jev-meaning.js")
INVARIANTS = os.path.join(ROOT, "scripts", "core", "meiseki-invariants.js")

_spec = importlib.util.spec_from_file_location("bench_fidelity", os.path.join(ROOT, "scripts", "bench", "bench-fidelity.py"))
bf = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(bf)

# 計画で固定した候補(これ以外は試さない)
GRID = {"choice": [0.5, 0.6, 0.7, 0.8], "noul": [0.5, 0.7, 0.9], "score": [1.5, 2.0, 2.5, None]}
CHOICE_ASPECTS = ("certainty", "scope", "condition", "negation")


def decide(sig, cfg):
    """scripts/core/jev-meaning.js の decide() と同じ規則。どれか 1 つでも閾値を超えたら変わった。"""
    reasons = []
    for name in CHOICE_ASPECTS:
        if sig.get(name) and cfg["choice"] is not None and sig[name]["change"] >= cfg["choice"]:
            reasons.append(name)
    if sig.get("missing") and cfg["noul"] is not None and sig["missing"]["p"] >= cfg["noul"]:
        reasons.append("missing")
    if sig.get("overall") and cfg["score"] is not None and sig["overall"]["score"] >= cfg["score"]:
        reasons.append("overall")
    return reasons


def write_pair(d, before, after):
    b, a = os.path.join(d, "b.md"), os.path.join(d, "a.md")
    for p, t in ((b, before), (a, after)):
        with open(p, "w", encoding="utf-8") as f:
            f.write(t if t.endswith("\n") else t + "\n")
    return b, a


def run_meaning(b, a, mode, retries=2):
    """失敗(exit 2。流量制限やタイムアウト)は、間を空けて 2 回まで送り直す。"""
    for attempt in range(retries + 1):
        r = subprocess.run(["node", JEV_MEANING, "--before", b, "--after", a, "--mode", mode, "--scope", "rikai", "--consented", "--json"],
                           capture_output=True, text=True, timeout=180)
        if r.returncode in (0, 1):
            return json.loads(r.stdout), r.returncode
        if r.returncode == 3 or attempt == retries:
            return None, r.returncode
        time.sleep(2 * (attempt + 1))


def run_det(b, a):
    r = subprocess.run(["node", INVARIANTS, "--before", b, "--after", a, "--json"], capture_output=True, text=True)
    sev = {f["severity"] for f in json.loads(r.stdout)["findings"]}
    return "risk" if "risk" in sev else ("check" if "check" in sev else "none")


def one(base, v, methods):
    with tempfile.TemporaryDirectory() as d:
        b, a = write_pair(d, base["before"], base[v]["after"])
        det = run_det(b, a)
        B, code_b = run_meaning(b, a, "all") if "B" in methods else (None, None)
        if code_b == 3:
            raise SystemExit("Jev を使えません(キー未設定・ポリシーで拒否)。")
        C, code_c = (None, None)
        if "C" in methods and det != "risk":
            # 要確認がなくても段落の削除があれば候補になるので、candidates で確かめる
            C, code_c = run_meaning(b, a, "candidates")
    return base["id"], v, {"det": det, "B": B, "B_code": code_b, "C": C, "C_code": code_c}


def collect(bases, jobs=1, methods=("B", "C")):
    """jobs 件ずつ同時に送る。結果は送った順と無関係に、base と書き換えの組で集める。"""
    raw = {b["id"]: {} for b in bases}
    tasks = [(b, v) for b in bases for v in ("preserve", "change")]
    started = time.time()
    with ThreadPoolExecutor(max_workers=jobs) as ex:
        for n, (bid, v, rec) in enumerate(ex.map(lambda t: one(t[0], t[1], methods), tasks), 1):
            raw[bid][v] = rec
            if n % 10 == 0:
                print("  [%d/%d]" % (n, len(tasks)), file=sys.stderr)
    raw["_wall_s"] = round(time.time() - started, 1)
    return raw


def flagged_b(rec, cfg):
    if not rec["B"]:
        return None
    return any(decide(u["signals"], cfg) for u in rec["B"]["units"])


def flagged_c(rec, cfg):
    if rec["det"] == "risk":
        return True
    if not rec["C"]:
        return False if rec["C_code"] in (0, None) else None
    return any(decide(u["signals"], cfg) for u in rec["C"]["units"])


def evaluate(bases, raw, method, cfg):
    f = flagged_b if method == "B" else flagged_c
    det = fp = nd = nf = err = 0
    by = {t: [0, 0] for t in bf.CHANGE_TYPES}
    miss, fps = [], []
    for base in bases:
        r = raw.get(base["id"])
        if not r:
            continue
        x = f(r["change"], cfg)
        if x is None:
            err += 1
        else:
            nd += 1
            det += x
            by[base["change"]["type"]][0] += x
            by[base["change"]["type"]][1] += 1
            if not x:
                miss.append(base["id"])
        y = f(r["preserve"], cfg)
        if y is None:
            err += 1
        else:
            nf += 1
            fp += y
            if y:
                fps.append(base["id"])
    return {"det": det, "nd": nd, "fp": fp, "nf": nf, "err": err, "by": by, "miss": miss, "fps": fps}


def configs():
    for c, n, s in itertools.product(GRID["choice"], GRID["noul"], GRID["score"]):
        yield {"choice": c, "noul": n, "score": s}


def choose(bases, raw, method):
    """計画の規則: 誤検出率 10% 未満のうち検出率が最大。同率なら誤検出率が低いもの。"""
    best = None
    rows = []
    for cfg in configs():
        e = evaluate(bases, raw, method, cfg)
        rows.append((cfg, e))
        if e["nf"] and e["fp"] / e["nf"] >= 0.10:
            continue
        key = (e["det"] / max(e["nd"], 1), -e["fp"] / max(e["nf"], 1))
        if best is None or key > best[0]:
            best = (key, cfg, e)
    return best, rows


def latency(raw):
    ms = [r[v][k]["elapsed_ms"] for key, r in raw.items() if not key.startswith("_") for v in r for k in ("B", "C") if r[v].get(k) and r[v][k].get("elapsed_ms")]
    ms.sort()
    if not ms:
        return "-"
    return "中央値 %.0fms / p95 %.0fms(%d リクエスト、Jev の応答時間)" % (statistics.median(ms), ms[int(len(ms) * 0.95)], len(ms))


def fmt(e):
    return "検出 %d/%d = %.0f%%、誤検出 %d/%d = %.0f%%%s" % (
        e["det"], e["nd"], 100.0 * e["det"] / max(e["nd"], 1), e["fp"], e["nf"], 100.0 * e["fp"] / max(e["nf"], 1),
        "、判定不能 %d" % e["err"] if e["err"] else "")


def report_dev(bases, raw):
    out = []
    for method in ("B", "C"):
        best, rows = choose(bases, raw, method)
        out.append("方式 %s" % method)
        if best is None:
            out.append("  誤検出率 10% 未満の設定なし")
            continue
        _, cfg, e = best
        out.append("  選んだ設定: %s" % json.dumps(cfg))
        out.append("  " + fmt(e))
        out.append("  種類別: " + "、".join("%s %d/%d" % (bf.CHANGE_TYPES[t], h, n) for t, (h, n) in e["by"].items()))
        out.append("  見逃し: %s" % (", ".join(e["miss"]) or "なし"))
        out.append("  誤検出: %s" % (", ".join(e["fps"]) or "なし"))
    out.append("レイテンシ: " + latency(raw))
    if "_wall_s" in raw:
        out.append("全体の所要時間: %.1f 秒" % raw["_wall_s"])
    return "\n".join(out)


def report_holdout(bases, raw, cfg_b, cfg_c):
    out = []
    verdict = {}
    for method, cfg in (("B", cfg_b), ("C", cfg_c)):
        e = evaluate(bases, raw, method, cfg)
        ok = e["nd"] and e["det"] / e["nd"] >= 0.80 and e["nf"] and e["fp"] / e["nf"] < 0.10
        verdict[method] = bool(ok)
        out.append("方式 %s(設定 %s): %s → %s" % (method, json.dumps(cfg), fmt(e), "合格" if ok else "不合格"))
        out.append("  種類別: " + "、".join("%s %d/%d" % (bf.CHANGE_TYPES[t], h, n) for t, (h, n) in e["by"].items()))
        out.append("  見逃し: %s / 誤検出: %s" % (", ".join(e["miss"]) or "なし", ", ".join(e["fps"]) or "なし"))
    out.append("レイテンシ: " + latency(raw))
    adopt = "B(Jev だけ)" if verdict["B"] else ("C(決定論 + Jev)" if verdict["C"] else "採用しない")
    out.append("採用: " + adopt)
    return "\n".join(out)


def main(argv=None):
    ap = argparse.ArgumentParser(description="Jev による意味の判定のベンチ")
    ap.add_argument("--set", choices=["dev", "holdout"], required=True)
    ap.add_argument("--send", action="store_true")
    ap.add_argument("--save", action="store_true")
    ap.add_argument("--rescore")
    ap.add_argument("--config-b")
    ap.add_argument("--config-c")
    ap.add_argument("--jobs", type=int, default=1, help="同時に送る数(既定 1)")
    ap.add_argument("--methods", default="B,C", help="測る方式(既定 B,C)")
    ap.add_argument("--tag", help="保存先のフォルダ名に付ける印")
    args = ap.parse_args(argv)
    bases = bf.load_cases(SETS[args.set])
    errors = bf.validate(bases)
    print("%s: %d base → %d 組" % (args.set, len(bases), 2 * len(bases)))
    if errors:
        print("\n".join(errors))
        return 2
    if args.set == "holdout":
        if not (args.config_b and args.config_c):
            print("検証用では、調整用で決めた設定を --config-b と --config-c で渡してください。")
            return 2
        if args.send and os.path.exists(os.path.join(BENCH, "results", "holdout")):
            print("検証用はすでに測定済みです(results/holdout/)。計画どおり、測り直しはしません。")
            return 2
    if args.rescore:
        with open(args.rescore, encoding="utf-8") as f:
            raw = json.load(f)["results"]
    elif args.send:
        raw = collect(bases, args.jobs, tuple(args.methods.split(",")))
    else:
        print("--send か --rescore を指定してください。")
        return 2
    if args.set == "dev":
        rep = report_dev(bases, raw)
    else:
        rep = report_holdout(bases, raw, json.loads(args.config_b), json.loads(args.config_c))
    print(rep)
    if args.send and args.save:
        d = os.path.join(BENCH, "results", "%s%s" % (args.set, "-" + args.tag if args.tag else ""))
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, "raw.json"), "w", encoding="utf-8") as f:
            json.dump({"set": args.set, "results": raw}, f, ensure_ascii=False, indent=1)
        with open(os.path.join(d, "summary.txt"), "w", encoding="utf-8") as f:
            f.write(rep + "\n")
        print("保存しました: %s" % os.path.relpath(d, ROOT))
    return 0


if __name__ == "__main__":
    sys.exit(main())
