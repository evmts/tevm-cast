import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { TevmNode } from 'tevm';
import { createAddress } from 'tevm/address';
import { encodeAbiParameters, getAddress, hexToBytes, keccak256, numberToHex, padHex, parseAbiParameters, size, stringToBytes, type Hex } from 'viem';
import { CommandRunner } from './CommandRunner';
import { Html } from './Html';
import { LazyTevm } from './LazyTevm';

const ALICE = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const BOB = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const ZERO_WORD = `0x${'00'.repeat(32)}`;
const word = (value: bigint | number) => numberToHex(value, { size: 32 });

/** Tiny contracts, named after what they return */
const contracts = {
  counter: { address: padHex('0xc1', { size: 20 }), code: '0x5f54600101805f555f5260205ff3' }, // ++slot0
  caller: { address: padHex('0xc2', { size: 20 }), code: '0x335f5260205ff3' },
  echo: { address: padHex('0xc3', { size: 20 }), code: '0x365f5f37365ff3' }, // calldata
  logger: { address: padHex('0xc4', { size: 20 }), code: '0x60aa5f5fa100' }, // emits topic 0xaa
  blockNumber: { address: padHex('0xc5', { size: 20 }), code: '0x435f5260205ff3' },
  reverter: { address: padHex('0xc6', { size: 20 }), code: '0x5f5ffd' },
  value: { address: padHex('0xc7', { size: 20 }), code: '0x345f5260205ff3' },
} as const satisfies Record<string, { address: Hex; code: Hex }>;

const rendered: { content: string; trace?: any } = { content: '' };
const runner = new CommandRunner({
  renderCommandLoading() {},
  renderCommandResult(content: string, trace?: unknown) {
    rendered.content = content;
    rendered.trace = trace;
  },
} as unknown as Html);

const run = async (node: TevmNode, command: string) => {
  rendered.content = '';
  rendered.trace = undefined;
  await runner.runCommand(node, command);
  return rendered.content;
};
const runJson = async (node: TevmNode, command: string) => {
  const content = await run(node, command);
  assert.ok(content.startsWith('{') || content.startsWith('['), `${command} => ${content}`);
  return JSON.parse(content);
};

const originalConsoleError = console.error;
let node: TevmNode;

beforeEach(async () => {
  // CommandRunner logs every error it renders
  console.error = () => {};
  node = await LazyTevm.createTevmNode({ common: await LazyTevm.getCommon('tevmDefault') });
  await node.ready();
  const vm = await node.getVm();
  for (const { address, code } of Object.values(contracts)) {
    await vm.stateManager.putCode(createAddress(address), hexToBytes(code));
  }
});

afterEach(() => {
  console.error = originalConsoleError;
});

