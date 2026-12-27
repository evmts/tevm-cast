import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createAddress } from 'tevm/address';
import { hexToBytes, numberToHex, padHex, type Hex } from 'viem';
import { CommandRunner } from './CommandRunner';
import type { Html } from './Html';
import { LazyTevm } from './LazyTevm';
import type { Trace } from './execution';

const ALICE = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
const BOB = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const account = (id: Hex) => padHex(id, { size: 20 });
const target = account('0x1234');
const receiver = account('0x5678');
const word = (n: number | bigint) => numberToHex(n, { size: 32 });

// Runtime code only. The tests set up their own in-memory accounts, then interact
// with them solely through the commands a user would enter in the browser.
const echo = '0x365f5f37365ff3'; // return calldata
const put = '0x6024356004355500'; // storage[arg0] = arg1
const revertWrite = '0x602a5f5560aa5f5fa160115f5260205ffd'; // write, log, revert with word 17
const logData = '0x6004355f526002600160205fa200'; // LOG2(1, 2) with arg0 as data
const returnTop = (ops: string): Hex => `0x${ops}5f5260205ff3`;

async function session(code?: Hex, child?: Hex) {
  const node = await LazyTevm.createTevmNode({ common: await LazyTevm.getCommon('tevmDefault') });
  await node.ready();
  const vm = await node.getVm();
  if (code) await vm.stateManager.putCode(createAddress(target), hexToBytes(code));
  if (child) await vm.stateManager.putCode(createAddress(receiver), hexToBytes(child));
  const history: Array<{ content: string; trace?: Trace }> = [];
  let loads = 0;
  const runner = new CommandRunner({
    renderCommandLoading() {
      loads++;
    },
    renderCommandResult(content: string, trace?: Trace) {
      history.push({ content, trace });
    },
  } as unknown as Html);

  const run = async (command: string) => {
    const before = history.length;
    await runner.runCommand(node, `cast ${command}`);
    assert.equal(history.length, before + 1, command);
    return history[before]!.content;
  };
  const json = async (command: string) => {
    const output = await run(command);
    assert.match(output, /^[{[]/, command + ' => ' + output);
    return JSON.parse(output);
  };
  const send = (args = '') => json(`send ${target} ${args}`);
  const call = (args = '') => json(`call ${target} ${args}`);
  const receipt = (hash: string) => json(`receipt ${hash}`);
  const slot = (index: string | number) => run(`storage ${target} ${index}`);
  const trace = () => {
    const value = history.at(-1)?.trace;
    assert.ok(value);
    return value;
  };
  return { run, json, send, call, receipt, slot, history, trace, loads: () => loads };
}

describe('local command sessions: state and receipts', () => {
  it('keeps two independent storage slots across successive transactions', async () => {
    const s = await session(put);
    await s.send('put(uint256,uint256) 3 255');
    await s.send('put(uint256,uint256) 4 256');
    assert.equal(await s.slot(3), word(255));
    assert.equal(await s.slot(4), word(256));
  });

  it('observes an overwrite through a pending state query without changing the block height', async () => {
    const s = await session(put);
    await s.send('put(uint256,uint256) 9 1');
    await s.send('put(uint256,uint256) 9 2');
    assert.equal(await s.run(`st -B pending ${target} 9`), word(2));
    assert.equal(await s.run('bn'), '0');
  });

  it('clearing a populated slot restores a full zero word', async () => {
    const s = await session(put);
    await s.send('put(uint256,uint256) 1 8');
    assert.equal(await s.slot(1), word(8));
    await s.send('put(uint256,uint256) 1 0');
    assert.equal(await s.slot(1), word(0));
  });

  it('uses all 256 bits of a storage key and preserves leading zeros in its value', async () => {
    const s = await session(put);
    const index = (1n << 255n) + 17n;
    await s.send(`put(uint256,uint256) ${index} 0x000b`);
    assert.equal(await s.slot(word(index)), word(11));
    assert.equal(await s.slot(17), word(0));
  });

  it('a simulated overwrite leaves the previously committed value in place', async () => {
    const s = await session(put);
    await s.send('put(uint256,uint256) 2 41');
    const preview = await s.call('put(uint256,uint256) 2 99 --access-list');
    assert.deepEqual(preview.accessList, [{ address: target, storageKeys: [word(2)] }]);
    assert.equal(await s.slot(2), word(41));
  });

  it('a receipt remains queryable after another transaction changes the same slot', async () => {
    const s = await session(put);
    const first = await s.send('put(uint256,uint256) 1 1');
    const original = await s.receipt(first.transactionHash);
    const second = await s.send('put(uint256,uint256) 1 2');
    assert.notEqual(first.transactionHash, second.transactionHash);
    assert.deepEqual(await s.receipt(first.transactionHash), original);
    assert.equal(await s.slot(1), word(2));
  });

  it('reads a committed storage value back through a subsequent SLOAD call', async () => {
    // Return the previous value and replace it with the argument.
    const s = await session('0x5f546004355f555f5260205ff3');
    assert.equal((await s.send('swap(uint256) 33')).returnValue, word(0));
    assert.equal((await s.call('swap(uint256) 7')).data, word(33));
    assert.equal((await s.send('swap(uint256) 11')).returnValue, word(33));
    assert.equal(await s.slot(0), word(11));
  });

  it('preserves executable code after a storage mutation', async () => {
    const s = await session(put);
    await s.send('put(uint256,uint256) 0 0x1234');
    assert.equal(await s.run(`code ${target} --block pending`), put);
    assert.equal(await s.slot(0), word(0x1234));
  });

  it('a fresh local node sees neither storage nor runtime code from another session', async () => {
    const a = await session(put);
    await a.send('put(uint256,uint256) 1 9');
    const b = await session();
    assert.equal(await b.run(`code ${target}`), '0x');
    assert.equal(await b.run(`nonce ${ALICE}`), '0');
    assert.equal(await a.slot(1), word(9));
  });

  it('adds transfers from different senders to one receiver without sharing nonces', async () => {
    const s = await session();
    await s.send('--value 0x2a');
    await s.send(`-f ${BOB} --value 7`);
    await s.send('--value 1');
    assert.equal(await s.run(`balance ${target}`), '50');
    assert.equal(await s.run(`nonce ${ALICE}`), '2');
    assert.equal(await s.run(`nonce ${BOB}`), '1');
  });

  it('round-trips a transfer amount beyond the safe integer range', async () => {
    const s = await session();
    const amount = (1n << 54n) + 1n;
    await s.send(`--value=${amount}`);
    assert.equal(await s.run(`balance -B pending ${target}`), amount.toString());
  });

  it('a payable contract sees the same wei amount that the balance command reads', async () => {
    const s = await session(returnTop('34'));
    const sent = await s.send('deposit() --value 123');
    assert.equal(sent.returnValue, word(123));
    assert.equal(await s.run(`balance ${target}`), '123');
  });

  it('a value preview includes the temporary transfer in SELFBALANCE only during the call', async () => {
    const s = await session(returnTop('47'));
    await s.send('--value 17');
    assert.equal((await s.call(`--from ${BOB} --value 5`)).data, word(22));
    assert.equal((await s.call()).data, word(17));
    assert.equal(await s.run(`balance ${target}`), '17');
  });

  it('the effective sender choice reaches CALLER, the receipt and the nonce query', async () => {
    const s = await session(returnTop('33'));
    const result = await s.send(`who() --from=${ALICE} -f ${BOB}`);
    assert.equal(result.returnValue, padHex(BOB, { size: 32 }).toLowerCase());
    assert.equal((await s.receipt(result.transactionHash)).from, BOB);
    assert.equal(await s.run(`nonce ${ALICE}`), '0');
  });

  it('computing the next address tracks only committed sender nonces', async () => {
    const s = await session();
    const initial = await s.run(`compute-address ${ALICE} 0`);
    const next = await s.run(`compute-address ${ALICE} --nonce=1`);
    assert.notEqual(initial, next);
    await s.call(`--impersonate-transaction ${ALICE}`);
    assert.equal(await s.run(`compute-address ${ALICE}`), initial);
    await s.send();
    assert.equal(await s.run(`compute-address ${ALICE}`), next);
  });

  it('an absent account starts with the same deployment address as nonce zero', async () => {
    const s = await session();
    assert.equal(await s.run(`nonce ${receiver}`), '0');
    const explicit = await s.run(`compute-address ${receiver} 0`);
    assert.match(explicit, /^0x[0-9a-fA-F]{40}$/);
    assert.equal(await s.run(`compute-address ${receiver}`), explicit);
  });

  it('a plain transfer burns only intrinsic gas and has an empty log bloom', async () => {
    const s = await session();
    const sent = await s.send('--value 1');
    const receipt = await s.receipt(sent.transactionHash);
    assert.equal(sent.totalGasSpent, '21000');
    assert.equal(sent.executionGasUsed, '0');
    assert.equal(receipt.gasUsed, '0x5208');
    assert.equal(receipt.logsBloom, '0x' + '00'.repeat(256));
    assert.deepEqual(receipt.logs, []);
  });

  it('the default gas price paid by a transaction includes the current base fee and tip', async () => {
    const s = await session();
    const base = BigInt(await s.run('base-fee'));
    const sent = await s.send();
    const receipt = await s.receipt(sent.transactionHash);
    assert.equal(BigInt(receipt.effectiveGasPrice), base + 2_000_000_000n);
    assert.equal(BigInt(sent.amountSpent), BigInt(sent.totalGasSpent) * BigInt(receipt.effectiveGasPrice));
  });

  it('a high max fee does not make the effective tip exceed its cap', async () => {
    const s = await session(returnTop('3a'));
    const sent = await s.send('--gas-price 9000000000');
    const receipt = await s.receipt(sent.transactionHash);
    const base = BigInt(await s.run('base-fee'));
    assert.equal(BigInt(receipt.effectiveGasPrice), base + 2_000_000_000n);
    assert.equal(BigInt(sent.returnValue), BigInt(receipt.effectiveGasPrice));
  });

  it('a failed receipt lookup does not invalidate previously recorded receipts', async () => {
    const s = await session();
    const sent = await s.send();
    assert.equal(await s.run(`receipt ${word(0)}`), 'Error: Transaction receipt not found');
    assert.equal((await s.receipt(sent.transactionHash)).transactionHash, sent.transactionHash);
  });
});

describe('execution results, rollback and diagnostics', () => {
  it('a reverted send rolls back its storage and value transfer but consumes a nonce', async () => {
    const s = await session(revertWrite);
    const sent = await s.send('--value 13');
    assert.equal(sent.receipt.status, 0);
    assert.equal(await s.slot(0), word(0));
    assert.equal(await s.run(`balance ${target}`), '0');
    assert.equal(await s.run(`nonce ${ALICE}`), '1');
  });

  it('logs emitted before REVERT are absent from both views of the transaction receipt', async () => {
    const s = await session(revertWrite);
    const sent = await s.send();
    const receipt = await s.receipt(sent.transactionHash);
    assert.deepEqual(sent.receipt.logs, []);
    assert.deepEqual(receipt.logs, []);
    assert.equal(receipt.logsBloom, '0x' + '00'.repeat(256));
  });

  it('call and send preserve the revert payload for a subsequent ABI decode', async () => {
    const s = await session(revertWrite);
    const preview = await s.call('write()');
    const sent = await s.send('write()');
    assert.equal(preview.exceptionError.error, 'revert');
    assert.equal(preview.data, sent.returnValue);
    assert.equal(await s.run(`abi-decode result()(uint256) ${sent.returnValue}`), '17');
  });

  it('a traced failure marks the terminal opcode and leaves prior operations unmarked', async () => {
    const s = await session(revertWrite);
    const output = await s.call('--trace');
    const trace = s.trace();
    assert.equal(trace.failed, true);
    assert.equal(trace.returnValue, output.data);
    assert.equal(trace.structLogs.at(-1)?.op, 'REVERT');
    assert.ok(trace.structLogs.at(-1)?.error);
    assert.equal(trace.structLogs.filter((step) => step.error).length, 1);
  });

  it('an impersonated failure reports a failed receipt without consuming the chosen sender nonce', async () => {
    const s = await session(revertWrite);
    const result = await s.call(`--impersonate-transaction ${BOB} --trace`);
    assert.equal(result.receipt.status, 0);
    assert.equal(s.trace().failed, true);
    assert.equal(s.trace().returnValue, word(17));
    assert.equal(s.trace().structLogs.at(-1)?.op, 'REVERT');
    assert.equal(await s.run(`nonce ${BOB}`), '0');
    assert.equal(await s.slot(0), word(0));
  });

  it('a transaction that exhausts its execution allowance records the entire gas limit', async () => {
    const s = await session(put);
    const sent = await s.send('put(uint256,uint256) 1 9 --gas-limit 23000');
    assert.equal(sent.exceptionError.error, 'out of gas');
    assert.equal((await s.receipt(sent.transactionHash)).gasUsed, numberToHex(23000));
    assert.equal(await s.slot(1), word(0));
  });

  it('an invalid transaction value does not consume a nonce or prevent resubmission', async () => {
    const s = await session();
    assert.match(await s.run(`send ${target} --value invalid`), /^Error:/);
    assert.equal(await s.run(`nonce ${ALICE}`), '0');
    assert.equal((await s.send('--value 1')).receipt.status, 1);
    assert.equal(await s.run(`nonce ${ALICE}`), '1');
  });

  it('a rejected argument list cannot commit the default value of a missing storage operand', async () => {
    const s = await session(put);
    await s.send('put(uint256,uint256) 2 123');
    assert.match(await s.run(`send ${target} put(uint256,uint256) 2`), /Expected 2 arguments, but got 1/);
    assert.equal(await s.slot(2), word(123));
    assert.equal(await s.run(`nonce ${ALICE}`), '1');
  });

  it('a logged word and ordered topics agree across call, send and receipt', async () => {
    const s = await session(logData);
    const args = 'emitValue(uint256) 65537';
    const expected = [{ address: target, topics: [word(1), word(2)], data: word(65537) }];
    assert.deepEqual((await s.call(args)).logs, expected);
    const sent = await s.send(args);
    assert.deepEqual(sent.logs, expected);
    assert.deepEqual(sent.receipt.logs, expected);
    assert.deepEqual((await s.receipt(sent.transactionHash)).logs, expected);
  });

  it('distinct logs keep emission order and anonymous log data', async () => {
    const s = await session('0x605a5f5360015fa060aa5f5fa100');
    const sent = await s.send();
    assert.deepEqual((await s.receipt(sent.transactionHash)).logs, [
      { address: target, topics: [], data: '0x5a' },
      { address: target, topics: [word(170)], data: '0x' },
    ]);
  });

  it('a local receipt exposes unmined events without inserting them into a block search', async () => {
    const s = await session(logData);
    const sent = await s.send('emitValue(uint256) 3');
    assert.equal((await s.receipt(sent.transactionHash)).logs.length, 1);
    assert.deepEqual(await s.json(`logs --address ${target}`), []);
  });

  it('the access-list command deduplicates repeated reads while keeping separate storage keys', async () => {
    const s = await session('0x60015450600254506001545000');
    const result = await s.json(`al ${target}`);
    assert.deepEqual(result.accessList, [{ address: target, storageKeys: [word(1), word(2)] }]);
    assert.deepEqual(Object.keys(result).sort(), ['accessList', 'executionGasUsed']);
  });

  it('access-list estimation exposes a revert without committing any journaled writes', async () => {
    const s = await session(revertWrite);
    const result = await s.json(`access-list ${target} --trace`);
    assert.equal(result.exceptionError.error, 'revert');
    assert.equal(s.trace().failed, true);
    assert.equal(s.trace().structLogs.at(-1)?.op, 'REVERT');
    assert.ok(BigInt(result.executionGasUsed) > 0n);
    assert.equal(await s.slot(0), word(0));
  });

  it('impersonated access-list reports the revert and execution gas with or without tracing', async () => {
    const s = await session(revertWrite);
    const command = `access-list ${target} --impersonate-transaction ${BOB}`;
    const result = await s.json(command);
    assert.equal(result.exceptionError?.error, 'revert');
    assert.ok(BigInt(result.executionGasUsed) > 0n);
    assert.equal('receipt' in result, false);
    assert.equal(s.history.at(-1)?.trace, undefined);
    assert.deepEqual(await s.json(`${command} --trace`), result);
    assert.equal(s.trace().failed, true);
    assert.equal(s.trace().gas, result.executionGasUsed);
    assert.equal(await s.run(`nonce ${BOB}`), '0');
    assert.equal(await s.slot(0), word(0));
  });

  it('impersonated access-list reports gas on success without exposing a receipt', async () => {
    const s = await session(put);
    const result = await s.json(`al ${target} put(uint256,uint256) 1 7 --impersonate-transaction ${BOB}`);
    assert.deepEqual(Object.keys(result).sort(), ['accessList', 'executionGasUsed']);
    assert.ok(BigInt(result.executionGasUsed) > 0n);
    assert.deepEqual(result.accessList, [{ address: target, storageKeys: [word(1)] }]);
    assert.equal(await s.slot(1), word(0));
    assert.equal(await s.run(`nonce ${BOB}`), '0');
  });

  it('access-list estimation follows dynamic calldata instead of reusing the previous slot', async () => {
    const s = await session(put);
    await s.json(`access-list ${target} put(uint256,uint256) 1 7`);
    const second = await s.json(`access-list ${target} put(uint256,uint256) 2 7`);
    assert.deepEqual(second.accessList, [{ address: target, storageKeys: [word(2)] }]);
    assert.equal(await s.slot(1), word(0));
    assert.equal(await s.slot(2), word(0));
  });

  it('the trace panel receives stack and memory snapshots separately from command JSON', async () => {
    const s = await session(returnTop('602a'));
    const result = await s.call('--trace');
    const trace = s.trace();
    assert.equal('trace' in result, false);
    assert.equal(trace.returnValue, word(42));
    const store = trace.structLogs.find((step) => step.op === 'MSTORE');
    assert.deepEqual(store?.stack, ['0x2a', '0x0']);
    assert.equal(store?.memory, '0x');
    assert.equal(trace.structLogs.at(-1)?.memory, word(42));
  });

  it('a trace accounts for PUSH immediate bytes in program counters', async () => {
    const s = await session(returnTop('611234'));
    await s.call('--trace');
    assert.deepEqual(
      s.trace().structLogs.map((step) => step.pc),
      [0, 3, 4, 5, 7, 8],
    );
  });

  it('a successful transaction trace excludes the intrinsic transaction charge', async () => {
    const s = await session(returnTop('602a'));
    const sent = await s.send('--trace');
    assert.equal(s.trace().gas, sent.executionGasUsed);
    assert.equal(BigInt(sent.totalGasSpent) - BigInt(s.trace().gas), 21000n);
    assert.equal(s.trace().returnValue, sent.returnValue);
    assert.equal(s.trace().failed, false);
  });

  it('a call to an empty account yields a successful empty trace', async () => {
    const s = await session();
    const result = await s.call('--trace');
    assert.equal(result.data, '0x');
    assert.deepEqual(s.trace(), { failed: false, gas: '0', returnValue: '0x', structLogs: [] });
  });

  it('a later result cannot overwrite a prior trace or inherit its panel data', async () => {
    const s = await session(echo);
    const first = await s.call('f(uint256) 1 --trace');
    const trace = s.trace();
    const second = await s.call('f(uint256) 2');
    assert.notEqual(first.data, second.data);
    assert.equal(s.history.at(-1)?.trace, undefined);
    assert.equal(trace.returnValue, first.data);
  });

  it('a simulated transaction exposes its formatted event but no published transaction hash', async () => {
    const s = await session(logData);
    const preview = await s.call(`emitValue(uint256) 8 --impersonate-transaction ${ALICE}`);
    assert.equal('transactionHash' in preview, false);
    assert.equal(preview.receipt.logs[0].data, word(8));
    assert.equal(await s.run(`nonce ${ALICE}`), '0');
  });
});

describe('block context and account queries', () => {
  it('the CHAINID opcode agrees with the selected local chain', async () => {
    const s = await session(returnTop('46'));
    const id = await s.run('chain-id');
    assert.equal((await s.call()).data, word(BigInt(id)));
    assert.equal((await s.send()).returnValue, word(BigInt(id)));
  });

  it('a call executes against the same timestamp reported in block JSON', async () => {
    const s = await session(returnTop('42'));
    const { header } = await s.json('block');
    assert.equal(BigInt((await s.call()).data), BigInt(header.timestamp));
  });

  it('GASLIMIT reports the block allowance even for a call with its own gas ceiling', async () => {
    const s = await session(returnTop('45'));
    const { header } = await s.json('block latest');
    assert.equal(BigInt((await s.call('--gas-limit 100000')).data), BigInt(header.gasLimit));
  });

  it('BASEFEE is independent of the simulated transaction gas price', async () => {
    const s = await session(returnTop('48'));
    const base = BigInt(await s.run('base-fee latest'));
    assert.equal((await s.call('--gas-price 101')).data, word(base));
  });

  it('GASPRICE reflects the supplied hexadecimal call option', async () => {
    const s = await session(returnTop('3a'));
    assert.equal((await s.call('--gas-price=0x1234')).data, word(0x1234));
    assert.equal(await s.run('gas-price'), '1000000000');
  });

  it('ORIGIN follows the requested call sender independently of the target', async () => {
    const s = await session(returnTop('32'));
    const output = await s.call(`--from ${BOB}`);
    assert.equal(await s.run(`abi-decode who()(address) ${output.data}`), BOB);
  });

  it('a local send does not invent a new block or add to the canonical transaction list', async () => {
    const s = await session();
    const before = await s.json('block');
    await s.send('--value 1');
    const after = await s.json('block latest');
    assert.deepEqual(after, before);
    assert.deepEqual(after.transactions, []);
    assert.equal(await s.run(`balance ${target}`), '1');
  });

  it('a block lookup failure leaves the current head and subsequent calls intact', async () => {
    const s = await session(returnTop('43'));
    const height = await s.run('block-number');
    assert.match(await s.run('block 123'), /^Error:/);
    assert.equal(await s.run('block-number'), height);
    assert.equal((await s.call()).data, word(BigInt(height)));
  });

  it('a failed historical call does not run against current storage as a fallback', async () => {
    const s = await session(put);
    await s.send('put(uint256,uint256) 7 5');
    assert.match(await s.run(`call ${target} put(uint256,uint256) 7 8 --block 99`), /^Error:/);
    assert.equal(await s.slot(7), word(5));
  });

  it('the token balance command passes the queried owner as the first ABI word', async () => {
    const s = await session(returnTop('600435'));
    const value = await s.run(`balance ${BOB} --erc20 ${target}`);
    assert.equal(value, BigInt(BOB).toString());
  });

  it('an ERC-20 lookup sends the balanceOf selector and never treats the owner as a caller', async () => {
    const s = await session(returnTop('5f3560e01c'));
    assert.equal(await s.run(`b --erc20=${target} ${ALICE}`), BigInt('0x70a08231').toString());
  });

  it('a token balance uses the first return word and ignores trailing metadata', async () => {
    const s = await session('0x602a5f5260ff60205260405ff3');
    assert.equal(await s.run(`balance ${BOB} --erc20 ${target}`), '42');
  });

  it('a short token return cannot masquerade as a small balance', async () => {
    const s = await session('0x60015f5360015ff3');
    assert.equal((await s.call()).data, '0x01');
    assert.match(await s.run(`balance ${BOB} --erc20 ${target}`), /did not return a balance/);
  });

  it('a token revert carrying a full word is not decoded as a successful balance', async () => {
    const s = await session(revertWrite);
    assert.match(await s.run(`balance ${BOB} --erc20 ${target}`), /did not return a balance/);
    assert.equal(await s.slot(0), word(0));
  });

  it('a balanceOf implementation that writes storage still executes as a simulation', async () => {
    const s = await session('0x60015f5560ff5f5260205ff3');
    assert.equal(await s.run(`balance ${BOB} --erc20 ${target}`), '255');
    assert.equal(await s.slot(0), word(0));
  });

  it('token and native balances can be read independently for the same account', async () => {
    const s = await session(returnTop('602a'));
    await s.json(`send ${receiver} --value 7`);
    assert.equal(await s.run(`balance ${receiver} --erc20 ${target}`), '42');
    assert.equal(await s.run(`balance ${receiver}`), '7');
  });
});

describe('ABI values across command boundaries', () => {
  it('decodes a named tuple array from calldata returned by the EVM', async () => {
    const s = await session(echo);
    const sig = '"store((uint256 id,bool ok)[] rows)"';
    const result = await s.call(`${sig} '[(7,true),(11,false)]'`);
    assert.equal(await s.run(`abi-decode --input ${sig} ${result.data}`), '[(7, true), (11, false)]');
  });

  it('nested dynamic offsets survive a send and a subsequent input decode', async () => {
    const s = await session(echo);
    const sig = 'batch(uint256[][],bytes)';
    const sent = await s.send(`${sig} '[[1,2],[],[3]]' 0x00ff`);
    assert.equal(await s.run(`abi-decode ${sig} ${sent.returnValue} -i`), '[[1, 2], [], [3]]\n0x00ff');
  });

  it('addresses returned as nested tuple fields recover their checksums', async () => {
    const s = await session(echo);
    const sig = 'owners((address,address))';
    const encoded = await s.call(`${sig} (${ALICE.toLowerCase()},${BOB.toLowerCase()})`);
    assert.equal(await s.run(`abi-decode -i ${sig} ${encoded.data}`), `(${ALICE}, ${BOB})`);
  });

  it('raw return data carrying the high sign bit decodes differently under signed and unsigned signatures', async () => {
    const s = await session(returnTop('5f19')); // NOT 0
    const { data } = await s.call();
    assert.equal(await s.run(`abi-decode f()(int256) ${data}`), '-1');
    assert.equal(await s.run(`abi-decode f()(uint256) ${data}`), ((1n << 256n) - 1n).toString());
  });

  it('two empty string arguments remain separate around a non-ASCII value', async () => {
    const s = await session(echo);
    const sig = 'f(string,string,string)';
    const { data } = await s.call(`${sig} "" "東京 🌿" ''`);
    assert.equal(await s.run(`abi-decode -i ${sig} ${data}`), '\n東京 🌿\n');
  });

  it('quoted newlines embedded in calldata survive a transaction round trip', async () => {
    const s = await session(echo);
    const payload = 'line one\n  line two';
    const sent = await s.send(`memo(string) "${payload}"`);
    assert.equal(await s.run(`abi-decode -i memo(string) ${sent.returnValue}`), payload);
  });

  it('a signed fixed-size array round-trips both narrow integer boundaries', async () => {
    const s = await session(echo);
    const { data } = await s.call('deltas(int8[2]) [-128,127]');
    assert.equal(await s.run(`abi-decode -i deltas(int8[2]) ${data}`), '[-128, 127]');
  });

  it('dynamic bytes containing embedded zeros and a trailing zero are not trimmed', async () => {
    const s = await session(echo);
    const payload = '0x0012003400';
    const sent = await s.send(`memo(bytes) ${payload}`);
    assert.equal(await s.run(`abi-decode --input memo(bytes) ${sent.returnValue}`), payload);
  });

  it('a selector and an argument payload generated independently match the runtime calldata', async () => {
    const s = await session(echo);
    const sig = '"function set(uint x, bool ok) external returns (uint256)"';
    const selector = await s.run(`sig ${sig}`);
    const payload = await s.run('abi-encode set(uint256,bool) 7 false');
    const result = await s.call(`${sig} 7 false`);
    assert.equal(result.data, selector + payload.slice(2));
    assert.equal(result.data, await s.run('cd set(uint256,bool) 7 false'));
  });

  it('an overloaded method changes its selector but keeps equal compatible argument words', async () => {
    const s = await session(echo);
    const narrow = await s.call('f(uint8) 42');
    const wide = await s.call('f(uint256) 42');
    assert.notEqual(narrow.data.slice(0, 10), wide.data.slice(0, 10));
    assert.equal(narrow.data.slice(10), wide.data.slice(10));
  });

  it('packed encoding preserves integer width, sign, boolean and fixed-byte order', async () => {
    const s = await session();
    const args = 'mix(uint16,int8,bool,bytes2) 258 -1 true 0x0405';
    assert.equal(await s.run(`abi-encode --packed ${args}`), '0x0102ff010405');
    assert.equal((await s.run(`abi-encode ${args}`)).length, 2 + 4 * 64);
  });

  it('packed strings use their original UTF-8 bytes without length headers', async () => {
    const s = await session();
    assert.equal(await s.run('abi-encode f(string,bytes) "é A" 0x00 --packed'), '0xc3a9204100');
  });

  it('packed arrays still pad each integer to an ABI word', async () => {
    const s = await session();
    assert.equal(await s.run('abi-encode --packed f(uint8[]) [1,2]'), word(1) + word(2).slice(2));
  });

  it('an empty argument list produces a selector-only call and an empty encoding', async () => {
    const s = await session(echo);
    assert.equal(await s.run('abi-encode reset()'), '0x');
    assert.equal((await s.call('reset()')).data, await s.run('sig reset()'));
    assert.equal((await s.call()).data, '0x');
  });

  it('the first bytes of a selector-less word are not stripped as a function selector', async () => {
    const s = await session();
    const encoded = await s.run('abi-encode f(bytes4) 0xa9059cbb');
    assert.equal(await s.run(`abi-decode -i f(bytes4) ${encoded}`), '0xa9059cbb');
  });

  it('command flags interleaved with a signed argument do not become ABI values', async () => {
    const s = await session(echo);
    const { data } = await s.call(`f(int256,string) --from ${BOB} -9 --gas-limit 80000 "a b" --trace`);
    assert.equal(s.trace().returnValue, data);
    assert.equal(await s.run(`abi-decode -i f(int256,string) ${data}`), '-9\na b');
  });

  it('a fixed-size bytes mismatch produces a command error before a send can be submitted', async () => {
    const s = await session(echo);
    assert.match(await s.run(`send ${target} f(bytes4) 0x01`), /^Error:/);
    assert.equal(await s.run(`nonce ${ALICE}`), '0');
    assert.equal((await s.send('f(bytes4) 0x01020304')).receipt.status, 1);
  });

  it('an incorrect fixed-array length cannot silently become a payload for the next command', async () => {
    const s = await session(echo);
    assert.match(await s.run('abi-encode f(uint256[2]) [1]'), /^Error encoding ABI data:/);
    assert.equal((await s.call('f(uint256[2]) [1,2]')).data, await s.run('calldata f(uint256[2]) [1,2]'));
  });

  it('a decoded zero word is formatted as false for bool and as zero for uint', async () => {
    const s = await session(returnTop('5f'));
    const { data } = await s.call();
    assert.equal(await s.run(`abi-decode flag()(bool) ${data}`), 'false');
    assert.equal(await s.run(`abi-decode count()(uint256) ${data}`), '0');
  });

  it('a dynamic return array can be decoded from a selector-free argument payload', async () => {
    const s = await session();
    const body = await s.run('abi-encode page(string[],uint256) \'["one","two words"]\' 2');
    assert.equal(
      await s.run(`abi-decode "page() returns (string[] names, uint256 count)" ${body}`),
      '[one, two words]\n2',
    );
  });
});

describe('command errors and recovery', () => {
  it('help on an otherwise executable send neither starts loading nor mutates state', async () => {
    const s = await session(put);
    assert.match(await s.run(`send ${target} put(uint256,uint256) 1 9 --help`), /Usage: cast send/);
    assert.equal(s.loads(), 0);
    assert.equal(await s.slot(1), word(0));
    assert.equal(await s.run(`nonce ${ALICE}`), '0');
  });

  it('an unfinished quote fails before loading and does not poison the next command', async () => {
    const s = await session(echo);
    assert.match(await s.run(`call ${target} "read()`), /Missing closing "/);
    assert.equal(s.loads(), 0);
    assert.equal((await s.call()).data, '0x');
    assert.equal(s.loads(), 1);
  });

  it('a trace request rejected by argument validation clears the previous result panel', async () => {
    const s = await session(echo);
    await s.call('--trace');
    assert.ok(s.trace());
    assert.match(await s.run(`call ${target} --trace --from`), /Missing value for --from/);
    assert.equal(s.history.at(-1)?.trace, undefined);
    assert.equal(s.loads(), 2);
  });

  it('a misspelled command renders a diagnostic without executing a partial prefix match', async () => {
    const s = await session();
    assert.match(await s.run(`sender ${target} --value 1`), /Unknown command: cast sender/);
    assert.equal(s.loads(), 0);
    assert.equal(await s.run(`balance ${target}`), '0');
  });

  it('a flag-only input decoder still shows the argument usage', async () => {
    const s = await session();
    assert.match(await s.run('abi-decode --input f(uint256)'), /Usage: cast abi-decode/);
    assert.equal(await s.run(`abi-decode --input f(uint256) ${word(8)}`), '8');
  });

  it('the input decoder reports signatures with no parameters separately from output decoding', async () => {
    const s = await session();
    const data = word(3);
    assert.match(await s.run(`abi-decode -i f()(uint256) ${data}`), /no input types/);
    assert.equal(await s.run(`abi-decode f()(uint256) ${data}`), '3');
  });

  it('a decoder distinguishes missing hex notation from a truncated ABI payload', async () => {
    const s = await session();
    const plain = await s.run('abi-decode f()(uint256) 123');
    const short = await s.run('abi-decode f()(uint256) 0x01');
    assert.match(plain, /Expected 0x-prefixed hex data/);
    assert.match(short, /^Error decoding ABI data:/);
    assert.notEqual(short, plain);
  });

  it('passing all event arguments instead of just indexed fields reports the supported arity', async () => {
    const s = await session();
    const event = '"event Change(address indexed who, uint256 amount)"';
    assert.match(await s.run(`logs ${event} ${BOB} 7`), /Expected at most 1 indexed arguments, but got 2/);
    assert.deepEqual(await s.json(`logs ${event} ${BOB}`), []);
  });

  it('a malformed indexed boolean is diagnosed before performing a log lookup', async () => {
    const s = await session();
    assert.match(await s.run('logs Enabled(bool) maybe'), /Invalid bool: maybe/);
    assert.deepEqual(await s.json('logs Enabled(bool) false'), []);
  });

  it('a missing upper bound on a local log request does not advance the canonical head', async () => {
    const s = await session();
    const head = await s.run('bn');
    assert.match(await s.run('logs --from-block 0 --to-block 8'), /^Error: Block number 8 does not exist/);
    assert.equal(await s.run('bn'), head);
  });

  it('storage queries reject indices wider than an EVM word instead of wrapping to zero', async () => {
    const s = await session(put);
    await s.send('put(uint256,uint256) 0 71');
    assert.match(await s.slot((1n << 256n).toString()), /^Error:/);
    assert.equal(await s.slot(0), word(71));
  });

  it('a local call cannot silently accept a send-only nonce option', async () => {
    const s = await session(put);
    assert.match(await s.run(`call ${target} put(uint256,uint256) 0 1 --nonce 5`), /Unknown option: --nonce/);
    assert.equal(await s.slot(0), word(0));
  });
});

// STATICCALL to the receiver, copying one return word into the parent's memory.
const nested = '0x60205f5f5f6156785afa5060205ff3';

describe('composed contract and transaction sessions', () => {
  it('a nested CALLER identifies the calling contract rather than the command sender', async () => {
    const s = await session(nested, returnTop('33'));
    const { data } = await s.call(`--from ${BOB}`);
    assert.equal(await s.run(`abi-decode who()(address) ${data}`), target);
  });

  it('a nested trace enters the receiver and returns to the calling contract', async () => {
    const s = await session(nested, returnTop('602a'));
    const result = await s.call('--trace');
    const steps = s.trace().structLogs;
    const index = steps.findIndex((step) => step.op === 'STATICCALL');
    assert.ok(index > 0);
    assert.equal(steps[index]?.address, target);
    assert.equal(steps[index + 1]?.address, receiver);
    assert.equal(steps[index + 1]?.depth, steps[index]!.depth + 1);
    assert.equal(steps.at(-1)?.address, target);
    assert.equal(result.data, word(42));
  });

  it('a child revert is marked in the trace while the caller can return its payload successfully', async () => {
    const s = await session(nested, '0x60115f5260205ffd');
    const result = await s.call('--trace');
    assert.equal(result.data, word(17));
    assert.equal(s.trace().failed, false);
    const errors = s.trace().structLogs.filter((step) => step.error);
    assert.deepEqual(
      errors.map((step) => [step.address, step.op]),
      [[receiver, 'REVERT']],
    );
  });

  it('a nested storage read is attributed to the child in the generated access list', async () => {
    const s = await session(nested, returnTop('600554'));
    const { accessList } = await s.json(`access-list ${target}`);
    assert.deepEqual(accessList.find((row: { address: string }) => row.address === receiver)?.storageKeys, [
      word(5),
    ]);
  });

  it('an external balance query inside the contract follows a transfer to another account', async () => {
    const s = await session(returnTop('61567831'));
    assert.equal((await s.call()).data, word(0));
    await s.json(`send ${receiver} --value 99`);
    assert.equal((await s.call()).data, word(99));
    assert.equal(await s.run(`balance ${receiver}`), '99');
  });

  it('a transaction origin survives an internal call even when its immediate caller changes', async () => {
    const s = await session(nested, returnTop('32'));
    const sent = await s.send(`--from ${BOB}`);
    assert.equal(await s.run(`abi-decode who()(address) ${sent.returnValue}`), BOB);
    assert.equal((await s.receipt(sent.transactionHash)).from, BOB);
  });

  it('the number of calldata bytes observed at execution matches a dynamic ABI encoding', async () => {
    const s = await session(returnTop('36'));
    const args = 'write(bytes) 0x010203';
    const encoded = await s.run(`calldata ${args}`);
    assert.equal(encoded.length, 202);
    assert.equal((await s.call(args)).data, word(100));
  });

  it('regular simulations omit the optional access list even after explicit reporting', async () => {
    const s = await session(put);
    const args = 'put(uint256,uint256) 4 9';
    assert.ok((await s.call(args + ' --access-list')).accessList);
    const plain = await s.call(args);
    assert.equal('accessList' in plain, false);
    assert.equal((await s.send(args)).accessList, undefined);
  });

  it('a simulation and its later send agree on calldata despite different execution options', async () => {
    const s = await session(echo);
    const args = 'submit(bytes2,uint256) 0x1122 123';
    const preview = await s.call(`${args} --from ${BOB} --gas-limit 90000`);
    const sent = await s.send(`--value 1 ${args} --from ${ALICE}`);
    assert.equal(preview.data, sent.returnValue);
    assert.equal(await s.run(`nonce ${BOB}`), '0');
    assert.equal(await s.run(`nonce ${ALICE}`), '1');
  });

  it('a transaction with identical arguments on fresh local nodes has a reproducible identifier', async () => {
    const first = await session();
    const second = await session();
    const args = '--nonce 0 --gas-price 1000000000 --gas-limit 50000 --value 8';
    const a = await first.send(args);
    const b = await second.send(args);
    assert.match(a.transactionHash, /^0x[0-9a-f]{64}$/);
    assert.equal(a.transactionHash, b.transactionHash);
    assert.deepEqual(await first.receipt(a.transactionHash), await second.receipt(b.transactionHash));
  });

  it('an explicit nonce changes the identifier independently of call data and sender', async () => {
    const a = await session();
    const b = await session();
    const first = await a.send('--nonce 0');
    const other = await b.send('--nonce 7');
    assert.notEqual(first.transactionHash, other.transactionHash);
    assert.equal(
      (await a.receipt(first.transactionHash)).from,
      (await b.receipt(other.transactionHash)).from,
    );
  });

  it('a nonzero-price revert is charged even though its attempted transfer is undone', async () => {
    const s = await session(revertWrite);
    const failed = await s.send('--gas-price 1000000000 --value 3');
    const receipt = await s.receipt(failed.transactionHash);
    assert.equal(receipt.status, '0x0');
    assert.ok(BigInt(failed.amountSpent) > 0n);
    assert.equal(BigInt(failed.amountSpent), BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice));
    assert.equal(await s.run(`balance ${target}`), '0');
  });
});
