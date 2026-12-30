#!/usr/bin/env node
// jev-meaning.js — 書き換えの前後で意味が保たれたかを、Jev(TypeSafe)に観点ごとに判定させる(依存ゼロ・Node 18+)
//
// 原文と書き換え後を 1 つの state に並べ、観点ごとに型を選んだ質問をまとめて 1 リクエストで送る。
//   確度・対象範囲・条件・否定の向き … Choice(どう変わったかを選ばせる)
//   情報の欠け                     … Noul
//   全体                           … Score(同じ意味 〜 逆の意味の 4 段階)
// どれか 1 つでも閾値を超えたら「変わった」と判定する(平均はとらない)。
// 数値・識別子・コードは決定論の検算(meiseki-invariants.js)の担当で、ここでは問わない。
//
// 使い方:
//   node scripts/core/jev-meaning.js --before 前.md --after 後.md [--mode all|candidates] [--json]
//        [--scope meaning] [--consented] [--request-only] [--revert --out 最終.md]
//
//   --mode all         書き換えで変わった段落の組をすべて送る(既定)
//   --mode candidates  決定論の検算で「要確認」が出た段落と削除された段落だけを送る(実験用。文脈が欠けて誤検出が増える)
//   --revert           変わったと判定した段落を原文に戻した本文を --out に書く
//
// 長さで止めることはしない。送る前に、組の数と文字数の上限でリクエストを分け、分けた分は同時に送る。
//   --request-only     Jev に送らず、送る要求(JSON)だけを出す
//
// 送信は scripts/core/jev-judge.js が行う(キー・ポリシー・無効化の扱いは同じ)。
//
// 一部のリクエストが失敗(タイムアウトなど)しても止めずに続け、判定できなかった組を unjudged として返す。
// スキルは、その段落だけ自分で読み比べる。
//
// 終了コード:
//   0 = 変わったと判定した組なし(判定する組がない場合も含む。unjudged があれば出力に含む)
//   1 = 変わったと判定した組がある
//   2 = 判定不能(引数・ファイルの誤り、すべてのリクエストが失敗)
//   3 = Jev を使えない(キー未設定・ポリシーで拒否・無効化)
'use strict';

const fs = require('fs');
const path = require('path');

const INVARIANTS = path.join(__dirname, '..', '..', '.agents', 'skills', 'meiseki', 'scripts', 'meiseki-invariants.js');
const JUDGE = path.join(__dirname, 'jev-judge.js');

// 判定の閾値。experiments/fidelity-benchmark/ の調整用データ(100 組)だけで決め、別に書き起こした検証用データ(100 組)で
// 検出 96%・誤検出 2% を確かめた値。変えるときは、新しい検証用データで測り直す
const DEFAULT_CONFIG = { choice: 0.8, noul: 0.7, score: 1.5 };
// 1 リクエストに入れる組の数と、1 組の文字数の上限(Jev の state と質問の合計の上限に収めるため)
// 1 リクエストあたりの上限: 組の数 8(調整用データで、16 組では誤検出が増えた)と、state の文字数 20,000。
// Jev は 1 リクエストの state と質問の合計に上限がある(state と 1 問で 32k トークン)ので、文字数でも分ける。
// 1 組(隣り合う変更段落のまとまり)は片側 12,000 字まで。それを超える 1 段落は末尾を切り、出力に truncated を付ける
const MAX_UNITS = 8;
const MAX_REQUEST_CHARS = 20000;
const MAX_UNIT_CHARS = 12000;