describe('signature and ABI commands', () => {
  it('ignores quotes, parameter names and integer aliases when hashing a signature', async () => {
    for (const signature of [
      'transfer(address,uint256)',
      '"transfer(address,uint256)"',
      "'transfer(address,uint)'",
      '"transfer(address to, uint256 amount) returns (bool)"',
      'transfer(address to, uint256 amount)',
    ]) {
      assert.equal(await run(node, `cast sig ${signature}`), '0xa9059cbb', signature);
    }
    assert.match(await run(node, 'cast sig transfer'), /^Error: Invalid function signature/);
    assert.match(await run(node, 'cast sig "f()'), /^Error: Missing closing "/);
  });

  it('encodes calldata for quoted signatures and every ABI type', async () => {
    const encoded = `0xa9059cbb${padHex(BOB, { size: 32 }).slice(2).toLowerCase()}${word(1).slice(2)}`;
    assert.equal(await run(node, `cast calldata transfer(address,uint256) ${BOB} 1`), encoded);
    assert.equal(await run(node, `cast calldata "transfer(address,uint256)" ${BOB} 1`), encoded);
    assert.equal(await run(node, 'cast calldata pause()'), '0x8456cb59');

    const cases: [string, string, Hex][] = [
      ['f(bool)', 'false', encodeAbiParameters([{ type: 'bool' }], [false])],
      ['f(int256)', '-1', encodeAbiParameters([{ type: 'int256' }], [-1n])],
      ['f(string)', '"hello world"', encodeAbiParameters([{ type: 'string' }], ['hello world'])],
      ['f(uint256[2][])', '[[1,2],[3,4]]', encodeAbiParameters([{ type: 'uint256[2][]' }], [[[1n, 2n], [3n, 4n]]])],
      ['f(string[])', `'["a,b","c"]'`, encodeAbiParameters([{ type: 'string[]' }], [['a,b', 'c']])],
      [
        'f((uint256,address)[])',
        `[(1,${BOB})]`,
        encodeAbiParameters([{ type: 'tuple[]', components: [{ type: 'uint256' }, { type: 'address' }] }], [[[1n, BOB]]] as any),
      ],
    ];
    for (const [signature, args, expected] of cases) {
      assert.equal(await run(node, `cast abi-encode ${signature} ${args}`), expected, signature);
      assert.equal((await run(node, `cast calldata ${signature} ${args}`)).slice(10), expected.slice(2), signature);
    }

    assert.equal(await run(node, 'cast abi-encode --packed f(uint8,bool) 1 true'), '0x0101');
    assert.match(await run(node, 'cast calldata f(uint256) 1 2'), /Expected 1 arguments, but got 2/);
    assert.match(await run(node, 'cast calldata f(bool) yes'), /Invalid bool: yes/);
    assert.match(await run(node, 'cast calldata f(bytes) hello'), /Invalid bytes: hello/);
  });

  const nestedCases: [string, string, string, unknown][] = [
    ['string matrix', 'string[][]', '[["a","b"]]', [['a', 'b']]],
    ['tuple array', '(string,uint256)[]', '[("a",1)]', [['a', 1n]]],
    ['empty string', 'string[]', '[""]', ['']],
    ['literal spaces', 'string[]', '[ " a " ]', [' a ']],
    ['quoted comma', 'string[][]', '[["one,two","three"]]', [['one,two', 'three']]],
    ['literal punctuation', 'string[][]', '[["(","[","]"]]', [['(', '[', ']']]],
    ['mixed empty groups', 'string[][]', '[[""],[]]', [[''], []]],
    ['multiple tuples', '(string,bool)[]', '[("a",true),("b",false)]', [['a', true], ['b', false]]],
    ['array in tuple', '(string[],string)', '(["a","b"],"c,d")', [['a', 'b'], 'c,d']],
    ['fixed inner array', 'string[2][]', '[["α","β"]]', [['α', 'β']]],
  ];
  for (const [name, type, text, value] of nestedCases) {
    it(`encodes ${name} through both ABI commands`, async () => {
      const expected = encodeAbiParameters(parseAbiParameters(type), [value]);
      const args = `f(${type}) '${text}'`;
      assert.equal(await run(node, `cast abi-encode ${args}`), expected);
      assert.equal((await run(node, `cast calldata ${args}`)).slice(10), expected.slice(2));
    });
  }

  it('decodes input data, output data and structs', async () => {
    const data = encodeAbiParameters([{ type: 'uint256' }, { type: 'bool' }], [7n, true]);
    for (const command of [
      `cast abi-decode --input f(uint256,bool) ${data}`,
      `cast abi-decode -i "f(uint256, bool)" ${data}`,
      `cast abi-decode f(uint256,bool) ${data} --input`,
      // Full calldata, including the selector
      `cast abi-decode --input f(uint256,bool) 0x12345678${data.slice(2)}`,
      `cast abi-decode "f()(uint256,bool)" ${data}`,
      `cast abi-decode "f() returns (uint256 a, bool b)" ${data}`,
    ]) {
      assert.equal(await run(node, command), '7\ntrue', command);
    }
    assert.equal(await run(node, `cast abi-decode "f()((uint256 a,bool b))" ${data}`), '(7, true)');
    assert.match(await run(node, `cast abi-decode f(uint256) ${data}`), /no output types.*--input/);
  });

  it('hashes quoted data with spaces and data that contains -h', async () => {
    assert.equal(await run(node, 'cast keccak "hello world"'), keccak256(stringToBytes('hello world')));
    assert.equal(await run(node, 'cast keccak foo-hello'), keccak256(stringToBytes('foo-hello')));
    assert.equal(await run(node, 'cast keccak 0x1234'), keccak256('0x1234'));
    assert.match(await run(node, 'cast keccak hello world'), /^Error: Usage: cast keccak/);
    assert.match(await run(node, 'cast keccak -h'), /^Hash data using keccak-256/);
  });

  it('keeps quoted option names, escaped quotes and backslashes as ABI data', async () => {
    for (const value of ['--help', '-h', '--trace', '--packed', 'a "quote" and a \\ slash']) {
      const args = `f(string) ${JSON.stringify(value)}`;
      const expected = encodeAbiParameters([{ type: 'string' }], [value]);
      assert.equal(await run(node, `cast abi-encode ${args}`), expected);
      const calldata = await run(node, `cast calldata ${args}`);
      assert.equal(calldata.slice(10), expected.slice(2));
      assert.equal((await runJson(node, `cast call ${contracts.echo.address} ${args}`)).data, calldata);
      assert.equal((await runJson(node, `cast send ${contracts.echo.address} ${args}`)).returnValue, calldata);
    }
    assert.match(await run(node, 'cast abi-encode --help'), /Usage: cast abi-encode/);
  });

  it('rejects surplus ABI and address derivation arguments', async () => {
    for (const args of [`abi-decode f()(uint) ${ZERO_WORD} extra`, `create2 ${BOB} ${ZERO_WORD} 0x00 extra`]) {
      assert.match(await run(node, `cast ${args}`), /^Error: Unexpected argument: extra/);
    }
  });

  it('accepts the documented address derivation options', async () => {
    const created = '0x5FC8d32690cc91D4c39d9d3abcBD16989F875707';
    for (const command of [
      `cast compute-address ${ALICE} 5`,
      `cast compute-address ${ALICE} --nonce 5`,
      `cast compute-address --nonce=5 ${ALICE}`,
    ]) {
      assert.equal(await run(node, command), created, command);
    }
    // EIP-1014 example 1
    const create2 = '0x4D1A2e2bB4F88F0250f26Ffff098B0b30B26BF38';
    const zero = `0x${'00'.repeat(20)}`;
    for (const command of [
      `cast create2 ${zero} ${ZERO_WORD} 0x00`,
      `cast create2 --deployer ${zero} --salt ${ZERO_WORD} --init-code 0x00`,
      `cast create2 -d ${zero} -s ${ZERO_WORD} --init-code-hash ${keccak256('0x00')}`,
    ]) {
      assert.equal(await run(node, command), create2, command);
    }
  });
});

describe('account and block commands', () => {
  it('rejects empty numeric options without changing state, while preserving explicit zero', async () => {
    for (const command of [
      `storage ${BOB} ""`, `storage ${BOB} "  "`, `compute-address ${BOB} --nonce=`,
      `call ${BOB} --value=""`, `call ${BOB} --gas-price=" "`, `send ${BOB} --nonce=`,
      `send ${BOB} --gas-limit ""`, `send ${BOB} --value "  "`,
    ]) {
      assert.match(await run(node, `cast ${command}`), /^Error: Missing value for /, command);
    }
    assert.equal(await run(node, `cast nonce ${ALICE}`), '0');
    assert.equal(await run(node, `cast storage ${BOB} 0x0`), ZERO_WORD);
    assert.equal(await run(node, `cast storage ${BOB} 0`), ZERO_WORD);
  });

  it('rejects a trailing or duplicate nonce for compute-address', async () => {
    for (const args of ['0 1', '--nonce 0 1']) {
      assert.match(await run(node, `cast compute-address ${BOB} ${args}`), /^Error: Unexpected argument: 1/);
    }
  });

  it('runs unfiltered log queries through the documented default range', async () => {
    for (const name of ['logs', 'l']) {
      assert.deepEqual(await runJson(node, `cast ${name}`), []);
      assert.match(await run(node, `cast ${name} --help`), /Usage: cast logs/);
    }
  });

  it('rejects conflicting call senders on both execution paths', async () => {
    for (const name of ['call', 'access-list']) {
      const command = `cast ${name} ${BOB} --from ${BOB} --impersonate-transaction ${ALICE}`;
      for (const flags of ['', ' --trace']) {
        assert.match(await run(node, command + flags), /^Error: Conflicting senders/);
      }
    }
  });

  it('documents the priority fee cap applied to simulated transactions', async () => {
    for (const name of ['call', 'send']) {
      assert.match(await run(node, `cast ${name} --help`), /priority fee.*2 gwei/);
    }
  });

  it('rejects a repeated explicit transaction before changing the VM or overwriting its receipt', async () => {
    const command = `cast send ${contracts.counter.address} --nonce 0`;
    const { transactionHash } = await runJson(node, command);
    const receipt = await runJson(node, `cast receipt ${transactionHash}`);
    assert.match(await run(node, command), /^Error: Transaction already sent:/);
    assert.equal(await run(node, `cast storage ${contracts.counter.address} 0`), word(1));
    assert.equal(await run(node, `cast nonce ${ALICE}`), '1');
    assert.deepEqual(await runJson(node, `cast receipt ${transactionHash}`), receipt);
  });

  it('reads contract code and storage as hex', async () => {
    assert.equal(await run(node, `cast code ${contracts.counter.address}`), contracts.counter.code);
    assert.equal(await run(node, `cast code ${BOB}`), '0x');
    assert.equal(await run(node, `cast storage ${contracts.counter.address} 0`), ZERO_WORD);
    await run(node, `cast send ${contracts.counter.address} "increment()"`);
    assert.equal(await run(node, `cast storage ${contracts.counter.address} 0x0`), word(1));
  });

  it('rejects truncated addresses instead of querying a padded one', async () => {
    for (const command of ['balance', 'nonce', 'code', 'call', 'send', 'compute-address', 'logs --address']) {
      assert.equal(await run(node, `cast ${command} 0x1234`), 'Error: Invalid address: 0x1234', command);
    }
    assert.equal(await run(node, 'cast storage 0x1234 0'), 'Error: Invalid address: 0x1234');
  });

  it('runs the aliases listed in the help text', async () => {
    for (const alias of ['ba', 'fee', 'basefee', 'base-fee']) {
      assert.equal(await run(node, `cast ${alias}`), '7', alias);
    }
    assert.ok((await runJson(node, 'cast bl')).header);
    assert.equal(await run(node, `cast n ${ALICE}`), '0');
    assert.equal(await run(node, 'cast s f()'), '0x26121ff0');
    assert.equal(await run(node, `cast st ${contracts.counter.address} 0`), ZERO_WORD);
    assert.equal((await runJson(node, `cast c ${contracts.echo.address}`)).data, '0x');
    assert.deepEqual(await runJson(node, 'cast l --from-block 0'), []);
  });

  it('shows help for commands that are missing their arguments', async () => {
    for (const name of ['balance', 'nonce', 'code', 'keccak', 'storage', 'receipt', 'sig', 'access-list']) {
      assert.match(await run(node, `cast ${name}`), /Usage: cast /, name);
    }
  });

  it('resolves the help and execution path of every advertised command and alias', async () => {
    const { transactionHash } = await runJson(node, `cast send ${BOB}`);
    const ordinary: Record<string, string> = {
      '4byte': '0x12345678', 'abi-decode': `f()(uint256) ${ZERO_WORD}`, 'abi-encode': 'f(uint256) 1',
      'access-list': BOB, age: '', balance: BOB, 'base-fee': '', block: '', 'block-number': '',
      call: BOB, calldata: 'f()', 'chain-id': '', code: BOB, 'compute-address': BOB,
      create2: `${BOB} ${ZERO_WORD} 0x00`, 'gas-price': '', keccak: 'value', logs: '', nonce: BOB,
      receipt: transactionHash, send: BOB, sig: 'f()', storage: `${BOB} 0`,
    };
    const conversions: Record<string, [string, string]> = {
      'to-ascii': ['0x4142', 'AB'],
      'to-base': ['ff 16 10', '255'],
      'to-bytes32': ['0x12', '0x12' + '00'.repeat(31)],
      'to-check-sum-address': [BOB.toLowerCase(), BOB],
      'to-dec': ['0x10', '16'],
      'to-fixed-point': ['-125 2', '-1.25'],
      'to-hex': ['255', '0xff'],
      'to-hexdata': ['ABcd', '0xabcd'],
      'to-int256': ['-1', '0x' + 'ff'.repeat(32)],
      'to-rlp': ['0x61 0x62', '0xc26162'],
      'to-uint256': ['17', word(17)],
      'to-unit': ['1.25 gwei', '1250000000'],
      'to-utf8': ['0xe99baa', '雪'],
      'to-wei': ['0.000000000000000001', '1'],
    };
    const fetch = globalThis.fetch;
    try {
      globalThis.fetch = async () => Response.json({ ok: true, result: { function: { '0x12345678': [] } } });
      const help = await run(node, 'cast --help');
      const seen = new Set<string>();
      for (const [, name, details] of help.matchAll(/^  \*?([a-z0-9][a-z0-9-]*) +(.+)$/gm)) {
        seen.add(name);
        const aliases = details.match(/\[aliases: ([^\]]+)\]/)?.[1].split(', ') ?? [];
        const args = ordinary[name] ?? conversions[name]?.[0];
        assert.notEqual(args, undefined, name);
        for (const spelling of [name, ...aliases]) {
          const usage = await run(node, `cast ${spelling} --help`);
          assert.ok(usage.includes(`Usage: cast ${name}`), spelling);
          const result = await run(node, `cast ${spelling} ${args}`);
          assert.doesNotMatch(result, /^Error|Usage: cast/, spelling);
          if (conversions[name]) assert.equal(result, conversions[name][1], spelling);
        }
      }
      assert.deepEqual(seen, new Set([...Object.keys(ordinary), ...Object.keys(conversions)]));
    } finally {
      globalThis.fetch = fetch;
    }
  });

  it('converts exact large numbers and rejects malformed conversion arguments', async () => {
    const huge = (1n << 255n) + 7n;
    assert.equal(await run(node, `cast to-base 0x${huge.toString(16)} hex dec`), huge.toString());
    assert.equal(await run(node, 'cast to-rlp 0x80'), '0x8180');
    assert.equal(await run(node, 'cast to-rlp [0x61,0x62]'), '0xc26162');
    assert.equal(await run(node, 'cast to-rlp []'), '0xc0');
    // A leading byte order mark is data, so it stays in the output.
    assert.equal(await run(node, 'cast to-utf8 0xefbbbf41'), '\ufeffA');
    for (const command of ['to-base 8 8 10', 'to-wei 0.0000000000000000001', 'to-unit 1 btc',
      'to-ascii 0xff', 'to-utf8 0xff', 'to-uint256 -1', 'to-bytes32 0x1', 'to-hex 1 2', 'to-base 10 1 2']) {
      assert.match(await run(node, `cast ${command}`), /^Error:/, command);
    }
  });

  it('rejects options it would otherwise ignore', async () => {
    for (const command of ['age latest', 'base-fee latest']) {
      assert.equal(await run(node, `cast ${command} --block 1`), 'Error: Unknown option: --block', command);
      assert.equal(await run(node, `cast ${command} -B 1`), 'Error: Unexpected argument: -B', command);
    }
    for (const command of [`nonce ${BOB}`, `code ${BOB}`, `storage ${BOB} 0`]) {
      assert.equal(await run(node, `cast ${command} --rpc-url x`), 'Error: Unknown option: --rpc-url', command);
      assert.equal(await run(node, `cast ${command} 1`), 'Error: Unexpected argument: 1', command);
      assert.equal(await run(node, `cast ${command} --block`), 'Error: Missing value for --block', command);
      // Only the forked chain has a history
      assert.match(await run(node, `cast ${command} --block 1`), /^Error: Block number 1 does not exist/, command);
    }
  });

  for (const command of [
    `balance ${BOB}`, `b -B latest ${BOB} --erc20 ${ALICE}`, 'block 15', 'bl 15',
    `receipt ${ZERO_WORD}`, `r ${ZERO_WORD}`, '4byte 0xa9059cbb',
  ]) {
    it(`rejects trailing arguments and unsupported options for cast ${command}`, async () => {
      assert.equal(await run(node, `cast ${command} latest`), 'Error: Unexpected argument: latest');
      assert.equal(await run(node, `cast ${command} --extra`), 'Error: Unknown option: --extra');
    });
  }

  it('prints the gas price in decimal like Foundry', async () => {
    for (const name of ['gas-price', 'gp']) {
      assert.equal(await run(node, `cast ${name}`), '1000000000', name);
    }
  });

  it('defaults cast age to the latest block', async () => {
    assert.match(await run(node, 'cast age'), /^\d+ seconds ago$/);
  });
});

