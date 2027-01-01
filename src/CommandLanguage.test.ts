import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeFunctionData, parseAbi, type AbiParameter } from 'viem';
import { CLIParser as cli } from './CliParser';

const input = (type: string) => cli.parseFunction('f(' + type + ')').inputs[0]!;
const read = (type: string, text: string) => cli.parseValue(input(type), text);
const format = (type: string, value: unknown) => cli.formatValue(input(type), value);
const spec = { flags: ['debug'], values: ['from', 'gas'], short: { '-d': 'debug', '-f': 'from' } };
const parse = (...args: string[]) => cli.parseArguments(args, spec);

describe('command boundaries', () => {
  it('expands only the first command alias', () =>
    assert.equal(cli.normalizeCommand('cast c l c'), 'cast call l c'));
  it('does not expand a prefix of a custom command', () =>
    assert.equal(cli.normalizeCommand('cast staked 1'), 'cast staked 1'));
  it('normalizes mixed whitespace around a command with no arguments', () =>
    assert.equal(cli.normalizeCommand(' \t cast\nbasefee  '), 'cast base-fee'));
  it('preserves internal spacing in the argument tail', () =>
    assert.equal(cli.normalizeCommand('cast bl   "x  y"   next '), 'cast block "x  y"   next'));
  it('does not treat an argument containing cast as an invocation', () =>
    assert.equal(cli.normalizeCommand('echo cast n'), 'echo cast n'));
  it('keeps the command name case-sensitive', () => assert.equal(cli.normalizeCommand('cast BA'), 'cast BA'));
  it('leaves a bare program name available to the help fallback', () =>
    assert.equal(cli.normalizeCommand(' cast '), 'cast'));
  it('does not invent a positional token for a whitespace-only line', () =>
    assert.deepEqual(cli.tokenize(' \r\n\t '), []));
  it('retains consecutive empty quoted arguments', () =>
    assert.deepEqual(cli.tokenize("'' \"\" tail ''"), ['', '', 'tail', '']));
  it('joins quoted and unquoted parts of one argument', () =>
    assert.deepEqual(cli.tokenize('ab" c"d'), ['ab cd']));
  it('allows a literal apostrophe inside double quotes', () =>
    assert.deepEqual(cli.tokenize('"it\'s mine"'), ["it's mine"]));
  it('keeps JSON punctuation intact inside single quotes', () =>
    assert.deepEqual(cli.tokenize('\'["a", "b"]\''), ['["a", "b"]']));
  it('treats newlines inside signatures as data', () =>
    assert.deepEqual(cli.tokenize('cast c "f(\nuint256)"'), ['cast', 'c', 'f(\nuint256)']));
  it('splits on Unicode whitespace outside an argument', () =>
    assert.deepEqual(cli.tokenize('猫\u2003雪'), ['猫', '雪']));
  it('identifies the missing delimiter on an unfinished argument', () =>
    assert.throws(() => cli.tokenize("foo 'bar"), /Missing closing '/));
  it('treats ordinary backslashes literally', () => assert.deepEqual(cli.tokenize('a\\b'), ['a\\b']));
  it('keeps a quoted option value attached to its flag', () =>
    assert.deepEqual(cli.tokenize('--from="a b"'), ['--from=a b']));
});

describe('option binding', () => {
  it('preserves positional order across interspersed flags', () =>
    assert.deepEqual(parse('a', '-d', 'b', '--gas', '7', 'c').positional, ['a', 'b', 'c']));
  it('maps a short flag to its canonical name', () =>
    assert.deepEqual(parse('-d').options, new Map([['debug', 'true']])));
  it('takes an option-looking string literally when a value is due', () =>
    assert.deepEqual(parse('-f', '--debug').options, new Map([['from', '--debug']])));
  it('splits only the first equals sign', () =>
    assert.equal(parse('--from=x=y=z').options.get('from'), 'x=y=z'));
  it('uses the last assignment across short and inline syntax', () =>
    assert.equal(parse('--from=first', '-f', 'last').options.get('from'), 'last'));
  it('leaves signed quantities positional', () =>
    assert.deepEqual(parse('-123', '-0').positional, ['-123', '-0']));
  it('keeps an undeclared short token in the payload', () =>
    assert.deepEqual(parse('-x').positional, ['-x']));
  it('rejects a value attached to a flag', () =>
    assert.throws(() => parse('--debug=false'), /Unknown option: --debug=false/));
  it('reports a missing short-option value with its canonical name', () =>
    assert.throws(() => parse('-f'), /Missing value for --from/));
  it('cannot import an unknown option through the short alias prototype', () =>
    assert.deepEqual(parse('toString').positional, ['toString']));
  it('reports the complete unknown long option', () =>
    assert.throws(() => parse('--price=0'), /Unknown option: --price=0/));
  it('does not mutate argv while consuming option operands', () => {
    const tokens = Object.freeze(['--gas', '100', 'target']);
    cli.parseArguments(tokens, spec);
    assert.deepEqual(tokens, ['--gas', '100', 'target']);
  });
  it('reports the first surplus positional argument', () =>
    assert.throws(() => cli.parsePositional(['a', 'b', 'c'], 1), /Unexpected argument: b/));
  it('rejects options on positional-only commands', () =>
    assert.throws(() => cli.parsePositional(['--block', '2'], 2), /Unknown option/));
  it('keeps positional arity independent of a block selection', () =>
    assert.deepEqual(cli.parseStateQuery(['-B', '0', 'a'], 1), { positional: ['a'], block: '0' }));
  it('distinguishes an omitted block from block zero', () =>
    assert.equal(cli.parseStateQuery([], 0).block, undefined));
  it('accepts a trailing block assignment after the account and slot', () =>
    assert.deepEqual(cli.parseStateQuery(['a', '3', '--block=safe'], 2), {
      positional: ['a', '3'],
      block: 'safe',
    }));
  it('rejects a state query with an extra argument following the block', () =>
    assert.throws(() => cli.parseStateQuery(['a', '-B', 'latest', 'b'], 1), /Unexpected argument: b/));
});

describe('ABI and block selectors', () => {
  it('keeps hexadecimal block quantities in wire form', () =>
    assert.equal(cli.parseBlockTag('0x00af'), '0x00af'));
  it('parses decimal heights beyond IEEE integer precision', () =>
    assert.equal(cli.parseBlockTag('9007199254740993'), 9007199254740993n));
  it('does not truncate decimal heights at a suffix', () =>
    assert.throws(() => cli.parseBlockTag('12foo'), SyntaxError));
  it('forwards symbolic consensus tags unchanged', () =>
    assert.equal(cli.parseBlockTag('finalized'), 'finalized'));
  it('canonicalizes a lowercase address', () =>
    assert.equal(
      cli.parseAddress('0x52908400098527886e0f7030069857d2e4169ee7'),
      '0x52908400098527886E0F7030069857D2E4169EE7',
    ));
  it('rejects shorthand addresses before padding can change their meaning', () =>
    assert.throws(() => cli.parseAddress('0x42'), /Invalid address/));
  it('rejects nonhex digits in an otherwise full-length address', () =>
    assert.throws(() => cli.parseAddress('0x' + 'g'.repeat(40)), /Invalid address/));
  it('parses function keyword, visibility and mutability before a named return', () => {
    const fn = cli.parseFunction('function foo(uint id) external view returns (int out)');
    assert.equal(fn.inputs[0]?.type, 'uint256');
    assert.equal(fn.outputs[0]?.name, 'out');
  });
  it('finds the return list after nested tuple parentheses', () =>
    assert.deepEqual(
      cli.parseFunction('f((uint256,bool)[])(uint8,string)').outputs.map((o) => o.type),
      ['uint8', 'string'],
    ));
  it('treats explicit empty return parentheses as no outputs', () =>
    assert.deepEqual(cli.parseFunction('clear() returns ()').outputs, []));
  it('rejects a returns keyword without a list', () => {
    assert.throws(() => cli.parseFunction('f() returns'), /Invalid function signature/);
    assert.throws(() => cli.parseFunction('f() view returns'), /Invalid function signature/);
    assert.equal(cli.parseFunction('f() view').name, 'f');
  });
  it('rejects a missing function name', () =>
    assert.throws(() => cli.parseFunction('(uint256)'), /Invalid function signature/));
  it('rejects an unclosed tuple argument', () =>
    assert.throws(() => cli.parseFunction('f((bool,uint256)'), /Invalid function signature/));
  it('refuses to discard unrecognized trailing modifiers', () =>
    assert.throws(() => cli.parseFunction('f() imaginary'), /Invalid function signature/));
  it('makes unannotated event parameters filterable', () =>
    assert.deepEqual(
      cli.parseEvent('Ping(uint256,address)').inputs.map((i) => i.indexed),
      [true, true],
    ));
  it('preserves a mixture of indexed and ordinary event parameters', () =>
    assert.deepEqual(
      cli.parseEvent('event Ping(address indexed who, uint256 id)').inputs.map((i) => !!i.indexed),
      [true, false],
    ));
  it('supports anonymous argument lists for zero-field signals', () =>
    assert.deepEqual(cli.parseEvent('Tick()').inputs, []));
  it('detects extra values before converting the first malformed argument', () =>
    assert.throws(
      () => cli.parseValues([input('uint256')], ['bad', '2']),
      /Expected 1 arguments, but got 2/,
    ));
  it('accepts negative integer bounds', () => assert.equal(read('int8', '-128'), -128n));
  it('retains all digits of a 256-bit maximum', () =>
    assert.equal(read('uint256', '0x' + 'ff'.repeat(32)), (1n << 256n) - 1n));
  it('rejects blank integer values instead of treating them as zero', () =>
    assert.throws(() => read('uint32', '  '), /Missing value for uint32/));
  it('does not round fractional integer literals', () =>
    assert.throws(() => read('int256', '1.5'), SyntaxError));
  it('interprets textual false as a boolean', () => assert.equal(read('bool', 'false'), false));
  it('rejects numeric truthiness in boolean slots', () =>
    assert.throws(() => read('bool', '1'), /Invalid bool/));
  it('allows a zero-length binary payload', () => assert.equal(read('bytes', '0x'), '0x'));
  it('requires hex notation for fixed bytes', () =>
    assert.throws(() => read('bytes4', 'abcd'), /Invalid bytes4/));
  it('does not interpret a numeric-looking string as an integer', () =>
    assert.equal(read('string', '0002'), '0002'));
  it('enforces tuple field count recursively', () =>
    assert.throws(() => read('(uint8,bool)[]', '[(2)]'), /Expected 2 arguments/));
  it('rejects missing array brackets', () =>
    assert.throws(() => read('string[]', 'a,b'), /Expected a value/));
  it('rejects a dangling quote in a nested collection', () =>
    assert.throws(() => read('string[]', '["a,b]'), /Unbalanced value/));
  it('rejects unmatched inner brackets', () =>
    assert.throws(() => read('uint8[][]', '[[1,2]'), /Unbalanced value/));
  it('decodes nested fixed array dimensions in order', () =>
    assert.deepEqual(read('uint16[2][2]', '[[1,2],[3,4]]'), [
      [1n, 2n],
      [3n, 4n],
    ]));
  it('treats a missing signature as empty calldata', () => assert.equal(cli.encodeCall(undefined, []), '0x'));
  it('preserves the selector for a no-argument call', () =>
    assert.equal(cli.encodeCall('totalSupply()', []), '0x18160ddd'));
  it('enforces integer width at encoding time', () =>
    assert.throws(() => cli.encodeCall('f(uint8)', ['256'])));
  it('retains object field order from tuple declarations', () =>
    assert.equal(format('(bool active,uint256 id)', { id: 7n, active: true }), '(true, 7)'));
  it('formats arrays of tuples with explicit group boundaries', () =>
    assert.equal(
      format('(uint8,bool)[]', [
        [1n, false],
        [2n, true],
      ]),
      '[(1, false), (2, true)]',
    ));
  it('renders an empty dynamic array distinctly from an empty string', () =>
    assert.equal(format('string[]', []), '[]'));
});

describe('generated command properties', () => {
  it('property: wrapping a string in quotes protects all whitespace and delimiters', () => {
    const alphabet = ['a', ' ', '\t', '🌙', '雪', '(', ',', ']', '=', '\n', "'"];
    for (const a of alphabet)
      for (const b of alphabet)
        for (const c of alphabet) {
          const text = a + b + c;
          assert.deepEqual(cli.tokenize('x "' + text + '" y'), ['x', text, 'y']);
        }
  });
  it('property: normalization is idempotent for long names, aliases and empty tails', () => {
    for (const name of ['c', 'bl', 'call', 'basefee', 'ba', 'fee', 'custom', 'st', 'r', 'storage']) {
      for (const tail of ['', '  a ', ' "a b"  c', '\t--foo=2']) {
        const once = cli.normalizeCommand(' cast\t' + name + tail);
        assert.equal(cli.normalizeCommand(once), once);
      }
    }
  });
  it('property: block overrides commute with every positional insertion point', () => {
    for (let n = 0; n < 20; n++)
      for (let i = 0; i <= n; i++) {
        const values = Array.from({ length: n }, (_, j) => String(j));
        const tokens = [...values.slice(0, i), '-B', 'earliest', ...values.slice(i)];
        assert.deepEqual(cli.parseStateQuery(tokens, n), { positional: values, block: 'earliest' });
      }
  });
  it('property: signed ABI array formatting round-trips through the command parser', () => {
    const descriptor: AbiParameter = input('int256[]');
    for (let n = 0; n < 70; n++) {
      const xs = Array.from({ length: n }, (_, i) => BigInt((i - n / 2) | 0) * 2n ** 100n);
      assert.deepEqual(cli.parseValue(descriptor, cli.formatValue(descriptor, xs)), xs);
    }
  });
  it('property: decimal and hexadecimal forms yield equivalent calldata across ABI widths', () => {
    for (let bits = 8; bits <= 256; bits += 8) {
      const fn = 'set(uint' + bits + ')';
      const max = (1n << BigInt(bits)) - 1n;
      assert.equal(cli.encodeCall(fn, [max.toString()]), cli.encodeCall(fn, ['0x' + max.toString(16)]));
    }
  });
  it('property: encoded tuple arrays decode to their independent structured values', () => {
    const abi = parseAbi(['function set((uint256,bool)[] values)']);
    for (let n = 1; n <= 20; n++) {
      const entries = Array.from({ length: n }, (_, i) => [BigInt(i), i % 2 === 0]);
      const source = '[' + entries.map(([i, b]) => '(' + String(i) + ',' + String(b) + ')').join(',') + ']';
      const data = cli.encodeCall('set((uint256,bool)[])', [source]);
      assert.deepEqual(decodeFunctionData({ abi, data }).args, [entries]);
    }
  });
});
