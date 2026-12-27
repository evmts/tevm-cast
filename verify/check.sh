#!/bin/sh
# Run alongside bun test src/Storage.test.ts to check the implementation.
set -eu
cd "$(dirname "$0")"
answers=$(z3 history.smt2)
expected='unsat
unsat
unsat
unsat
unsat
unsat
sat
unsat'
if [ "$answers" != "$expected" ]; then
  printf 'Unexpected results for history.smt2\n%s\n' "$answers" >&2
  exit 1
fi
echo "Verified 7 history window properties and a nonempty index domain."

# Run alongside pnpm test:e2e for the browser's ten-command history.
answers=$(z3 command-history.smt2)
expected='unsat
unsat
unsat
sat
unsat
unsat
sat
unsat'
if [ "$answers" != "$expected" ]; then
  printf 'Unexpected results for command-history.smt2\n%s\n' "$answers" >&2
  exit 1
fi
echo "Verified 6 command promotion properties and two nonempty domains."