describe('cast call', () => {
  it('does not change state', async () => {
    for (let i = 0; i < 2; i++) {
      assert.equal((await runJson(node, `cast call ${contracts.counter.address} "increment()" --from ${BOB}`)).data, word(1));
    }
    assert.equal(await run(node, `cast storage ${contracts.counter.address} 0`), ZERO_WORD);
    assert.equal(await run(node, `cast nonce ${BOB}`), '0');
  });

  it('keeps option values out of the function arguments', async () => {
    const from = await runJson(node, `cast call ${contracts.caller.address} "who()" --from ${BOB}`);
    assert.equal(from.data, padHex(BOB, { size: 32 }).toLowerCase());
    const value = await runJson(node, `cast call --from=${BOB} --value 5 ${contracts.value.address} "value()"`);
    assert.equal(value.data, word(5));
    const outOfGas = await runJson(node, `cast call ${contracts.caller.address} "who()" --gas-limit 10`);
    assert.equal(outOfGas.exceptionError.error, 'out of gas');
    const bool = await runJson(node, `cast call ${contracts.echo.address} "f(bool)" false`);
    assert.equal(bool.data.slice(10), word(0).slice(2));
  });

  it('reports mistakes instead of printing an empty object', async () => {
    assert.equal(await run(node, `cast call nothex "f()"`), 'Error: Invalid address: nothex');
    assert.equal(await run(node, `cast call ${contracts.echo.address} "f()" --form ${BOB}`), 'Error: Unknown option: --form');
    assert.equal(await run(node, `cast call ${contracts.echo.address} "f()" --value`), 'Error: Missing value for --value');
  });

  it('formats logs and access lists as hex', async () => {
    const { logs } = await runJson(node, `cast call ${contracts.logger.address} "log()"`);
    assert.deepEqual(logs, [{ address: contracts.logger.address, topics: [word(0xaa)], data: '0x' }]);
    const expected = [{ address: contracts.counter.address, storageKeys: [ZERO_WORD] }];
    const call = await runJson(node, `cast call ${contracts.counter.address} "increment()" --access-list`);
    assert.deepEqual(call.accessList, expected);
    const accessList = await runJson(node, `cast access-list ${contracts.counter.address} "increment()"`);
    assert.deepEqual(accessList.accessList, expected);
  });

  it('records a trace only when asked', async () => {
    await runJson(node, `cast call ${contracts.caller.address} "who()"`);
    assert.equal(rendered.trace, undefined);
    await runJson(node, `cast call ${contracts.caller.address} "who()" --trace`);
    assert.deepEqual(rendered.trace?.structLogs.map((log: any) => log.op), ['CALLER', 'PUSH0', 'MSTORE', 'PUSH1', 'PUSH0', 'RETURN']);
    assert.deepEqual(rendered.trace.structLogs.map((log: any) => log.gasCost), ['2', '2', '6', '3', '2', '0']);
    assert.equal(rendered.trace.gas, '15');
  });

  for (const command of [`call --impersonate-transaction ${BOB}`, 'access-list', `al --impersonate-transaction=${BOB}`]) {
    it(`traces ${command} without publishing changes`, async () => {
      const result = await runJson(node, `cast ${command} ${contracts.counter.address} "increment()" --trace`);
      assert.deepEqual(result.accessList, [{ address: contracts.counter.address, storageKeys: [ZERO_WORD] }]);
      assert.equal(result.trace, undefined);
      assert.equal(rendered.trace.failed, false);
      assert.equal(rendered.trace.returnValue, word(1));
      assert.equal(rendered.trace.structLogs.at(-1).op, 'RETURN');
      assert.equal(await run(node, `cast storage ${contracts.counter.address} 0`), ZERO_WORD);
      assert.equal(await run(node, `cast nonce ${BOB}`), '0');
    });
  }

  it('runs --impersonate-transaction without publishing it', async () => {
    const { receipt, accessList } = await runJson(node, `cast call ${contracts.counter.address} "increment()" --impersonate-transaction ${BOB}`);
    assert.equal(receipt.status, 1);
    assert.deepEqual(accessList, [{ address: contracts.counter.address, storageKeys: [ZERO_WORD] }]);
    assert.equal(await run(node, `cast storage ${contracts.counter.address} 0`), ZERO_WORD);
  });
});

