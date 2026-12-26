# Headless runs

`npm run anton:run` runs tasks against a running Anton without the UI, for benchmarks and before/after checks. Each task appears in the UI and prints one JSON line (outcome, reply, time, tokens, cost, model calls, largest context):

```sh
npm run anton:run -- --model openrouter/deepseek/deepseek-v4.1-flash "Fix the failing test in src/date.ts"
npm run anton:run -- --url http://127.0.0.1:43128 --project <id> --tasks tasks.jsonl --out runs.jsonl --timeout 30m --budget 2.50
```

A tasks file holds one `{"name", "prompt", "project", "model", "reasoning"}` object per line; only `prompt` is required.
