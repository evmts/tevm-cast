import type { TevmNode } from "tevm";
import { type Hex, bytesToHex, numberToHex } from "viem";
import { CLIParser } from "./CliParser";
import { formatAccessList, formatLogs, runImpersonatedTx, withTrace } from "./execution";

export class SendHandler {
  private static readonly receipts = new WeakMap<TevmNode, Map<Hex, object>>();

  /** Finds the receipt of a transaction sent from here. The node only keeps receipts of mined blocks. */
  public static readonly getReceipt = (node: TevmNode, transactionHash: Hex) =>
    SendHandler.receipts.get(node)?.get(transactionHash.toLowerCase() as Hex);

  public static readonly handleSendCommand = async (node: TevmNode, command: string) => {
    const { args: tokens, literal } = CLIParser.commandArguments(command);
    const { positional, options } = CLIParser.parseArguments(tokens, {
      literal,
      flags: ['access-list', 'trace'],
      values: ['from', 'value', 'gas-limit', 'gas-price', 'nonce'],
      short: { '-f': 'from' },
    });
    const [target, signature, ...args] = positional;
    if (target === undefined) {
      throw new Error('Usage: cast send <to> [sig] [args...] [--from <address>] [--value <value>] [--gas-limit <limit>] [--gas-price <price>] [--nonce <nonce>] [--access-list] [--trace]');
    }
    const parseBigInt = (name: string) => {
      const value = options.get(name);
      return value === undefined ? undefined : CLIParser.parseInteger(value, `--${name}`);
    };
    const params = {
      from: CLIParser.parseAddress(options.get('from') ?? '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'),
      to: CLIParser.parseAddress(target),
      data: CLIParser.encodeCall(signature, args),
      value: parseBigInt('value'),
      gasLimit: parseBigInt('gas-limit'),
      gasPrice: parseBigInt('gas-price'),
      nonce: parseBigInt('nonce'),
      reportAccessList: options.has('access-list'),
    };

    const vm = await node.getVm();
    const run = () => runImpersonatedTx(vm, params, hash => SendHandler.getReceipt(node, hash) !== undefined);
    const { result, trace } = options.has('trace')
      ? await withTrace(vm, run)
      : { result: await run(), trace: undefined };
    const { execResult, transactionHash } = result;

    const receipts = SendHandler.receipts.get(node) ?? new Map<Hex, object>();
    SendHandler.receipts.set(node, receipts.set(transactionHash, {
      transactionHash,
      from: params.from,
      to: params.to,
      contractAddress: null,
      status: execResult.exceptionError ? '0x0' : '0x1',
      type: '0x2',
      gasUsed: numberToHex(result.totalGasSpent),
      effectiveGasPrice: numberToHex(result.amountSpent / result.totalGasSpent),
      logs: formatLogs(execResult.logs) ?? [],
      logsBloom: bytesToHex(result.receipt.bitvector),
      // The transaction ran on top of the head without mining a block
      blockHash: null,
      blockNumber: null,
      transactionIndex: null,
    }));

    return {
      transactionHash,
      executionGasUsed: execResult.executionGasUsed.toString(),
      returnValue: bytesToHex(execResult.returnValue),
      createdAddresses: execResult.createdAddresses ? Array.from(execResult.createdAddresses).map(addr => addr.toString()) : undefined,
      exceptionError: execResult.exceptionError,
      gas: execResult.gas?.toString(),
      logs: formatLogs(execResult.logs),
      receipt: { ...result.receipt, logs: formatLogs(result.receipt.logs) },
      amountSpent: result.amountSpent?.toString(),
      gasRefund: result.gasRefund?.toString(),
      minerValue: result.minerValue?.toString(),
      totalGasSpent: result.totalGasSpent?.toString(),
      blobGasUsed: result.blobGasUsed?.toString(),
      createdAddress: result.createdAddress?.toString(),
      ...(options.has('access-list') ? { accessList: formatAccessList(result.accessList ?? []) } : {}),
      ...(trace ? { trace } : {}),
    };
  };
}
