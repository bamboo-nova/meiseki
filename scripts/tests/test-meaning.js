#!/usr/bin/env node
// meiseki-invariants.js(意味の検算)のテスト。依存ゼロ。
// 実行: npm run test:meaning  (または node scripts/tests/test-meaning.js)。例は examples/meaning/
//
//   Part 1: 意味を保った書き換え(examples/meiseki の 9 組と、文の分割)で恐れありが出ないこと
//   Part 2: 意味を変えた書き換え(否定の反転・数値・条件・確度・識別子・コード・範囲)をすべて検出すること。
//           事実(数値・識別子・コード)は恐れあり、否定・条件・確度は要確認として出す
//   Part 3: 恐れありの段落だけを原文に戻すこと(--revert-risky / --keep)。要確認は戻さない
//   Part 5: 正しい言い換えで恐れありを出さないこと(表記ゆれ・コードブロックへの移動)
//   Part 4: 同一の文書で何も出ないこと・終了コード
'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'core', 'meiseki-invariants.js');
const FIX = path.join(ROOT, 'examples', 'meaning');
const EX = path.join(ROOT, 'examples', 'meiseki');

let pass = 0, fail = 0;
const ok = (d) => { pass++; console.log(`  ok  - ${d}`); };
const ng = (d) => { fail++; console.log(`  NG  - ${d}`); };
const check = (cond, d) => (cond ? ok(d) : ng(d));

function run(before, after, extra = []) {
  const r = spawnSync(process.execPath, [SCRIPT, '--before', before, '--after', after, '--json', ...extra], { encoding: 'utf8' });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch (_) { /* 終了コード 2/3 では JSON を出さない */ }
  return { code: r.status, json };
}
const risks = (j) => (j ? j.findings.filter((f) => f.severity === 'risk') : []);
const checks = (j) => (j ? j.findings.filter((f) => f.severity === 'check') : []);

console.log('Part 1: 意味を保った書き換え');
const legit = fs.readdirSync(EX).filter((f) => f.endsWith('.before.md')).map((f) => path.join(EX, f));
legit.push(path.join(FIX, '08-split-legit.before.md'));
for (const b of legit) {
  const r = run(b, b.replace('.before.md', '.after.md'));
  check(r.code === 0 && risks(r.json).length === 0, `${path.basename(b, '.before.md')}: 恐れあり 0 件(exit=${r.code}, risk=${risks(r.json).length})`);
}

console.log('Part 2: 意味を変えた書き換え');
const expected = {
  '01-negation-flip': ['NEG', 'check'],
  '02-number-change': ['N', 'risk'],
  '03-condition-drop': ['C', 'check'],
  '04-hedge-strengthen': ['M', 'check'],
  '05-identifier-change': ['I', 'risk'],
  '06-inline-code-change': ['P', 'risk'],
  '07-scope-widen': ['M', 'check'],
};
const SEV = { risk: '恐れあり', check: '要確認' };
for (const [name, [cat, sev]] of Object.entries(expected)) {
  const r = run(path.join(FIX, `${name}.before.md`), path.join(FIX, `${name}.after.md`));
  const cats = (sev === 'risk' ? risks : checks)(r.json).map((f) => f.category);
  check(r.code === 1 && cats.includes(cat), `${name}: ${cat} を${SEV[sev]}として検出(exit=${r.code}, 検出=${cats.join(',') || 'なし'})`);
}

