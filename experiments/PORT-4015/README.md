# PORT-4015: time-travel traces for `cast call --trace`

Standalone experiment. It imports the shipped `src/` files to compare against and changes none of them.

`src/trace.ts` stores a trace as typed-array columns plus a small binary delta per step, with keyframes. Any step's
exact stack and memory can be rebuilt without re-running the EVM. Each value remembers the step that produced it, so
`src/explain.ts` can say which storage slot and argument a failed check compared. `src/improved.ts` is the strongest
simple repair of the current one-object-per-step design and is there as a fair competitor.

Run from the repository root after `pnpm install --frozen-lockfile`:

```sh
bun test experiments/PORT-4015

# V8 benchmark: a fresh process per sample, 1 GiB heap cap
bun build experiments/PORT-4015/bench/case.ts --target=node --outfile /tmp/port4015/case.mjs
node experiments/PORT-4015/bench/run.mjs /tmp/port4015/case.mjs 5

# Demo page, then the Chrome comparison (390x844 viewport, 4x CPU slowdown)
npx vite --config experiments/PORT-4015/demo/vite.config.ts   # open /experiments/PORT-4015/demo/index.html
npx vite build --config experiments/PORT-4015/demo/vite.config.ts --outDir /tmp/port4015/dist
node experiments/PORT-4015/bench/browser.mjs /tmp/port4015/dist "$(which google-chrome)" /tmp/port4015/profiles
```

Limits: provenance stays inside one call frame (arguments end at `CALLDATALOAD`, results at `CALL`/`SLOAD`), "why" is
the last branch before the failure rather than a proof of cause, and the EVM's own step hook still copies all memory
on every step. Everything runs on a local chain; forked RPC latency is not covered.
