#!/usr/bin/env node
// 互換用の転送ファイル。本体は scripts/core/jev-judge.js に移った。
// 以前の案内(node <meiseki のパス>/scripts/jev-judge.js --setup など)や、利用者が書いた設定を壊さないために残している。
'use strict';
const core = require('./core/jev-judge.js');
module.exports = core;
if (require.main === module) core.runCli();
