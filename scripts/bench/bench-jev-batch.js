#!/usr/bin/env node
// bench-jev-batch.js — 1 リクエストにまとめる組の数(バッチの大きさ)を変えたとき、Jev の応答時間と判定がどう変わるかを測る
//
// Jev は同じアカウントのリクエストを 1 件ずつ処理するらしく、並列に送っても速くならない(2026-11-23 の実測)。
// 1 件ごとの固定費(2〜3 秒)が大きいので、組をまとめて件数を減らせば速くなる。ただし、1 つの state に
// 複数の文書の組が並ぶと判定が変わるおそれがあるので、1 組ずつ送った判定との一致率もあわせて測る。
//
// 調整用(experiments/fidelity-benchmark/cases/)だけを使う。検証用は使わない。
// 送るのは、この測定のために書き起こした架空のサンプルだけ(スコープ rikai・--consented)。
//
//   node scripts/bench/bench-jev-batch.js [--sizes 1,4,8,16] [--save]
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const jm = require('../core/jev-meaning.js');
const inv = require('../core/meiseki-invariants.js');

const ROOT = path.join(__dirname, '..', '..');
const CASES = path.join(ROOT, 'experiments', 'fidelity-benchmark', 'cases');
const JUDGE = path.join(__dirname, '..', 'core', 'jev-judge.js');

function loadPairs() {
  const pairs = [];
  for (const f of fs.readdirSync(CASES).filter((x) => x.endsWith('.json')).sort()) {
    for (const b of JSON.parse(fs.readFileSync(path.join(CASES, f), 'utf8')).bases) {
      for (const v of ['preserve', 'change']) pairs.push({ key: `${b.id}/${v}`, before: b.before, after: b[v].after, kind: v });
    }
  }
  return pairs;
}

function send(req) {
  const r = spawnSync(process.execPath, [JUDGE, '--scope', 'rikai', '--consented'], {
    input: JSON.stringify(req), encoding: 'utf8', timeout: 180000, env: { ...process.env, TYPESAFE_JEV_TIMEOUT_MS: '120000' },
  });
  if (r.status !== 0) return null;
  return JSON.parse(r.stdout);
}

function main() {
  const argv = process.argv.slice(2);
  const sizes = (argv.includes('--sizes') ? argv[argv.indexOf('--sizes') + 1] : '1,4,8,16').split(',').map(Number);
  const pairs = loadPairs();
  // 各組を 1 つの unit にする(文書が短いので、変わった段落はほぼ 1 まとまりになる)
  const units = [];
  for (const p of pairs) {
    const us = jm.buildUnits(p.before, p.after, 'all', inv);
    us.forEach((u, i) => units.push({ ...u, key: `${p.key}#${i}`, pair: p.key, kind: p.kind }));
  }
  const result = {};
  for (const k of sizes) {
    const decisions = {}, ms = [];
    let failed = 0;
    for (let i = 0; i < units.length; i += k) {
      const batch = units.slice(i, i + k).map((u, j) => ({ ...u, id: `u${j + 1}` }));
      const body = send(jm.buildRequest(batch));
      if (!body) { failed += batch.length; continue; }
      ms.push(body._meta.elapsed_ms);
      batch.forEach((u) => { decisions[u.key] = jm.decide(jm.signals(body.answers || {}, u.id), jm.DEFAULT_CONFIG).length > 0; });
      process.stderr.write(`  k=${k} ${Math.min(i + k, units.length)}/${units.length}\n`);
    }
    result[k] = { decisions, ms, failed, requests: ms.length };
  }
  // 1 組ずつの判定を基準にした一致率と、組ごとの検出・誤検出
  const base = result[sizes[0]].decisions;
  const lines = ['| 1 リクエストの組数 | リクエスト数 | 応答時間の中央値 | 全体の応答時間の合計 | 1 組ずつとの一致 | 検出(change) | 誤検出(preserve) | 失敗 |', '|---:|---:|---:|---:|---:|---:|---:|---:|'];
  for (const k of sizes) {
    const r = result[k];
    const keys = Object.keys(r.decisions);
    const agree = keys.filter((x) => base[x] !== undefined && base[x] === r.decisions[x]).length;
    const byPair = {};
    for (const x of keys) { const pk = x.split('#')[0]; byPair[pk] = byPair[pk] || r.decisions[x]; }
    const ch = Object.keys(byPair).filter((x) => x.endsWith('/change')), pr = Object.keys(byPair).filter((x) => x.endsWith('/preserve'));
    const sorted = [...r.ms].sort((a, b) => a - b);
    lines.push(`| ${k} | ${r.requests} | ${sorted[Math.floor(sorted.length / 2)] || '-'} ms | ${(r.ms.reduce((a, b) => a + b, 0) / 1000).toFixed(1)} 秒 | ${agree}/${keys.length} | ${ch.filter((x) => byPair[x]).length}/${ch.length} | ${pr.filter((x) => byPair[x]).length}/${pr.length} | ${r.failed} |`);
  }
  const report = lines.join('\n');
  console.log(report);
  if (argv.includes('--save')) {
    const d = path.join(ROOT, 'experiments', 'pipeline-benchmark', 'results'); // results/jev-batch.json・jev-batch.md に上書きで保存する
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'jev-batch.json'), JSON.stringify(result, null, 1));
    fs.writeFileSync(path.join(d, 'jev-batch.md'), report + '\n');
    console.log(`保存しました: ${path.relative(ROOT, d)}`);
  }
}

main();
