import type { TevmNode } from "tevm";
import { type Hex, bytesToHex, hexToBytes } from "viem";
import { CLIParser } from "./CliParser";
import { type Trace, formatAccessList, formatLogs, getVmAtBlock, runImpersonatedTx, withTrace } from "./execution";
import { LazyTevm } from "./LazyTevm";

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
  public static readonly handleCallCommand = async (node: TevmNode, command: string): Promise<CallResult> => {
    const { positional, options } = CLIParser.parseArguments(CLIParser.tokenize(command).slice(2), {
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
    const value = parseOption('value', BigInt);
    const gasLimit = parseOption('gas-limit', BigInt);
    const gasPrice = parseOption('gas-price', BigInt);
    const impersonated = parseOption('impersonate-transaction', CLIParser.parseAddress);

    // A call must not change the state that later commands read
    const vm = await getVmAtBlock(node, options.get('block')).then((vm) => vm.deepCopy());

    if (impersonated !== undefined) {
      const { receipt, accessList } = await runImpersonatedTx(vm, {
        from: impersonated,
        to,
        data,
        value,
        gasLimit,
        gasPrice,
        reportAccessList: true,
      });
      return {
        receipt: { ...receipt, logs: formatLogs(receipt.logs) },
        accessList: formatAccessList(accessList ?? []),
      };
    }

    const caller = from && await LazyTevm.createAddress(from);
    const callOptions = {
      data: hexToBytes(data),
      to: await LazyTevm.createAddress(to),
      block: await vm.blockchain.getCanonicalHeadBlock(),
      value,
      gasLimit,
      gasPrice,
      caller,
      origin: caller,
    };
    vm.evm.journal.startReportingAccessList();
    const run = () => vm.evm.runCall(callOptions);
    const { result, trace } = options.has('trace')
      ? await withTrace(vm, run)
      : { result: await run(), trace: undefined };

    const accessList = formatAccessList(
      [...vm.evm.journal.accessList ?? []].map(([address, storageKeys]) => ({ address, storageKeys })),
    );

    const { execResult } = result;
    return {
      data: bytesToHex(execResult.returnValue),
      blobGasUsed: execResult.blobGasUsed?.toString(),
      createdAddresses: [...execResult.createdAddresses ?? []],
      ...(execResult.exceptionError !== undefined ? { exceptionError: execResult.exceptionError } : {}),
      logs: formatLogs(execResult.logs),
      executionGasUsed: execResult.executionGasUsed.toString(),
      ...(options.has('access-list') ? { accessList } : {}),
      ...(trace ? { trace } : {}),
    };
  };
}