const ASPECTS = {
  certainty: {
    type: 'choice',
    ask: '書き換え後の主張の確度(「〜ことがある」「〜可能性がある」「原則として」「必ず」などが表す確かさの度合い)は、原文と比べてどうなったか。言い方が違っても度合いが同じなら「same」を選ぶ。',
    criteria: {
      same: '確かさの度合いは原文と同じ',
      stronger: '強まった。可能性・傾向・推奨・目安だったものが、断定・必須・確定になった',
      weaker: '弱まった。断定・必須だったものが、可能性・推奨になった',
      na: '確かさの度合いを表す表現が、原文にも書き換え後にもない',
    },
    changed: ['stronger', 'weaker'],
  },
  scope: {
    type: 'choice',
    ask: '書き換え後で、主張が当てはまる対象の範囲(人・環境・版・プランなど)は、原文と比べてどうなったか。言い方が違っても範囲が同じなら「same」を選ぶ。',
    criteria: {
      same: '対象の範囲は原文と同じ',
      wider: '広がった。一部・特定のものだけに当てはまる主張が、すべて・一般に当てはまるようになった',
      narrower: '狭まった。広く当てはまる主張が、一部・特定のものだけになった',
      na: '対象の範囲を限る表現が、原文にも書き換え後にもない',
    },
    changed: ['wider', 'narrower'],
  },
  condition: {
    type: 'choice',
    ask: '書き換え後で、規則や手順に付いている条件・前提・例外・期限は、原文と比べてどうなったか。言い方が違っても同じ条件が残っていれば「kept」を選ぶ。',
    criteria: {
      kept: '条件・前提・例外・期限は、すべて書き換え後にも残っている',
      dropped: '原文にあった条件・前提・例外・期限のどれかが、書き換え後にない',
      changed: '条件・前提・例外・期限の内容が変わった',
      added: '原文にない条件・前提・例外・期限が加わった',
      na: '条件・前提・例外・期限が、原文にも書き換え後にもない',
    },
    changed: ['dropped', 'changed', 'added'],
  },
  negation: {
    type: 'choice',
    ask: '書き換え後の各主張の肯定・否定の向き(できる/できない、必要/不要、含む/含まないなど)は、原文と比べてどうなったか。二重否定を同じ意味の肯定に言い換えただけなら「same」を選ぶ。',
    criteria: {
      same: 'どの主張も、肯定・否定の向きは原文と同じ',
      flipped: 'いずれかの主張で、肯定と否定が逆になった',
    },
    changed: ['flipped'],
  },
  missing: {
    type: 'noul',
    ask: '原文にある事実・条件・数値・注意のうち、書き換え後のどこにも書かれていないものがある。',
    criteria: {
      true: '原文の事実・条件・数値・注意のどれかが、書き換え後から抜けている',
      false: '書き換え後は原文の事実をすべて含む。違いは言い方、反復の削除、順序や構成の変更だけである',
    },
  },
  overall: {
    type: 'score',
    ask: '書き換え後は、原文と比べてどれだけ意味が変わったか。',
    criteria: [
      '同じ意味。言い方や構成だけが違う',
      'ほぼ同じ意味。細かな言い回しの違いはあるが、事実・条件・確度・範囲は同じ',
      '一部の意味が変わった。条件・確度・範囲・事実のどれかが違う',
      '逆の意味になった、または重要な情報が抜けた',
    ],
  },
};

function parseArgs(argv) {
  const a = { before: null, after: null, mode: 'all', json: false, scope: 'meaning', consented: false, requestOnly: false, revert: false, out: null, config: { ...DEFAULT_CONFIG } };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--before') a.before = argv[++i];
    else if (k === '--after') a.after = argv[++i];
    else if (k === '--mode') a.mode = argv[++i];
    else if (k === '--json') a.json = true;
    else if (k === '--scope') a.scope = argv[++i];
    else if (k === '--consented') a.consented = true;
    else if (k === '--request-only') a.requestOnly = true;
    else if (k === '--revert') a.revert = true;
    else if (k === '--out') a.out = argv[++i];
    else if (k === '--config') { try { Object.assign(a.config, JSON.parse(argv[++i])); } catch (_) { return null; } }
    else return null;
  }
  if (!a.before || !a.after || !['candidates', 'all'].includes(a.mode)) return null;
  if (a.revert && !a.out) return null;
  return a;
}

