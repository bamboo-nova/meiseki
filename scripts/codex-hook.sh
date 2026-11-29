#!/usr/bin/env bash
# 互換用の転送ファイル。本体は scripts/core/codex-hook.sh に移った。
# 利用者の .codex/hooks.json に、以前のパス(<meiseki のパス>/scripts/codex-hook.sh)が書かれていても動くように残している。
exec "$(cd "$(dirname "$0")" && pwd)/core/codex-hook.sh" "$@"