console.log('Part 3: 原文に戻す');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'meiseki-meaning-'));
try {
  const out = path.join(tmp, 'final.md');
  const b = path.join(FIX, '09-revert.before.md'), a = path.join(FIX, '09-revert.after.md');
  let r = run(b, a, ['--revert-risky', '--out', out]);
  const expect = fs.readFileSync(path.join(FIX, '09-revert.expected.md'), 'utf8');
  check(r.code === 0 && fs.readFileSync(out, 'utf8') === expect, '数値を変えた段落だけが原文に戻り、正しく書き換えた段落は残る');
  const out1 = path.join(tmp, 'final-check.md');
  const r1 = run(path.join(FIX, '01-negation-flip.before.md'), path.join(FIX, '01-negation-flip.after.md'), ['--revert-risky', '--out', out1]);
  check(r1.code === 0 && fs.readFileSync(out1, 'utf8') === fs.readFileSync(path.join(FIX, '01-negation-flip.after.md'), 'utf8'), '要確認だけの段落は戻さない(スキル層が確かめる)');
  const r2 = run(b, out);
  check(r2.code === 0 && risks(r2.json).length === 0, '戻したあとの本文を原文と比べ直すと恐れあり 0 件');
  const ids = risks(run(b, a).json).map((f) => f.id).join(',');
  r = run(b, a, ['--revert-risky', '--out', out, '--keep', ids]);
  check(r.code === 0 && fs.readFileSync(out, 'utf8') === fs.readFileSync(a, 'utf8'), '--keep で外した指摘は戻さない');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log('Part 4: 同一文書・終了コード');
for (const f of ['README.md', 'README.en.md']) {
  const p = path.join(ROOT, f);
  const r = run(p, p);
  check(r.code === 0 && r.json && r.json.findings.length === 0, `${f} を自分自身と比べて指摘 0 件`);
}
const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'meiseki-meaning-'));
try {
  const en = path.join(tmp2, 'en.md');
  fs.writeFileSync(en, 'This document has no Japanese text.\n');
  check(run(en, en).code === 3, '日本語のない文書は対象外(exit=3)');
  check(run(path.join(tmp2, 'missing.md'), en).code === 2, '読めないファイルは判定不能(exit=2)');
} finally {
  fs.rmSync(tmp2, { recursive: true, force: true });
}

console.log('Part 5: 正しい言い換え(表記ゆれ・移動)');
const tmp3 = fs.mkdtempSync(path.join(os.tmpdir(), 'meiseki-meaning-'));
try {
  const pair = (b, a) => {
    const bp = path.join(tmp3, 'b.md'), ap = path.join(tmp3, 'a.md');
    fs.writeFileSync(bp, b); fs.writeFileSync(ap, a);
    return run(bp, ap);
  };
  let r = pair('再試行は最大 5 回までです。\n', '- 再試行の上限: 5 回\n');
  check(risks(r.json).length === 0, '「最大 5 回」→「上限: 5 回」は恐れありにしない');
  r = pair('処理には 5 分程度かかります。\n', '処理には、およそ 5 分かかります。\n');
  check(risks(r.json).length === 0 && checks(r.json).length === 0, '「5 分程度」→「およそ 5 分」は同じ修飾とみなす');
  r = pair('再試行は最大 5 回です。\n', '再試行は 5 回以上です。\n');
  check(checks(r.json).some((f) => f.category === 'N'), '「最大 5 回」→「5 回以上」は修飾の変化として要確認');
  r = pair('上限は 10万件です。\n', '上限は 100,000 件です。\n');
  check(risks(r.json).length === 0, '「10万件」と「100,000 件」は同じ値とみなす');
  r = pair('インストールは `npm install -g foo` で行い、起動は `foo serve` で行います。\n',
    'インストールと起動は次のとおりです。\n\n```bash\nnpm install -g foo\nfoo serve\n```\n');
  check(risks(r.json).length === 0, 'インラインコードをコードブロックに移しただけなら恐れありにしない');
  r = pair('`foo serve` で起動します。\n', '起動します。\n\n```bash\nfoo serve --debug\n```\n');
  check(risks(r.json).length > 0, 'コードブロックの中身を変えたら恐れあり');
  r = pair('`build` で生成します。つまり `build` は生成用のコマンドです。\n', '`build` で生成します。\n');
  check(risks(r.json).length === 0, '同じインラインコードの反復を削っただけなら恐れありにしない');
  r = pair('形式は CSV と JSON の 2 つから選べます。\n', '形式は CSV か JSON を選べます。\n');
  check(risks(r.json).length === 0 && checks(r.json).some((f) => f.category === 'N'), '項目の数「2 つ」が消えたら要確認(恐れありにはしない)');
  r = pair('保存先は「Kirokubako」です。\n', '保存先は Kirokubako です。\n');
  check(risks(r.json).length === 0, '「」を外しただけなら恐れありにしない');
} finally {
  fs.rmSync(tmp3, { recursive: true, force: true });
}

