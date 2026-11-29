import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SKILL = os.path.join(REPO, ".agents", "skills", "rikai")
sys.path.insert(0, os.path.join(REPO, "scripts", "bench"))

import check_fidelity as cf  # noqa: E402


def quiz(n=2):
    qs = []
    for i in range(1, n + 1):
        qs.append({
            "no": i,
            "topic_id": "topic-%03d" % i,
            "title": "論点 %d" % i,
            "anchor": {"heading_path": ["設定"], "quote": "原文 %d" % i, "line": i},
            "aspect": "例外条件",
            "question": "問題 %d はどれですか。" % i,
            "choices": [{"id": "a", "text": "正しい"}, {"id": "b", "text": "逆"}],
            "correct": "a",
        })
    return {"format": 1, "session_id": "session-20261122-000000", "title": "検算", "questions": qs}


def ans(choice, p):
    """Jev の Choice の答えを模す。選んだ選択肢に p、残りを等分する。"""
    keys = ["a", "b", cf.UNKNOWN_ID]
    rest = (1 - p) / (len(keys) - 1)
    probs = {k: (p if k == choice else rest) for k in keys}
    return {"type": "choice", "choice": choice, "probabilities": probs, "confidence": p}


def res(*answers):
    return {"answers": {"q%d" % i: a for i, a in enumerate(answers, 1)}}


class BuildRequest(unittest.TestCase):
    def test_choice_questions_with_unknown_option(self):
        req = cf.build_request(quiz(), "本文")
        self.assertEqual(req["state"], "本文")
        q1 = req["questions"]["q1"]
        self.assertEqual(q1["type"], "choice")
        self.assertEqual(q1["criteria"], {"a": "正しい", "b": "逆", cf.UNKNOWN_ID: cf.UNKNOWN_TEXT})
        self.assertIn("本文に書かれていることだけ", q1["instructions"])
        self.assertTrue(q1["instructions"].startswith("問題 1 はどれですか。"))

    def test_state_is_truncated(self):
        req = cf.build_request(quiz(), "あ" * 100, max_chars=10)
        self.assertEqual(len(req["state"]), 10)

    def test_reserved_choice_id_is_rejected(self):
        q = quiz()
        q["questions"][0]["choices"][1]["id"] = cf.UNKNOWN_ID
        with self.assertRaises(cf.FidelityError):
            cf.build_request(q, "本文")

    def test_correct_answer_is_not_sent(self):
        text = json.dumps(cf.build_request(quiz(), "本文"), ensure_ascii=False)
        self.assertNotIn("correct", text)
        self.assertNotIn("原文 1", text)  # アンカー(原文の引用)も送らない


class Adopt(unittest.TestCase):
    def test_threshold(self):
        self.assertEqual(cf.adopt(ans("a", 0.8))[0], "a")
        self.assertIsNone(cf.adopt(ans("a", 0.79))[0])

    def test_uses_highest_probability(self):
        a = {"choice": "a", "probabilities": {"a": 0.1, "b": 0.9}}
        self.assertEqual(cf.adopt(a), ("b", 0.9))

    def test_falls_back_to_confidence(self):
        self.assertEqual(cf.adopt({"choice": "b", "confidence": 0.95}), ("b", 0.95))
        self.assertEqual(cf.adopt(None), (None, None))


class Classify(unittest.TestCase):
    def kinds(self, before, after, n=None):
        q = quiz(n or len(before["answers"]))
        return [r["kind"] for r in cf.classify(q, before, after)]

    def test_all_kinds(self):
        before = res(ans("a", .95), ans("a", .95), ans("a", .95), ans("a", .95), ans("b", .95))
        after = res(ans("a", .9), ans(cf.UNKNOWN_ID, .9), ans("b", .9), ans("a", .5), ans("b", .9))
        self.assertEqual(self.kinds(before, after), [cf.KEPT, cf.MISSING, cf.DISTORTED, cf.HELD, cf.BAD])

    def test_unsure_before_is_bad_question(self):
        self.assertEqual(self.kinds(res(ans("a", .6)), res(ans("b", .99))), [cf.BAD])

    def test_missing_answer_key(self):
        rows = cf.classify(quiz(1), res(ans("a", .9)), {"answers": {}})
        self.assertEqual(rows[0]["kind"], cf.HELD)

    def test_no_answers_raises(self):
        with self.assertRaises(cf.FidelityError):
            cf.classify(quiz(1), {}, res(ans("a", .9)))


class Summary(unittest.TestCase):
    def status(self, kinds):
        return cf.summarize([{"kind": k} for k in kinds])["status"]

    def test_status(self):
        self.assertEqual(self.status([cf.KEPT, cf.HELD]), "ok")
        self.assertEqual(self.status([cf.KEPT, cf.MISSING]), "changed")
        self.assertEqual(self.status([cf.KEPT, cf.DISTORTED, cf.BAD]), "changed")
        self.assertEqual(self.status([cf.KEPT, cf.BAD, cf.BAD]), "undecidable")
        self.assertEqual(self.status([cf.KEPT, cf.BAD]), "ok")  # ちょうど半数は判定する
        self.assertEqual(self.status([]), "undecidable")


class Cli(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def write(self, name, obj):
        p = os.path.join(self.tmp.name, name)
        with open(p, "w", encoding="utf-8") as f:
            if isinstance(obj, str):
                f.write(obj)
            else:
                json.dump(obj, f, ensure_ascii=False)
        return p

    def run_cli(self, argv):
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            code = cf.main(argv)
        return code, out.getvalue(), err.getvalue()

    def test_request(self):
        code, out, _ = self.run_cli(["request", "--quiz", self.write("q.json", quiz()), "--doc", self.write("d.md", "本文です")])
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(out)["state"], "本文です")

    def test_judge_exit_codes_and_report(self):
        q = self.write("q.json", quiz(2))
        b = self.write("b.json", res(ans("a", .95), ans("a", .95)))
        same = self.write("same.json", res(ans("a", .95), ans("a", .95)))
        lost = self.write("lost.json", res(ans("a", .95), ans(cf.UNKNOWN_ID, .9)))
        self.assertEqual(self.run_cli(["judge", "--quiz", q, "--before", b, "--after", same])[0], 0)
        code, out, _ = self.run_cli(["judge", "--quiz", q, "--before", b, "--after", lost])
        self.assertEqual(code, 1)
        self.assertIn("欠落 1", out)
        self.assertIn("原文: 設定 (L2)「原文 2」", out)
        code, out, _ = self.run_cli(["judge", "--quiz", q, "--before", b, "--after", lost, "--json"])
        self.assertEqual(json.loads(out)["summary"]["counts"][cf.MISSING], 1)

    def test_judge_undecidable(self):
        q = self.write("q.json", quiz(2))
        b = self.write("b.json", res(ans("b", .95), ans("b", .95)))
        code, out, _ = self.run_cli(["judge", "--quiz", q, "--before", b, "--after", b])
        self.assertEqual(code, 2)
        self.assertIn("判定しません", out)

    def test_bad_input_is_exit_2(self):
        q = self.write("q.json", {"format": 1})
        code, _, err = self.run_cli(["judge", "--quiz", q, "--before", q, "--after", q])
        self.assertEqual(code, 2)
        self.assertIn("判定不能", err)
        code, _, _ = self.run_cli(["request", "--quiz", self.write("ok.json", quiz()), "--doc", os.path.join(self.tmp.name, "nope.md")])
        self.assertEqual(code, 2)


if __name__ == "__main__":
    unittest.main()