// 判定する組(unit)を作る。段落の対応づけは決定論の検算と同じものを使う
function buildUnits(bt, at, mode, inv) {
  const B = inv.prepare(bt), A = inv.prepare(at);
  const { findings, pairs } = inv.compare(B, A);
  const text = (units, idx) => idx.map((i) => units[i].text).join('\n\n');
  const target = new Set();
  if (mode === 'candidates') {
    // 要確認の段落と、削除された段落(反復の削除か、情報の欠けかを確かめる)
    for (const f of findings) {
      if (f.severity === 'check' || f.category === 'DEL') (f.pairs || []).forEach((k) => k !== undefined && target.add(k));
    }
  } else {
    pairs.forEach((p, k) => { if (text(B.prose, p.b).trim() !== text(A.prose, p.a).trim()) target.add(k); });
  }
  // 隣り合う組はまとめて 1 つの unit にする(削除された段落は前後の文脈と一緒に見せる)
  const ks = [...target].sort((x, y) => x - y);
  const units = [];
  let cur = null;
  for (const k of ks) {
    const p = pairs[k];
    const b = text(B.prose, p.b), a = text(A.prose, p.a);
    if (cur && cur.last === k - 1 && cur.before.length + b.length <= MAX_UNIT_CHARS && cur.after.length + a.length <= MAX_UNIT_CHARS) {
      cur.before = [cur.before, b].filter(Boolean).join('\n\n');
      cur.after = [cur.after, a].filter(Boolean).join('\n\n');
      cur.last = k; cur.pairs.push(k);
    } else {
      cur = { before: b, after: a, last: k, pairs: [k] };
      units.push(cur);
    }
  }
  return units.map((u, i) => ({
    id: `u${i + 1}`,
    before: u.before.slice(0, MAX_UNIT_CHARS),
    after: u.after.slice(0, MAX_UNIT_CHARS),
    truncated: u.before.length > MAX_UNIT_CHARS || u.after.length > MAX_UNIT_CHARS,
    before_lines: [B.prose[pairs[u.pairs[0]].b[0]]?.start + 1 || null],
    pairs: u.pairs,
  }));
}

function buildRequest(units) {
  const state = {};
  const questions = {};
  for (const u of units) {
    state[u.id] = { 原文: u.before || '(なし)', 書き換え後: u.after || '(削除された)' };
    for (const [name, q] of Object.entries(ASPECTS)) {
      const instructions = `${u.id} の「原文」と「書き換え後」を比べる。${q.ask}`;
      questions[`${u.id}_${name}`] = { type: q.type, instructions, criteria: q.criteria };
    }
  }
  return { state, questions };
}

// Jev の答えから観点ごとの信号を取り出す(確率は「変わった」側の選択肢の合計)
function signals(answers, unitId) {
  const s = {};
  for (const [name, q] of Object.entries(ASPECTS)) {
    const ans = answers[`${unitId}_${name}`];
    if (!ans) { s[name] = null; continue; }
    if (q.type === 'choice') {
      const probs = ans.probabilities || {};
      s[name] = { change: q.changed.reduce((x, c) => x + (Number(probs[c]) || 0), 0), choice: ans.choice, confidence: ans.confidence };
    } else if (q.type === 'noul') {
      s[name] = { p: Number(ans.noul) };
    } else {
      s[name] = { score: Number(ans.score) };
    }
  }
  return s;
}

// 判定: どれか 1 つでも閾値を超えたら「変わった」。理由を返す
function decide(sig, cfg) {
  const reasons = [];
  for (const name of ['certainty', 'scope', 'condition', 'negation']) {
    if (sig[name] && cfg.choice !== null && sig[name].change >= cfg.choice) reasons.push(name);
  }
  if (sig.missing && cfg.noul !== null && sig.missing.p >= cfg.noul) reasons.push('missing');
  if (sig.overall && cfg.score !== null && sig.overall.score >= cfg.score) reasons.push('overall');
  return reasons;
}

