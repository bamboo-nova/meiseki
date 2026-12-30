#!/usr/bin/env node
// tensaku-counts.js — 添削(tensaku)の候補を機械で数える(依存ゼロ・オフライン・Node 18+)
//
// 判定はしない。LLM が読むときの手がかりとして、次の候補を行番号つきで出す。
//   - 一文の字数(90 字超)と読点の数(4 つ以上)
//   - 修辞語(重要・最適・高速 など)の出現回数(3 回以上を多用とする)
//   - 起点のない期限の候補(「N 日以内」「直近」などの前に、起点の語がない文)
//   - 「等」「など」の多用(3 回以上)
//   - 指示語(この・その・これ・それ など)の多い文(3 つ以上)
// コードブロック・インラインコード・URL・見出しの記号は数えない。
//
// 使い方: node scripts/core/tensaku-counts.js <文書.md> [--json]
// 終了コード: 0 = 候補なし / 1 = 候補あり / 2 = 読めない
'use strict';

const fs = require('fs');

const MAX_CHARS = 90;
const MAX_COMMAS = 4;
const RHETORIC = ['重要', '最適', '高速', '画期的', '大幅', '非常に', '極めて', '革新的', 'シームレス', '包括的', '多角的', '抜本的'];
const RHETORIC_MIN = 3;
const ETC_MIN = 3;
const DEMONSTRATIVES = /(この|その|あの|これ|それ|あれ|こちら|そちら|当該|同(?=[社所者法項条]))/g;
const DEMO_MIN = 3;
const DEADLINE = /([0-9０-９一二三四五六七八九十]+\s*(営業日|日|週間|か月|ヶ月|カ月|時間|年)\s*(以内|まで|後|前)|直近|速やかに|早急に)/;
const ORIGIN = /(から|より|起算|受領|受付|受理|申請日|発生|完了|翌日|当日|時点|締め|月末|期日|開始|終了|提出日|通知)/;

// 数えない部分を同じ長さの空白に置き換える(行番号と位置を保つ)
function mask(text) {
  const blank = (m) => m.replace(/[^\n]/g, ' ');
  return text
    .replace(/^---\n[\s\S]*?\n---\n/, blank)
    .replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, blank)
    .replace(/`[^`\n]*`/g, blank)
    .replace(/https?:\/\/\S+/g, blank)
    .replace(/^#{1,6}\s+/gm, blank)
    .replace(/<!--[\s\S]*?-->/g, blank);
}

// 文に分ける(句点・感嘆符・疑問符と空行で区切る)。行番号は文の始まり
function sentences(text) {
  const out = [];
  const lines = text.split('\n');
  let buf = '';
  let start = 0;
  const flush = () => { const t = buf.trim(); if (t) out.push({ line: start + 1, text: t }); buf = ''; };
  lines.forEach((ln, i) => {
    const body = ln.replace(/^\s*([-*+]|\d+[.)])\s+/, '').replace(/^\s*>\s?/, '').replace(/^\|.*\|\s*$/, '');
    if (!body.trim()) { flush(); return; }
    if (!buf) start = i;
    for (const ch of body) {
      buf += ch;
      if ('。！？!?'.includes(ch)) { flush(); start = i; }
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(ln) || /^\s*\|/.test(ln)) flush();
  });
  flush();
  return out;
}

function count(text) {
  const masked = mask(text);
  const sents = sentences(masked);
  const long = [];
  const commas = [];
  const deadlines = [];
  const demos = [];
  for (const s of sents) {
    const chars = [...s.text.replace(/\s/g, '')].length;
    if (chars > MAX_CHARS) long.push({ line: s.line, chars });
    const c = (s.text.match(/[、，,]/g) || []).length;
    if (c >= MAX_COMMAS) commas.push({ line: s.line, commas: c });
    const d = s.text.match(DEADLINE);
    if (d) {
      const before = s.text.slice(0, d.index);
      if (!ORIGIN.test(before) && !ORIGIN.test(s.text.slice(d.index + d[0].length, d.index + d[0].length + 4))) deadlines.push({ line: s.line, phrase: d[0] });
    }
    const n = (s.text.match(DEMONSTRATIVES) || []).length;
    if (n >= DEMO_MIN) demos.push({ line: s.line, count: n });
  }
  const rhetoric = [];
  for (const w of RHETORIC) {
    const n = masked.split(w).length - 1;
    if (n >= RHETORIC_MIN) rhetoric.push({ word: w, count: n });
  }
  const etc = (masked.match(/等|など/g) || []).length;
  return {
    sentences: sents.length,
    longSentences: long,
    manyCommas: commas,
    rhetoric,
    etc: etc >= ETC_MIN ? etc : 0,
    deadlinesWithoutOrigin: deadlines,
    demonstrativeHeavy: demos,
  };
}

function total(r) {
  return r.longSentences.length + r.manyCommas.length + r.rhetoric.length + (r.etc ? 1 : 0) + r.deadlinesWithoutOrigin.length + r.demonstrativeHeavy.length;
}

function format(r) {
  const out = [];
  for (const x of r.longSentences) out.push(`L${x.line}: 一文が ${x.chars} 字(${MAX_CHARS} 字超)`);
  for (const x of r.manyCommas) out.push(`L${x.line}: 読点が ${x.commas} 個`);
  for (const x of r.deadlinesWithoutOrigin) out.push(`L${x.line}: 起点のない期限の候補「${x.phrase}」`);
  for (const x of r.demonstrativeHeavy) out.push(`L${x.line}: 指示語が ${x.count} 個`);
  for (const x of r.rhetoric) out.push(`修辞語「${x.word}」が ${x.count} 回`);
  if (r.etc) out.push(`「等」「など」が ${r.etc} 回`);
  return out.length ? out.join('\n') : '候補なし';
}

function main() {
  const argv = process.argv.slice(2);
  const file = argv.find((a) => !a.startsWith('--'));
  if (!file) { console.error('使い方: tensaku-counts.js <文書.md> [--json]'); return 2; }
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { console.error(`読み込めません: ${e.message}`); return 2; }
  const r = count(text);
  process.stdout.write((argv.includes('--json') ? JSON.stringify(r, null, 2) : format(r)) + '\n');
  return total(r) ? 1 : 0;
}

module.exports = { count, total };
if (require.main === module) process.exitCode = main();