describe('cast send', () => {
  it('publishes to networks other than mainnet', async () => {
    const result = await runJson(node, `cast send ${contracts.counter.address} "increment()"`);
    assert.equal(result.receipt.status, 1);
    assert.equal(result.returnValue, word(1));
    assert.equal(await run(node, `cast nonce ${ALICE}`), '1');
  });

  it('applies --from, --value and a gas price below the default priority fee', async () => {
    const recipient = padHex('0xbeef', { size: 20 });
    const transfer = await runJson(node, `cast send ${recipient} --value 5 --from ${BOB}`);
    assert.equal(transfer.receipt.status, 1);
    assert.equal(await run(node, `cast balance ${recipient}`), '5');
    assert.equal(await run(node, `cast nonce ${BOB}`), '1');

    const { amountSpent, totalGasSpent } = await runJson(node, `cast send ${contracts.caller.address} "who()" --gas-price 1000000000`);
    assert.equal(BigInt(amountSpent), BigInt(totalGasSpent) * 1_000_000_000n);
  });

  it('returns the requested access list and trace and leaves no listeners', async () => {
    const result = await runJson(node, `cast send ${contracts.counter.address} "increment()" --trace --access-list`);
    assert.deepEqual(result.accessList, [{ address: contracts.counter.address, storageKeys: [ZERO_WORD] }]);
    assert.equal(rendered.trace.structLogs.at(-1).op, 'RETURN');
    const { events } = (await node.getVm()).evm;
    assert.equal(events!.listenerCount('step'), 0);
    assert.equal(events!.listenerCount('afterMessage'), 0);
  });

  it('finds the receipt of a sent transaction by its hash', async () => {
    const command = `cast send ${contracts.logger.address} "log()" --gas-price 1000000000`;
    const sent = await runJson(node, `${command} --from ${BOB}`);
    const receipt = await runJson(node, `cast receipt ${sent.transactionHash}`);
    const { logsBloom, ...rest } = receipt;
    assert.equal(size(logsBloom), 256);
    assert.deepEqual(rest, {
      transactionHash: sent.transactionHash,
      from: BOB,
      to: getAddress(contracts.logger.address),
      contractAddress: null,
      status: '0x1',
      type: '0x2',
      gasUsed: numberToHex(BigInt(sent.totalGasSpent)),
      effectiveGasPrice: numberToHex(1_000_000_000),
      logs: [{ address: contracts.logger.address, topics: [word(0xaa)], data: '0x' }],
      // No block is mined, and the receipt must not pretend otherwise
      blockHash: null,
      blockNumber: null,
      transactionIndex: null,
    });
    assert.equal(await run(node, 'cast block-number'), '0');

    // The same transaction from another account, and the next one from this account, are different transactions
    const other = await runJson(node, command);
    const next = await runJson(node, `${command} --from ${BOB}`);
    assert.equal(new Set([sent, other, next].map(({ transactionHash }) => transactionHash)).size, 3);
    assert.equal((await runJson(node, `cast receipt ${other.transactionHash}`)).from, ALICE);
    assert.deepEqual(await runJson(node, `cast receipt 0x${sent.transactionHash.slice(2).toUpperCase()}`), receipt);
  });

  it('keeps receipts of reverted transactions, but only on the node that ran them', async () => {
    const { transactionHash } = await runJson(node, `cast send ${contracts.reverter.address} "f()"`);
    assert.equal((await runJson(node, `cast receipt ${transactionHash}`)).status, '0x0');
    const otherNode = await LazyTevm.createTevmNode({ common: await LazyTevm.getCommon('tevmDefault') });
    assert.equal(await run(otherNode, `cast receipt ${transactionHash}`), 'Error: Transaction receipt not found');
  });

  it('reports revert errors and invalid input', async () => {
    const reverted = await runJson(node, `cast send ${contracts.reverter.address} "f()"`);
    assert.equal(reverted.exceptionError.error, 'revert');
    assert.equal(await run(node, `cast send ${BOB} --value lots`).then((text) => text.startsWith('Error: ')), true);
  });
});