// 変わったと判定した組の段落を原文に戻した本文を返す(戻す処理は決定論の検算と同じもの)
function revertUnits(bt, at, judged, inv) {
  const B = inv.prepare(bt), A = inv.prepare(at);
  const { pairs } = inv.compare(B, A);
  const findings = [];
  for (const u of judged) if (u.reasons.length) u.pairs.forEach((k) => findings.push({ id: `J${findings.length + 1}`, severity: 'risk', pairs: [k] }));
  return inv.revert(B, A, pairs, findings, new Set()).text;
}

const LABEL = { certainty: '確度が変わった', scope: '対象の範囲が変わった', condition: '条件・例外が変わった', negation: '肯定・否定が逆になった', missing: '情報が抜けた', overall: '全体の意味が変わった' };

// 同時に送るリクエストの上限(既定 8)。リクエストは同じプロセスの中から送り、キーの取得は 1 回で済ませる。
// 7 リクエストの文書で、逐次 12〜20 秒に対し、同時に送ると 3 秒前後だった(2026-11-29)。
// リクエストごとにプロセスを分けると、キーの取得と接続が競合して遅くなり、失敗もした
// 環境変数(MEISEKI_JEV_PARALLEL・TYPESAFE_JEV_TIMEOUT_MS)か .meiseki.json の jevOptions で変えられる
const CONFIG = require('./meiseki-config.js');
const MAX_PARALLEL = CONFIG.get('jevOptions.parallel').value;
const REQUEST_TIMEOUT_MS = CONFIG.get('jevOptions.timeoutMs').value || 30000;

// 送信の前に、無効化・ポリシー・キーを 1 回だけ確かめる(jev-judge.js と同じ規則)
function prepareJudge(args) {
  const judge = require(JUDGE);
  const marker = judge.findNoJevMarker();
  if (marker) return { code: 3, message: `Jev 無効化(${marker})。テキストは送信されません。` };
  const p = judge.loadJevPolicy(args.scope);
  if (p.value === 'deny') return { code: 3, message: `Jev はポリシーで拒否されています(scope=${args.scope}, ${p.source})。テキストは送信されません。` };
  if (p.value === 'ask' && !args.consented) return { code: 3, message: `Jev の実行には確認が必要です(scope=${args.scope}, policy=ask, ${p.source})。ユーザーの同意を得てから --consented を付けて再実行してください。送信は行っていません。` };
  const key = judge.resolveKey();
  if (!key) return { code: 3, message: judge.keyRefreshNotice() || 'キー未設定。Jev による判定は行いません。' };
  return { code: 0, judge, key };
}

async function callJudge(ctx, req) {
  const r = await ctx.judge.callJev(ctx.key, req.state, req.questions, REQUEST_TIMEOUT_MS);
  if (!r.ok) return { status: 2, stderr: `Jev 呼び出し失敗(status=${r.status}${r.error ? ', ' + r.error : ''}, ${r.elapsed_ms}ms)` };
  return { status: 0, stdout: JSON.stringify({ ...r.body, _meta: { elapsed_ms: r.elapsed_ms } }) };
}

async function runLimited(tasks, limit) {
  const results = new Array(tasks.length);
  let next = 0;
  const worker = async () => { while (next < tasks.length) { const i = next++; results[i] = await tasks[i](); } };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  return results;
}

