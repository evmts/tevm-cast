import type { TevmNode } from "tevm";
import { type Address, type Hex, bytesToHex, hexToBytes } from "viem";
import { CLIParser } from "./CliParser";
import { type Trace, formatAccessList, formatLogs, getVmAtBlock, runImpersonatedTx, withTrace } from "./execution";
import { LazyTevm } from "./LazyTevm";

type CallRequest = {
  to: Address;
  data: Hex;
  block?: string;
  from?: Address;
  impersonated?: Address;
  value?: bigint;
  gasLimit?: bigint;
  gasPrice?: bigint;
  reportAccessList?: boolean;
  trace?: boolean;
};

type CallResult = {
  data?: Hex;
  blobGasUsed?: string;
  createdAddresses?: string[];
  exceptionError?: unknown;
  logs?: ReturnType<typeof formatLogs>;
  executionGasUsed?: string;
  receipt?: unknown;
  accessList?: ReturnType<typeof formatAccessList>;
  trace?: Trace;
};

export class CallHandler {
  public static parse(tokens: readonly string[], literal?: (index: number) => boolean): CallRequest {
    const { positional, options } = CLIParser.parseArguments(tokens, {
      literal,
      flags: ['access-list', 'trace'],
      values: ['from', 'value', 'gas-limit', 'gas-price', 'block', 'impersonate-transaction'],
    });
    const [target, signature, ...args] = positional;
    if (target === undefined) {
      throw new Error('Usage: cast call <to> [sig] [args...] [options]');
    }
    const to = CLIParser.parseAddress(target);
    const data = CLIParser.encodeCall(signature, args);
    const parseOption = <T>(name: string, parse: (value: string) => T) => {
      const value = options.get(name);
      return value === undefined ? undefined : parse(value);
    };
    const from = parseOption('from', CLIParser.parseAddress);
    const impersonated = parseOption('impersonate-transaction', CLIParser.parseAddress);
    if (from && impersonated && from !== impersonated) {
      throw new Error('Conflicting senders for --from and --impersonate-transaction');
    }
    const quantity = (name: string) => parseOption(name, value => CLIParser.parseInteger(value, `--${name}`));
    return {
      to,
      data,
      block: options.get('block'),
      from,
      impersonated,
      value: quantity('value'),
      gasLimit: quantity('gas-limit'),
      gasPrice: quantity('gas-price'),
      reportAccessList: options.has('access-list'),
      trace: options.has('trace'),
    };
  }

  public static async execute(node: TevmNode, request: CallRequest): Promise<CallResult> {
    const { block, from, impersonated, reportAccessList, trace: wantsTrace, ...params } = request;
    // A call must not change the state that later commands read.
    const vm = await getVmAtBlock(node, block).then((vm) => vm.deepCopy());

    const run = async () => {
      if (impersonated !== undefined) {
        return runImpersonatedTx(vm, { ...params, from: impersonated, reportAccessList: true });
      }
      const caller = from && await LazyTevm.createAddress(from);
      if (reportAccessList) vm.evm.journal.startReportingAccessList();
      return vm.evm.runCall({
        ...params,
        data: hexToBytes(params.data),
        to: await LazyTevm.createAddress(params.to),
        block: await vm.blockchain.getCanonicalHeadBlock(),
        caller,
        origin: caller,
      });
    };

    const { result, trace } = wantsTrace
      ? await withTrace(vm, run)
      : { result: await run(), trace: undefined };

    if ('receipt' in result) {
      return {
        ...(reportAccessList ? {
          exceptionError: result.execResult.exceptionError,
          executionGasUsed: result.execResult.executionGasUsed.toString(),
        } : {}),
        receipt: { ...result.receipt, logs: formatLogs(result.receipt.logs) },
        accessList: formatAccessList(result.accessList ?? []),
        trace,
      };
    }

    const { execResult } = result;
    const accessList = reportAccessList
      ? formatAccessList([...vm.evm.journal.accessList ?? []].map(([address, storageKeys]) => ({ address, storageKeys })))
      : undefined;
    return {
      data: bytesToHex(execResult.returnValue),
      blobGasUsed: execResult.blobGasUsed?.toString(),
      createdAddresses: [...execResult.createdAddresses ?? []],
      ...(execResult.exceptionError !== undefined ? { exceptionError: execResult.exceptionError } : {}),
      logs: formatLogs(execResult.logs),
      executionGasUsed: execResult.executionGasUsed.toString(),
      accessList,
      trace,
    };
  }
}