describe('forked networks', () => {
  const HEAD = 100;
  // The contracts have no code before this block, and the RPC has no state before PRUNED
  const DEPLOYED = 20;
  const PRUNED = 10;
  const txHash = `0x${'11'.repeat(32)}` as Hex;
  const requests: { method: string; params: any[] }[] = [];
  let logsError: { code: number; message: string } | undefined;
  let fork: TevmNode;

  const block = (number: number) => ({
    number: numberToHex(number),
    hash: numberToHex(number + 1, { size: 32 }),
    parentHash: numberToHex(number, { size: 32 }),
    nonce: '0x0000000000000000',
    sha3Uncles: '0x1dcc4de8dec75d7aab85b567b6ccd41ad312451b948a7413f0a142fd40d49347',
    logsBloom: `0x${'00'.repeat(256)}`,
    transactionsRoot: '0x56e81f171bcc55a6ff8345e692c0f86e5b48e01b996cadc001622fb5e363b421',
    stateRoot: numberToHex(number + 1000, { size: 32 }),
    receiptsRoot: '0x56e81f171bcc55a6ff8345e692c0f86e5b48e01b996cadc001622fb5e363b421',
    miner: `0x${'00'.repeat(20)}`,
    difficulty: '0x0',
    totalDifficulty: '0x0',
    extraData: '0x',
    size: '0x200',
    gasLimit: '0x1c9c380',
    gasUsed: '0x0',
    timestamp: numberToHex(0x66000000 + number),
    // BNB Smart Chain really has a base fee of zero
    baseFeePerGas: '0x0',
    mixHash: ZERO_WORD,
    withdrawalsRoot: '0x56e81f171bcc55a6ff8345e692c0f86e5b48e01b996cadc001622fb5e363b421',
    blobGasUsed: '0x0',
    excessBlobGas: '0x0',
    parentBeaconBlockRoot: ZERO_WORD,
    transactions: [],
    uncles: [],
    withdrawals: [],
  });

  // Remote balances, nonces and deployed storage slots return their block height.
  const respond = (method: string, params: any[]): unknown => {
    const at = (tag: string) => {
      if (tag?.startsWith('0x')) return Number(tag);
      // The chain has moved on since the fork
      return ['pending', 'safe', 'finalized'].includes(tag) ? HEAD + 1 : HEAD;
    };
    const stateAt = (tag: string) => {
      if (at(tag) < PRUNED) throw Object.assign(new Error('missing trie node'), { code: -32000 });
      return at(tag);
    };
    const code = (address: string, tag: string) =>
      (stateAt(tag) >= DEPLOYED && Object.values(contracts).find((contract) => contract.address === address.toLowerCase())?.code) || '0x';
    switch (method) {
      case 'eth_chainId': return numberToHex(123456);
      case 'eth_blockNumber': return numberToHex(HEAD);
      case 'eth_gasPrice': return numberToHex(2_000_000_000);
      // The chain has moved on since the fork
      case 'eth_getBlockByNumber': return at(params[0]) > HEAD + 1 ? null : block(at(params[0]));
      case 'eth_getBlockByHash': return block(Number(params[0]) - 1);
      case 'eth_getBalance': return numberToHex(stateAt(params[1]));
      case 'eth_getTransactionCount': return numberToHex(stateAt(params[1]));
      case 'eth_getCode': return code(params[0], params[1]);
      case 'eth_getStorageAt': return word(stateAt(params[2]) < DEPLOYED ? 0 : stateAt(params[2]));
      case 'eth_getProof':
        return {
          address: params[0],
          accountProof: [],
          balance: numberToHex(stateAt(params[2])),
          codeHash: keccak256(code(params[0], params[2])),
          nonce: numberToHex(stateAt(params[2])),
          storageHash: '0x56e81f171bcc55a6ff8345e692c0f86e5b48e01b996cadc001622fb5e363b421',
          storageProof: [],
        };
      case 'eth_getTransactionReceipt':
        return params[0] === txHash ? { transactionHash: txHash, status: '0x1', gasUsed: '0x5208' } : null;
      case 'eth_getLogs':
        if (logsError) throw Object.assign(new Error(logsError.message), logsError);
        return [];
      default: throw new Error(`Unsupported method: ${method}`);
    }
  };

  beforeEach(async () => {
    requests.length = 0;
    logsError = undefined;
    const transport = {
      request: async ({ method, params = [] }: { method: string; params?: any }) => {
        requests.push({ method, params });
        return respond(method, params);
      },
    };
    fork = await LazyTevm.createTevmNode({ fork: { transport: transport as any } });
    await fork.ready();
  });

  it('reads balances at the requested block', async () => {
    // Tevm prefunds the well-known dev accounts, so use another one
    const who = padHex('0xbeef', { size: 20 });
    assert.equal(await run(fork, `cast balance ${who}`), String(HEAD));
    assert.equal(await run(fork, `cast balance ${who} --block 40`), '40');
    assert.equal(await run(fork, `cast balance -B 0x28 ${who}`), '40');
    assert.equal(await run(fork, `cast balance ${who}`), String(HEAD));
  });

  it('reads nonces, code and storage at the requested block', async () => {
    const { address, code } = contracts.counter;
    assert.equal(await run(fork, `cast storage ${address} 0 --block 40`), word(40));
    for (const [command, latest, historical] of [
      [`nonce ${padHex('0xbeef', { size: 20 })}`, String(HEAD), '15'],
      // Tevm seeds development accounts locally on every fork, including historical forks.
      [`nonce ${ALICE}`, '0', '0'],
      [`code ${address}`, code, '0x'],
      [`storage ${address} 0`, word(HEAD), word(0)],
    ]) {
      assert.equal(await run(fork, `cast ${command}`), latest, command);
      assert.equal(await run(fork, `cast ${command} --block 15`), historical, command);
      assert.equal(await run(fork, `cast ${command} -B 0xf`), historical, command);
      assert.equal(await run(fork, `cast ${command} --block latest`), latest, command);
    }
    assert.equal(await run(fork, 'cast block-number'), String(HEAD));
  });

  it('keeps local transactions out of historical state', async () => {
    const who = padHex('0xbeef', { size: 20 });
    await runJson(fork, `cast send ${BOB} --from ${who}`);
    assert.equal(await run(fork, `cast nonce ${who}`), String(HEAD + 1));
    assert.equal(await run(fork, `cast nonce ${who} --block pending`), String(HEAD + 1));
    assert.equal(await run(fork, `cast nonce ${who} --block 15`), '15');
  });

  it('reports historical state the RPC no longer has instead of an empty account', async () => {
    const { address } = contracts.counter;
    for (const command of [`nonce ${address}`, `code ${address}`, `storage ${address} 0`]) {
      assert.match(await run(fork, `cast ${command} --block 5`), /^Error: .*missing trie node/s, command);
    }
  });

  it('explains that a block is newer than the fork', { timeout: 30_000 }, async () => {
    const { address } = contracts.blockNumber;
    const newer = [String(HEAD + 1), numberToHex(HEAD + 1), String(HEAD + 500), numberToHex(HEAD + 2, { size: 32 })];
    for (const tag of newer) {
      for (const command of [`block ${tag}`, `balance ${BOB} --block ${tag}`, `call ${address} --block ${tag}`, `logs --to-block ${tag}`]) {
        assert.equal(
          await run(fork, `cast ${command}`),
          `Error: Block ${tag} is newer than the forked block ${HEAD}. Reload the page to fork from the latest block.`,
          command,
        );
      }
    }
    assert.equal(await run(fork, 'cast block-number'), String(HEAD));
    // Older blocks are still found by hash
    assert.equal((await runJson(fork, `cast block ${numberToHex(41, { size: 32 })}`)).header.number, '0x28');
  });

  it('prints the gas price of the RPC in decimal', async () => {
    assert.equal(await run(fork, 'cast gas-price'), '2000000000');
  });

  it('finds receipts of local transactions before asking the RPC', async () => {
    const { transactionHash } = await runJson(fork, `cast send ${contracts.logger.address} "log()"`);
    requests.length = 0;
    const receipt = await runJson(fork, `cast receipt ${transactionHash}`);
    assert.equal(receipt.logs.length, 1);
    assert.equal(receipt.blockNumber, null);
    assert.deepEqual(requests, []);
  });

  it('reads ERC-20 balances', async () => {
    // Stands in for balanceOf by returning the block number
    const token = contracts.blockNumber.address;
    assert.equal(await run(fork, `cast balance ${BOB} --erc20 ${token}`), String(HEAD));
    assert.equal(await run(fork, `cast balance ${BOB} --erc20 ${token} --block 40`), '40');
    assert.match(await run(fork, `cast balance ${BOB} --erc20 ${ALICE}`), /did not return a balance/);
  });

  it('calls and sends in the context of the head block or the requested block', async () => {
    const target = `${contracts.blockNumber.address} "number()"`;
    assert.equal((await runJson(fork, `cast call ${target}`)).data, word(HEAD));
    assert.equal((await runJson(fork, `cast call ${target} --block 40`)).data, word(40));
    assert.equal((await runJson(fork, `cast send ${target}`)).returnValue, word(HEAD));
  });

  it('keeps the head at the forked block after looking up a newer one', async () => {
    for (const command of ['block pending', 'age safe', 'base-fee finalized']) {
      assert.doesNotMatch(await run(fork, `cast ${command}`), /^Error/, command);
      assert.equal(await run(fork, 'cast block-number'), String(HEAD), command);
    }
    const target = `${contracts.blockNumber.address} "number()"`;
    assert.equal((await runJson(fork, `cast call ${target} --block finalized`)).data, word(HEAD + 1));
    assert.equal((await runJson(fork, `cast call ${target}`)).data, word(HEAD));
    assert.equal((await runJson(fork, `cast send ${target}`)).returnValue, word(HEAD));
  });

  it('reads the pending state from the local head', async () => {
    const who = padHex('0xbeef', { size: 20 });
    await runJson(fork, `cast send ${who} --value 5`);
    assert.equal(await run(fork, `cast balance ${who} --block pending`), String(HEAD + 5));
    assert.equal(await run(fork, 'cast block-number'), String(HEAD));
  });

  it('prints a base fee of zero', async () => {
    assert.equal(await run(fork, 'cast base-fee'), '0');
  });

  it('fetches receipts from before the fork', async () => {
    assert.equal((await runJson(fork, `cast receipt ${txHash}`)).gasUsed, '0x5208');
    assert.equal(await run(fork, `cast receipt ${ZERO_WORD}`), 'Error: Transaction receipt not found');
    assert.equal(await run(fork, 'cast receipt 0x12'), 'Error: Usage: cast receipt <TX_HASH>');
  });

  it('filters logs by event signature, indexed arguments and decimal block numbers', async () => {
    const topic0 = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
    const bob = padHex(BOB, { size: 32 }).toLowerCase();
    const filterFor = async (args: string) => {
      requests.length = 0;
      assert.deepEqual(await runJson(fork, `cast logs ${args}`), [], args);
      return requests.find(({ method }) => method === 'eth_getLogs')!.params[0];
    };

    const filter = await filterFor(`"Transfer(address,address,uint256)" "" ${BOB} --from-block 10 --to-block 20 --address ${ALICE}`);
    assert.deepEqual(filter.topics, [topic0, null, bob]);
    assert.equal(filter.fromBlock, numberToHex(10));
    assert.equal(filter.toBlock, numberToHex(20));
    assert.equal(filter.address.toLowerCase(), ALICE.toLowerCase());

    const named = await filterFor(`"Transfer(address indexed from, address indexed to, uint256 value)" ${BOB}`);
    assert.deepEqual(named.topics, [topic0, bob]);
    assert.equal(named.fromBlock, numberToHex(HEAD));
    // Raw topics are positional too
    assert.deepEqual((await filterFor(`${topic0} ${bob}`)).topics, [topic0, bob]);
    assert.match(await run(fork, 'cast logs 0x12'), /^Error: Invalid topic: 0x12/);
  });

  it('shows the message of an RPC error', async () => {
    logsError = { code: -32005, message: 'query returned more than 10000 results' };
    assert.match(await run(fork, 'cast logs --from-block 1'), /query returned more than 10000 results/);
  });
});