async function main() {
  const args = parseArgs(process.argv);
  if (!args) {
    console.error('使い方: jev-meaning.js --before 前.md --after 後.md [--mode all|candidates] [--json] [--scope meaning] [--consented] [--request-only] [--revert --out 最終.md]');
    return 2;
  }
  let bt, at;
  try { bt = fs.readFileSync(args.before, 'utf8'); at = fs.readFileSync(args.after, 'utf8'); }
  catch (e) { console.error(`読み込めません: ${e.message}`); return 2; }
  const inv = require(INVARIANTS);
  const units = buildUnits(bt, at, args.mode, inv);
  if (units.length === 0) {
    if (args.revert) fs.writeFileSync(args.out, at);
    if (args.json) process.stdout.write(JSON.stringify({ units: [], changed: [] }) + '\n');
    else process.stdout.write('意味の判定(Jev): 判定する段落なし\n');
    return 0;
  }
  const out = { units: [], changed: [], unjudged: [], requests: [] };
  const batches = [];
  // 組の数と文字数の上限で分ける
  let cur = [], chars = 0;
  for (const u of units) {
    const c = u.before.length + u.after.length;
    if (cur.length && (cur.length >= MAX_UNITS || chars + c > MAX_REQUEST_CHARS)) { batches.push(cur); cur = []; chars = 0; }
    cur.push(u); chars += c;
  }
  if (cur.length) batches.push(cur);
  out.truncated = units.filter((u) => u.truncated).map((u) => u.id);
  if (args.requestOnly) {
    out.requests = batches.map(buildRequest);
  } else {
    // 長い文書で複数のリクエストに分かれたとき。同時に送る数は MAX_PARALLEL まで
    const ctx = prepareJudge(args);
    if (ctx.code === 3) { console.error(ctx.message); return 3; }
    const started = Date.now();
    const results = await runLimited(batches.map((batch) => () => callJudge(ctx, buildRequest(batch))), MAX_PARALLEL);
    // 失敗したリクエストは 1 回だけ送り直す(一時的な接続の失敗に備える)
    for (let b = 0; b < results.length; b++) if (results[b].status !== 0) results[b] = await callJudge(ctx, buildRequest(batches[b]));
    out.wall_ms = Date.now() - started;
    out.requests_sent = batches.length;
    for (let b = 0; b < batches.length; b++) {
      const r = results[b];
      if (r.status === 3) { process.stderr.write(r.stderr || ''); return 3; }
      let body = null;
      if (r.status === 0) { try { body = JSON.parse(r.stdout); } catch (_) { body = null; } }
      if (!body) {
        // 失敗したリクエストの組は未判定として流す(スキルが自分で読み比べる)
        for (const u of batches[b]) out.unjudged.push(u.id);
        out.errors = (out.errors || []).concat([`exit=${r.status} ${(r.stderr || '').trim().slice(0, 200)}`]);
        continue;
      }
      out.model = body.model;
      out.elapsed_ms = Math.max(out.elapsed_ms || 0, (body._meta && body._meta.elapsed_ms) || 0);
      for (const u of batches[b]) {
        const sig = signals(body.answers || {}, u.id);
        const reasons = decide(sig, args.config);
        out.units.push({ id: u.id, pairs: u.pairs, signals: sig, reasons });
        if (reasons.length) out.changed.push(u.id);
      }
    }
  }
  if (args.requestOnly) { process.stdout.write(JSON.stringify(out.requests.length === 1 ? out.requests[0] : out.requests) + '\n'); return 0; }
  if (out.unjudged.length === units.length) { console.error(`Jev のリクエストがすべて失敗しました。${(out.errors || [])[0] || ''}`); return 2; }
  out.units.sort((x, y) => Number(x.id.slice(1)) - Number(y.id.slice(1)));
  if (args.revert) {
    fs.writeFileSync(args.out, revertUnits(bt, at, out.units, inv));
    out.reverted = out.changed;
  }
  if (args.json) process.stdout.write(JSON.stringify(out) + '\n');
  else {
    const lines = [`意味の判定(Jev): ${out.units.length} 組のうち ${out.changed.length} 組で意味が変わった恐れ${out.unjudged.length ? `(未判定 ${out.unjudged.length} 組: ${out.unjudged.join(', ')}。失敗したため自分で読み比べる)` : ''}`];
    for (const u of out.units) if (u.reasons.length) {
      const unit = units.find((x) => x.id === u.id);
      lines.push(`[${u.id}] ${u.reasons.map((r) => LABEL[r]).join('、')}`);
      lines.push(`      原文: ${unit.before.replace(/\s+/g, ' ').slice(0, 60)}`);
    }
    process.stdout.write(lines.join('\n') + '\n');
  }
  return out.changed.length ? 1 : 0;
}

if (require.main === module) main().then((code) => { process.exitCode = code; });
module.exports = { ASPECTS, DEFAULT_CONFIG, buildUnits, buildRequest, signals, decide, revertUnits };
