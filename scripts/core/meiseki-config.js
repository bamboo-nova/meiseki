#!/usr/bin/env node
// meiseki-config.js — meiseki の設定を 1 か所から読む(依存ゼロ・Node 18+)
//
// 設定の読み方(上ほど優先):
//   1. 環境変数(セッション・CI 単位の上書き。これまでの環境変数はすべてそのまま効く)
//   2. プロジェクトの .meiseki.json(起点のフォルダから親へさかのぼり、最初に値を書いているもの)
//   3. ユーザー全体の設定 ~/.config/meiseki/config.json
//   4. 既定値
//
// 安全のため、次の設定はプロジェクトの .meiseki.json からは読まない(ユーザー全体の設定か環境変数だけ)。
// プロジェクトのファイルは、他人のリポジトリを取り込んだだけで入ってくるためである。
//   - jevOptions.endpoint / jevOptions.model … 送り先を差し替えると、キーや文章を別の場所へ送れてしまう
//   - jevOptions.keyTtl                       … キーの扱いはユーザーが決める
//   - hook.lintConfig / hook.lintPackages     … npx で任意のパッケージや設定を実行できてしまう
// キー本体(TYPESAFE_API_KEY)と取得コマンド(TYPESAFE_JEV_KEY_CMD)は、どの設定ファイルにも書かない。
//
// MEISEKI_CONFIG_ROOT を指定すると、そのフォルダより上は探さず、ユーザー全体の設定も読まない。
//
// 使い方:
//   node scripts/core/meiseki-config.js --show [--from <フォルダ>]   # 効いている設定と出どころを表示
//   node scripts/core/meiseki-config.js --get hook.enabled [--from <フォルダ>]
//   node scripts/core/meiseki-config.js --shell hook --from <フォルダ>   # フック用(シェルの変数として出す)
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const bool = (v) => (typeof v === 'boolean' ? v : null);
const int = (min, max) => (v) => (Number.isInteger(v) && v >= min && v <= max ? v : null);
const str = (v) => (typeof v === 'string' && v.trim() ? v : null);
// 工程のリスト(hook.pipeline)。守っていないリストは null(呼び出し側で既定に戻し、理由を知らせる)
const STAGES = ['tensaku', 'meiseki', 'meaning-check'];
const REWRITERS = ['tensaku', 'meiseki'];
const DEFAULT_PIPELINE = ['tensaku', 'meiseki', 'meaning-check'];
function pipelineError(v) {
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) return '文字列のリストではありません';
  const unknown = v.filter((x) => !STAGES.includes(x));
  if (unknown.length) return `知らない工程があります(${unknown.join(', ')})。使えるのは ${STAGES.join('・')} です`;
  if (new Set(v).size !== v.length) return '同じ工程が 2 回書かれています';
  if (v.includes('tensaku') && v[0] !== 'tensaku') return 'tensaku は最初に置きます';
  const m = v.indexOf('meaning-check');
  if (m !== -1 && (m !== v.length - 1 || !v.slice(0, m).some((x) => REWRITERS.includes(x)))) return 'meaning-check は、書き換える工程(tensaku か meiseki)のあと、最後に置きます';
  return null;
}
const pipeline = (v) => (pipelineError(v) === null ? v : null);
const pipelineFromEnv = (v) => (v.trim() === 'none' ? [] : v.split(',').map((x) => x.trim()).filter(Boolean));

const strOrList = (v) => (Array.isArray(v) && v.every((x) => typeof x === 'string') ? v.join(' ') : str(v));