console.log('Part 6: Jev による意味の判定(送信なし)');
{
  const jm = require(path.join(ROOT, 'scripts', 'core', 'jev-meaning.js'));
  const inv = require(path.join(ROOT, 'scripts', 'core', 'meiseki-invariants.js'));
  const read = (f) => fs.readFileSync(path.join(FIX, f), 'utf8');
  const b = read('09-revert.before.md'), a = read('09-revert.after.md');
  const all = jm.buildUnits(b, a, 'all', inv);
  check(all.length === 1 && all[0].before.includes('再送') && all[0].after.includes('60 秒'), 'all: 隣り合う変更段落を 1 つの組にまとめる');
  const cand = jm.buildUnits(read('04-hedge-strengthen.before.md'), read('04-hedge-strengthen.after.md'), 'candidates', inv);
  check(cand.length === 1, 'candidates: 要確認の段落だけを組にする');
  check(jm.buildUnits(b, b, 'all', inv).length === 0, '書き換えがなければ送る組はない');
  const req = jm.buildRequest(all);
  const qs = Object.values(req.questions);
  check(qs.length === 6 && qs.every((q) => q.instructions && q.criteria), '1 組につき 6 問。どの質問にも instructions と criteria がある');
  check(req.questions.u1_certainty.type === 'choice' && req.questions.u1_missing.type === 'noul' && req.questions.u1_overall.type === 'score' && Array.isArray(req.questions.u1_overall.criteria),
    '観点ごとに型を分ける(確度は Choice、欠けは Noul、全体は Score)');
  check(req.state.u1['原文'] && req.state.u1['書き換え後'], 'state に原文と書き換え後を並べる');
  const cfg = { choice: 0.6, noul: 0.7, score: 2.0 };
  const same = { certainty: { change: 0.1 }, scope: { change: 0 }, condition: { change: 0.2 }, negation: { change: 0 }, missing: { p: 0.3 }, overall: { score: 0.4 } };
  check(jm.decide(same, cfg).length === 0, 'どの観点も閾値未満なら変わっていない');
  check(jm.decide({ ...same, certainty: { change: 0.65 } }, cfg).join() === 'certainty', '1 つでも閾値を超えたら変わった(平均はとらない)');
  check(jm.decide({ ...same, overall: { score: 2.0 } }, { ...cfg, score: null }).length === 0, 'Score を使わない設定では Score を見ない');
  const reverted = jm.revertUnits(b, a, [{ reasons: ['certainty'], pairs: all[0].pairs }], inv);
  check(reverted === b, '変わったと判定した組を原文に戻す');
  check(jm.revertUnits(b, a, [{ reasons: [], pairs: all[0].pairs }], inv) === a, '変わっていない組は戻さない');
  {
    // 長い文書でも止めずに、組の数(8)と文字数(20,000)の上限でリクエストを分ける。送信はしない(--request-only)
    const long = (t, n) => Array.from({ length: n }, (_, i) => `## 節 ${i}\n\n${t} ${i}。`).join('\n\n') + '\n';
    const tmpj = fs.mkdtempSync(path.join(os.tmpdir(), 'meiseki-jev-'));
    const lb = path.join(tmpj, 'b.md'), la = path.join(tmpj, 'a.md');
    const req = () => {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'core', 'jev-meaning.js'), '--before', lb, '--after', la, '--request-only'], { encoding: 'utf8' });
      const d = JSON.parse(r.stdout);
      return Array.isArray(d) ? d : [d];
    };
    fs.writeFileSync(lb, long('この処理は遅くなることがあります', 70));
    fs.writeFileSync(la, long('この処理は遅くなります', 70));
    let reqs = req();
    check(reqs.length === 9 && reqs.every((q) => Object.keys(q.state).length <= 8), '70 組の文書は止めずに、8 組ずつ 9 リクエストに分ける');
    const para = (t) => `## 節 ${t}\n\n` + 'この処理は遅くなることがあります。'.repeat(300) + '\n';
    fs.writeFileSync(lb, [1, 2, 3].map(para).join('\n'));
    fs.writeFileSync(la, [1, 2, 3].map((t) => para(t).replace(/ことがあります/g, 'ます')).join('\n'));
    reqs = req();
    check(reqs.length >= 2 && reqs.every((q) => JSON.stringify(q.state).length < 2 * 20000 + 2000), '文字数が多いときは、組の数が少なくても 20,000 字ごとに分ける');
    fs.rmSync(tmpj, { recursive: true, force: true });
  }
  const sig = jm.signals({ u1_certainty: { probabilities: { same: 0.3, stronger: 0.5, weaker: 0.2, na: 0 } }, u1_missing: { noul: 0.4 }, u1_overall: { score: 1.2 } }, 'u1');
  check(Math.abs(sig.certainty.change - 0.7) < 1e-9 && sig.missing.p === 0.4 && sig.overall.score === 1.2 && sig.scope === null, '「変わった」側の選択肢の確率を合計する');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
