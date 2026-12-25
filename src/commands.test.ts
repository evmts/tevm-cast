import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { TevmNode } from 'tevm';
import { createAddress } from 'tevm/address';
import { encodeAbiParameters, hexToBytes, keccak256, numberToHex, padHex, stringToBytes, type Hex } from 'viem';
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

  it('rejects options it would otherwise ignore', async () => {
    for (const command of [`nonce ${BOB}`, `code ${BOB}`, `storage ${BOB} 0`, 'age latest', 'base-fee latest']) {
      assert.equal(await run(node, `cast ${command} --block 1`), 'Error: Unknown option: --block', command);
      assert.equal(await run(node, `cast ${command} -B 1`), 'Error: Unexpected argument: -B', command);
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
  });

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

  it('reports revert errors and invalid input', async () => {
    const reverted = await runJson(node, `cast send ${contracts.reverter.address} "f()"`);
    assert.equal(reverted.exceptionError.error, 'revert');
    assert.equal(await run(node, `cast send ${BOB} --value lots`).then((text) => text.startsWith('Error: ')), true);
  });
});

describe('forked networks', () => {
  const HEAD = 100;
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

  // Every balance equals the block number it was read at
  const respond = (method: string, params: any[]): unknown => {
    const at = (tag: string) => {
      if (tag?.startsWith('0x')) return Number(tag);
      // The chain has moved on since the fork
      return ['pending', 'safe', 'finalized'].includes(tag) ? HEAD + 1 : HEAD;
    };
    const code = (address: string) =>
      Object.values(contracts).find((contract) => contract.address === address.toLowerCase())?.code ?? '0x';
    switch (method) {
      case 'eth_chainId': return numberToHex(123456);
      case 'eth_blockNumber': return numberToHex(HEAD);
      case 'eth_getBlockByNumber': return block(at(params[0]));
      case 'eth_getBalance': return numberToHex(at(params[1]));
      case 'eth_getTransactionCount': return '0x0';
      case 'eth_getCode': return code(params[0]);
      case 'eth_getStorageAt': return ZERO_WORD;
      case 'eth_getProof':
        return {
          address: params[0],
          accountProof: [],
          balance: numberToHex(at(params[2])),
          codeHash: keccak256(code(params[0])),
          nonce: '0x0',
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
  it('shows returned data and nests by call depth', () => {
    const memory = `0x${word(1).slice(2)}${word(2).slice(2)}`;
    const text = (Html.prototype as any).createTraceTextView([
      // The first callee has no code, so no RETURN step follows it
      { op: 'CALL', depth: 0, gas: '100', stack: ['0x0', '0xaaaa', '0x64'], memory: '0x' },
      { op: 'STATICCALL', depth: 0, gas: '90', stack: ['0x0', '0xbbbb', '0x64'], memory: '0x' },
      { op: 'RETURN', depth: 1, gas: '50', stack: ['0x20', '0x20'], memory },
      { op: 'REVERT', depth: 0, gas: '40', stack: ['0x4', '0x40'], memory },
    ]);
    assert.equal(text, [
      'Traces:',
      '[0] CALL 0xaaaa',
      '[0] STATICCALL 0xbbbb',
      `    └─ ← [Return] ${word(2)}`,
      '  └─ ← [Reverted] 0x00000000',
      '',
      'Gas used: 60',
    ].join('\n'));
  });
});