// 設定項目: 名前 → { 環境変数, 環境変数の読み方, 値の検証, 既定値, ユーザー全体の設定だけで指定できるか }
const SCHEMA = {
  'jevOptions.parallel': { env: 'MEISEKI_JEV_PARALLEL', fromEnv: Number, check: int(1, 8), def: 8 },
  'jevOptions.timeoutMs': { env: 'TYPESAFE_JEV_TIMEOUT_MS', fromEnv: Number, check: int(1000, 600000), def: null },
  'jevOptions.endpoint': { env: 'TYPESAFE_JEV_ENDPOINT', fromEnv: String, check: str, def: 'https://api.typesafe.ai/v1/systemone', userOnly: true },
  'jevOptions.model': { env: 'TYPESAFE_JEV_MODEL', fromEnv: String, check: str, def: 'jev-latest', userOnly: true },
  'jevOptions.keyTtl': { env: 'TYPESAFE_JEV_KEY_TTL', fromEnv: Number, check: int(0, 86400), def: 86400, userOnly: true },
  'hook.enabled': { env: 'MEISEKI_HOOK_DISABLE', fromEnv: (v) => v !== '1', check: bool, def: true },
  'hook.totalMax': { env: 'MEISEKI_LINT_TOTAL_MAX', fromEnv: Number, check: int(0, 10000), def: 3 },
  'hook.primaryMax': { env: 'MEISEKI_LINT_PRIMARY_MAX', fromEnv: Number, check: int(0, 10000), def: 0 },
  'hook.primaryRule': { env: 'MEISEKI_LINT_PRIMARY_RULE', fromEnv: String, check: str, def: 'no-double-negative-ja' },
  'hook.mask': { env: 'MEISEKI_LINT_NO_MASK', fromEnv: (v) => v !== '1', check: bool, def: true },
  'hook.lintConfig': { env: 'MEISEKI_LINT_CONFIG', fromEnv: String, check: str, def: null, userOnly: true },
  'hook.lintPackages': { env: 'MEISEKI_LINT_PACKAGES', fromEnv: String, check: strOrList, def: null, userOnly: true },
  'hook.pipeline': { env: 'MEISEKI_HOOK_PIPELINE', fromEnv: pipelineFromEnv, check: pipeline, def: DEFAULT_PIPELINE },
  'yorisoi.jevLevel': { env: 'MEISEKI_JEV_YORISOI', fromEnv: (v) => v === '1', check: bool, def: false },
};

function readJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return null; } }
function real(d) { try { return fs.realpathSync(d); } catch (_) { return path.resolve(d); } }

// 設定ファイルの一覧(優先順)。プロジェクトのものは trusted: false
function sources(from) {
  const out = [];
  const ceiling = process.env.MEISEKI_CONFIG_ROOT ? real(process.env.MEISEKI_CONFIG_ROOT) : null;
  let dir = real(from || process.cwd());
  for (;;) {
    const f = path.join(dir, '.meiseki.json');
    const data = readJson(f);
    if (data && typeof data === 'object') out.push({ file: f, data, trusted: false });
    const parent = path.dirname(dir);
    if (parent === dir || (ceiling && dir === ceiling)) break;
    dir = parent;
  }
  if (!ceiling) {
    const f = path.join(os.homedir(), '.config', 'meiseki', 'config.json');
    const data = readJson(f);
    if (data && typeof data === 'object') out.push({ file: '~/.config/meiseki/config.json', data, trusted: true });
  }
  return out;
}

function dig(obj, name) {
  return name.split('.').reduce((o, k) => (o && typeof o === 'object' && k in o ? o[k] : undefined), obj);
}

// 1 項目を解決する。{ value, source, ignored: [プロジェクトに書かれていたが読まなかったファイル] }
function get(name, from, srcs) {
  const spec = SCHEMA[name];
  if (!spec) throw new Error(`知らない設定項目です: ${name}`);
  const ignored = [];
  const ev = process.env[spec.env];
  if (ev !== undefined && ev !== '') {
    const v = spec.check(spec.fromEnv(ev));
    if (v !== null) return { value: v, source: `環境変数 ${spec.env}`, ignored };
    if (name === 'hook.pipeline') return { value: spec.def, source: '(既定値)', ignored, invalid: `環境変数 ${spec.env} を使いません: ${pipelineError(spec.fromEnv(ev))}` };
  }
  for (const s of srcs || sources(from)) {
    const raw = dig(s.data, name);
    if (raw === undefined) continue;
    if (spec.userOnly && !s.trusted) { ignored.push(s.file); continue; }
    const v = spec.check(raw);
    if (v !== null) return { value: v, source: s.file, ignored };
    if (name === 'hook.pipeline') return { value: spec.def, source: '(既定値)', ignored, invalid: `${s.file} の hook.pipeline を使いません: ${pipelineError(raw)}` };
  }
  return { value: spec.def, source: '(既定値)', ignored };
}