describe('trace text view', () => {
  it('bounds padding across return instructions and labels partial output explicitly', () => {
    const row = { op: 'RETURN', depth: 0, stack: ['0x10001', '0x0'], memory: '0xab' };
    const text = (Html.prototype as any).createTraceTextView({
      gas: '0',
      structLogs: [{ ...row, stack: ['0x0', '0x0'] }, row, { ...row, op: 'REVERT' }],
    });
    assert.match(text, /\[Return\] 0x\n/);
    assert.ok(text.includes('0xab' + '00'.repeat(65535) + '… [truncated, showing 65536 of 65537 bytes]'));
    assert.match(text, /\[Reverted\] 0x… \[truncated, showing 0 of 65537 bytes\]/);
  });

  it('uses opcode costs across call depths and includes the final opcode in total gas', () => {
    const memory = `0x${word(1).slice(2)}${word(2).slice(2)}`;
    const text = (Html.prototype as any).createTraceTextView({
      gas: '23',
      structLogs: [
        // The first callee has no code, so no RETURN step follows it
        { op: 'CALL', depth: 0, gas: '100', gasCost: '8', stack: ['0x0', '0xaaaa', '0x64'], memory: '0x' },
        { op: 'STATICCALL', depth: 0, gas: '92', gasCost: '12', stack: ['0x0', '0xbbbb', '0x5'], memory: '0x' },
        { op: 'RETURN', depth: 1, gas: '5', gasCost: '0', stack: ['0x20', '0x20'], memory },
        { op: 'REVERT', depth: 0, gas: '80', gasCost: '3', stack: ['0x4', '0x40'], memory },
      ],
    });
    assert.equal(text, [
      'Traces:',
      '[8] CALL 0xaaaa',
      '[12] STATICCALL 0xbbbb',
      `    └─ ← [Return] ${word(2)}`,
      '  └─ ← [Reverted] 0x00000000',
      '',
      'Gas used: 23',
    ].join('\n'));
  });
});
