# 実験の一覧と再現手順

meiseki の精度と速度を測った実験の置き場所です。どの実験も、サンプル・手順・生データを置いてあり、誰でも同じ条件で確かめ直せます。コマンドは、プラグインのルートで実行します。

## 実験の一覧

| フォルダ | 測っているもの | 主な結果 |
|---|---|---|
| [`fidelity-benchmark/`](fidelity-benchmark/) | Jev による意味の判定の精度（調整用・検証用のサンプル各 100 組） | 検証用で検出 96%・誤検出 2% |
| [`pipeline-benchmark/`](pipeline-benchmark/) | 工程別の所要時間（文書の整形と意味の判定。300 字〜9.6 万字） | 書き換え後の検査は 300 字で 2.9 秒、9.6 万字で 7.2 秒 |
| [`meaning-benchmark/`](meaning-benchmark/) | 決定論の意味の検算の所要時間 | 2.5 万字で約 0.1 秒（textlint 1 回の 5% 未満） |
| [`jev-benchmark/`](jev-benchmark/) | Jev 高速判定層（文脈判断の yes/no 判定）の速度と一致率 | 8 問の一括判定で 218〜260 ms（2026-10 の測定） |

結果の生データは、各フォルダの `results/` にあります。

## 保存済みの生データから採点し直す

Jev には送りません。記録どおりの数値が出るかを、ネットワークと API キーなしで確かめられます。

```bash
# 意味の判定（調整用）: 方式 B で検出 47/50 = 94%・誤検出 2/50 = 4% になるか
npm run bench:meaning-jev -- --set dev --rescore experiments/fidelity-benchmark/results/dev/raw.json

# 意味の判定（検証用）: 方式 B で検出 48/50 = 96%・誤検出 1/50 = 2%、合格になるか
npm run bench:meaning-jev -- --set holdout --rescore experiments/fidelity-benchmark/results/holdout/raw.json \
  --config-b '{"choice": 0.8, "noul": 0.7, "score": 1.5}' \
  --config-c '{"choice": 0.8, "noul": 0.7, "score": 2.0}'

# 第 1 回の選択式の方式: 検出 33/49 = 67% で不合格になるか
npm run bench:fidelity -- --rescore experiments/fidelity-benchmark/results/quiz/raw.json
```

検証用に渡す設定は、調整用だけで決めた値です。決めた経緯は [`fidelity-benchmark/README.md`](fidelity-benchmark/README.md) にあります。

## 測り直す

| 実験 | コマンド | Jev に送るか | 目安の時間 |
|---|---|---|---|
| 決定論の検算のテスト | `npm run test:meaning` | なし | 数秒 |
| サンプルの形式の検証 | `npm run bench:fidelity -- --validate-only` | なし | 数秒 |
| 決定論の検算の速度 | `npm run bench:meaning` | なし | 1〜2 分 |
| 工程別の所要時間（Jev なし） | `npm run bench:pipeline -- --no-jev` | なし | 数分 |
| 意味の判定の精度（調整用） | `npm run bench:meaning-jev -- --set dev --send` | あり | 数分 |
| 工程別の所要時間 | `npm run bench:pipeline -- --runs 3` | あり | 10 分前後 |
| 1 リクエストにまとめる組の数 | `npm run bench:jev-batch` | あり | 10 分前後 |
| Jev 高速判定層 | `npm run bench:jev -- --batch` | あり | 数秒 |

- Jev に送るのは、測定のために書き起こした架空のサンプルだけです。送るには Jev のキーが要ります（`npm run jev:setup`）
- `--save` を付けると、`results/` の既存のファイルを上書きします。手元で確かめるだけなら付けないでください
- 検証用（holdout）は測り直せません。精度の合否に 1 回だけ使うと決めているので、`--send` を付けると拒否されます。再現は、上の「採点し直す」で確かめてください
- Jev の答えは、判定の境目にある組で回ごとに変わりえます。測り直すと、数字は 1〜2 組ぶん前後することがあります
- 速度は、マシンの性能と Jev の混み具合で変わります。改善前と改善後の比較は、同じ条件で続けて測った値です
