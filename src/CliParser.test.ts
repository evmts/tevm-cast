import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CLIParser } from './CliParser';

describe('ABI groups', () => {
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
