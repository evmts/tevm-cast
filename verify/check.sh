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
