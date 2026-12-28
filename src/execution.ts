import type { TevmNode } from "tevm";
import type { EvmResult } from "tevm/evm";
import type { Vm } from "tevm/vm";
import { type Address, type Hex, bytesToHex, concat, hexToBytes, isHex, keccak256, numberToHex, size } from "viem";
import { CLIParser } from "./CliParser";
import { LazyTevm } from "./LazyTevm";

type EthjsLog = NonNullable<EvmResult['execResult']['logs']>[number];

export type StructLog = {
  address: string;
  pc: number;
  op: string;
  gas: string;
  gasCost: string;
  depth: number;
  stack: Hex[];
  memory: Hex;
  error?: unknown;
};

export type Trace = {
  gas: string;
  returnValue: Hex;
  failed: boolean;
  truncated?: boolean;
  structLogs: StructLog[];
};

/** JSON with bigints as decimal strings and byte arrays as hex */
export const stringify = (value: unknown): string =>
  JSON.stringify(
    value,
    (_, entry) => {
      if (typeof entry === 'bigint') return entry.toString();
      if (entry instanceof Uint8Array) return bytesToHex(entry);
      return entry;
    },
    2,
  );

/** RPC failures are thrown as plain `{ code, message }` objects */
export const errorMessage = (error: unknown): string =>
  (error as { message?: string } | undefined)?.message ?? String(error);

export const formatLogs = (logs: EthjsLog[] | undefined) =>
  logs?.map(([address, topics, data]) => ({
    address: bytesToHex(address),
    topics: topics.map((topic) => bytesToHex(topic)),
    data: bytesToHex(data),
  }));

/** The EVM journal reports accounts and slots without their 0x prefix */
export const formatAccessList = (accessList: Iterable<{ address: string; storageKeys: Iterable<string> }>) => {
  const prefix = (hex: string): Hex => (hex.startsWith('0x') ? hex as Hex : `0x${hex}`);
  return [...accessList].map(({ address, storageKeys }) => ({
    address: prefix(address),
    storageKeys: [...storageKeys].map(prefix),
  }));
};

/**
 * Looks up a block without moving the head of the chain.
 * Tevm turns any newer block it fetches into the head, but the state stays at the forked block.
 */
export const getBlock = async ({ blockchain }: Vm, blockTag = 'latest') => {
  const head = await blockchain.getCanonicalHeadBlock();
  const id = CLIParser.parseBlockTag(blockTag);
  try {
    return await blockchain.getBlockByTag(id);
  } catch (error) {
    // Tevm rejects numbers and hashes of blocks after the fork, but describes that as a bug in tevm
    const forked = blockchain.blocksByTag.get('forked')?.header.number;
    const isHash = isHex(id) && size(id) === 32;
    const isNewer = isHash
      ? forked !== undefined && error instanceof Error && /higher block height than the forked block/.test(error.message)
      : forked !== undefined && /^\d/.test(blockTag) && BigInt(id) > forked;
    if (!isNewer) throw error;
    throw new Error(
      `Block ${blockTag} is newer than the forked block ${forked}. Reload the page to fork from the latest block.`,
      { cause: error },
    );
  } finally {
    blockchain.blocksByTag.set('latest', head);
  }
};

/**
 * Returns a vm holding the state of the requested block.
 * Nothing is mined locally, so only the forked chain has blocks other than the head,
 * and the pending state is the state of the head.
 */
export const getVmAtBlock = async (node: TevmNode, blockTag?: string): Promise<Vm> => {
  const vm = await node.getVm();
  if (blockTag === undefined || blockTag === 'latest' || blockTag === 'pending') return vm;
  const block = await getBlock(vm, blockTag);
  if (!node.forkTransport) return vm;
  const historicalNode = await LazyTevm.createTevmNode({
    common: vm.common,
    fork: { transport: node.forkTransport, blockTag: block.header.number },
  });
  await historicalNode.ready();
  return historicalNode.getVm();
};

export type TransactionParams = {
  from: Address;
  to: Address;
  data: Hex;
  value?: bigint;
  gasLimit?: bigint;
  gasPrice?: bigint;
  nonce?: bigint;
  reportAccessList?: boolean;
};