function showAll(from) {
  const srcs = sources(from);
  const out = {};
  for (const name of Object.keys(SCHEMA)) out[name] = get(name, from, srcs);
  return out;
}

const q = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`;

// フック用: hook.* をシェルの変数として出す。環境変数がすでにあるものは出さない(環境変数が優先)
function shell(prefix, from) {
  const lines = [];
  const srcs = sources(from);
  const map = {
    'hook.enabled': (v) => `MEISEKI_CFG_HOOK_ENABLED=${v ? 1 : 0}`,
    'hook.totalMax': (v) => `export MEISEKI_LINT_TOTAL_MAX=${q(v)}`,
    'hook.primaryMax': (v) => `export MEISEKI_LINT_PRIMARY_MAX=${q(v)}`,
    'hook.primaryRule': (v) => `export MEISEKI_LINT_PRIMARY_RULE=${q(v)}`,
    'hook.mask': (v) => (v ? '' : 'export MEISEKI_LINT_NO_MASK=1'),
    'hook.lintConfig': (v) => `export MEISEKI_LINT_CONFIG=${q(v)}`,
    'hook.lintPackages': (v) => `export MEISEKI_LINT_PACKAGES=${q(v)}`,
  };
  for (const [name, fmt] of Object.entries(map)) {
    if (!name.startsWith(prefix + '.')) continue;
    const r = get(name, from, srcs);
    if (r.source === '(既定値)' || r.source.startsWith('環境変数')) {
      if (name === 'hook.enabled') lines.push(fmt(r.value));
      continue;
    }
    const line = fmt(r.value);
    if (line) lines.push(line);
  }
  if (prefix === 'hook') {
    const r = get('hook.pipeline', from, srcs);
    lines.push(`MEISEKI_CFG_HOOK_PIPELINE=${q(r.value.join(','))}`);
    if (r.invalid) lines.push(`MEISEKI_CFG_HOOK_PIPELINE_NOTE=${q(r.invalid + '。既定の流れ(' + DEFAULT_PIPELINE.join(', ') + ')で進めます')}`);
  }
  return lines.join('\n');
}

function main() {
  const argv = process.argv.slice(2);
  const at = (f) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : null);
  const from = at('--from') || process.cwd();
  if (argv.includes('--show')) {
    const all = showAll(from);
    const out = {};
    for (const [k, r] of Object.entries(all)) {
      out[k] = { value: r.value, source: r.source };
      if (r.invalid) out[k].invalid = r.invalid;
      if (r.ignored.length) out[k].ignored = `${r.ignored.join(', ')} の値は読まない(ユーザー全体の設定か環境変数でだけ指定できる)`;
    }
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    return 0;
  }
  if (at('--get')) {
    try { process.stdout.write(JSON.stringify(get(at('--get'), from).value) + '\n'); return 0; }
    catch (e) { console.error(e.message); return 2; }
  }
  if (at('--shell')) { process.stdout.write(shell(at('--shell'), from) + '\n'); return 0; }
  console.error('使い方: meiseki-config.js --show | --get <項目> | --shell hook  [--from <フォルダ>]');
  return 2;
}

module.exports = { SCHEMA, sources, get, showAll, pipelineError, DEFAULT_PIPELINE };
if (require.main === module) process.exitCode = main();
