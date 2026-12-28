import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CLIParser } from './CliParser';

describe('ABI groups', () => {
  it('round-trips empty and delimited strings in decoded tuple arrays', () => {
    const input = CLIParser.parseFunction('f((string[],string)[])').inputs[0];
    const values = [[['', 'a,b', ' spaced ', 'x"y', "a'b", 'a\\b'], '[(ok)]']];
    const formatted = CLIParser.formatValue(input, values);
    assert.deepEqual(CLIParser.parseValue(input, formatted), values);
    assert.equal(CLIParser.formatValue({ type: 'string' }, 'a,b'), 'a,b');
  });

  const cases: [string, string, string, unknown][] = [
    ['nested strings stay separate', 'string[][]', '[["a","b"]]', [['a', 'b']]],
    ['tuple array preserves numeric fields', '(string,uint256)[]', '[("a",1)]', [['a', 1n]]],
    ['quoted commas are data', 'string[][]', "[['a,b','c']]", [['a,b', 'c']]],
    ['empty quoted string is an item', 'string[]', '[""]', ['']],
    ['whitespace inside quotes survives', 'string[]', '[ " a " , " " ]', [' a ', ' ']],
    ['unquoted whitespace alone is an empty array', 'string[]', '[  ]', []],
    ['nested empty array and empty string differ', 'string[][]', '[[],[""]]', [[], ['']]],
    ['quoted brackets are data', 'string[][]', '[["]","("]]', [[']', '(']]],
    ['three group levels preserve Unicode', 'string[][][]', '[[["猫","雪"]]]', [[['猫', '雪']]]],
    ['tuple with an array and a label', '(string[],string)', '(["a","b"],"c,d")', [['a', 'b'], 'c,d']],
  ];
  for (const [name, type, value, expected] of cases) {
    it(name, () => {
      const input = CLIParser.parseFunction(`f(${type})`).inputs[0];
      assert.deepEqual(CLIParser.parseValue(input, value), expected);
    });
  }
});

it('empty inline option values leave following arguments intact', () => {
  const { positional, options } = CLIParser.parseArguments(
    ['--from=', '--trace', 'recipient'],
    { flags: ['trace'], values: ['from'] },
  );
  assert.deepEqual(positional, ['recipient']);
  assert.deepEqual(options, new Map([['from', ''], ['trace', 'true']]));
});