/** Runs a transaction from any account, without needing its key or balance */
export const runImpersonatedTx = async (vm: Vm, params: TransactionParams, hasReceipt?: (hash: Hex) => boolean) => {
  const [{ createImpersonatedTx }, { runTx }] = await Promise.all([import('tevm/tx'), import('tevm/vm')]);
  const block = await vm.blockchain.getCanonicalHeadBlock();
  const sender = await LazyTevm.createAddress(params.from);
  const defaultPriorityFee = 2_000_000_000n;
  const maxFeePerGas = params.gasPrice ?? (block.header.baseFeePerGas ?? 0n) + defaultPriorityFee;
  const tx = createImpersonatedTx(
    {
      impersonatedAddress: sender,
      data: hexToBytes(params.data),
      to: await LazyTevm.createAddress(params.to),
      chainId: vm.common.id,
      value: params.value,
      gasLimit: params.gasLimit ?? block.header.gasLimit,
      maxFeePerGas,
      // The priority fee can never exceed the total fee
      maxPriorityFeePerGas: maxFeePerGas < defaultPriorityFee ? maxFeePerGas : defaultPriorityFee,
      nonce: params.nonce ?? (await vm.stateManager.getAccount(sender))?.nonce ?? 0n,
    },
    // Without the node's common, transactions only validate on mainnet
    { common: vm.common.ethjsCommon },
  );
  // The same explicit nonce and payload identify the same local transaction.
  // Reject a replay before changing VM state or replacing the first receipt.
  const transactionHash = keccak256(concat([tx.serialize(), sender.bytes]));
  if (hasReceipt?.(transactionHash)) throw new Error(`Transaction already sent: ${transactionHash}`);
  const result = await runTx(vm)({
    tx,
    block,
    blockGasUsed: 0n,
    reportAccessList: params.reportAccessList,
    skipBalance: true,
    skipNonce: true,
    skipBlockGasLimitValidation: true,
    skipHardForkValidation: true,
  });
  return { ...result, transactionHash };
};

/** Runs the callback and records every opcode it executes */
export const withTrace = async <T extends Pick<EvmResult, 'execResult'>>(
  vm: Vm,
  run: () => Promise<T>,
): Promise<{ result: T; trace: Trace }> => {
  const structLogs: StructLog[] = [];
  const events = vm.evm.events!;
  // Bound both the number of rendered rows and the raw bytes copied into hex snapshots.
  const maxSteps = 10_000;
  let remainingBytes = 4 * 1024 * 1024;
  let truncated = false;

  const onStep: Parameters<typeof events.on<'step'>>[1] = (step, next) => {
    const bytes = step.memory.byteLength + 32 * step.stack.length;
    if (truncated || structLogs.length >= maxSteps || bytes > remainingBytes) {
      truncated = true;
      next?.();
      return;
    }
    remainingBytes -= bytes;
    structLogs.push({
      address: step.address.toString(),
      pc: step.pc,
      op: step.opcode.name,
      // The EVM step hook includes the base fee in dynamicFee.
      gasCost: (step.opcode.dynamicFee ?? step.opcode.fee).toString(),
      gas: step.gasLeft.toString(),
      depth: step.depth,
      stack: step.stack.map((item) => numberToHex(item)),
      memory: bytesToHex(step.memory),
    });
    next?.();
  };
  const onAfterMessage: Parameters<typeof events.on<'afterMessage'>>[1] = (data, next) => {
    // Mark the last opcode as the one that failed
    const lastLog = structLogs.at(-1);
    if (!truncated && data.execResult.exceptionError !== undefined && lastLog) lastLog.error = data.execResult.exceptionError;
    next?.();
  };

  events.on('step', onStep);
  events.on('afterMessage', onAfterMessage);
  try {
    const result = await run();
    const { executionGasUsed, exceptionError, returnValue } = result.execResult;
    return {
      result,
      trace: {
        gas: executionGasUsed.toString(),
        returnValue: bytesToHex(returnValue),
        failed: exceptionError !== undefined,
        ...(truncated ? { truncated: true } : {}),
        structLogs,
      },
    };
  } finally {
    // The vm outlives this command, so leave no listeners behind
    events.off('step', onStep);
    events.off('afterMessage', onAfterMessage);
  }
};
