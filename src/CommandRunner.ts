import type { TevmNode } from "tevm";
import { type Hex, bytesToHex, decodeAbiParameters, encodeAbiParameters, encodeEventTopics, encodePacked, getCreate2Address, hexToBigInt, hexToBytes, isHex, keccak256, numberToHex, pad, size, slice, toFunctionSelector } from "viem";
import { runConversion } from "./Conversions";
import { HelpText } from "./HelpText.js";
import type { Html } from "./Html";
import { CallHandler } from "./CallHandler";
import { SendHandler } from "./SendHandler.js";
import { FetchFunctionSignature } from "./FetchFunctionSig.js";
import { EthjsAddress } from "tevm/utils";
import { EthGetLogsJsonRpcRequest, ethGetLogsProcedure, gasPriceProcedure } from 'tevm/actions';
import { CLIParser } from "./CliParser.js";
import { LazyTevm } from "./LazyTevm.js";
import { errorMessage, getBlock, getVmAtBlock, stringify } from "./execution.js";

export class CommandRunner {
  constructor(private readonly html: Pick<Html, 'renderCommandLoading' | 'renderCommandResult'>) { }

  /** Keep local commands offline and drop late output after a network switch or a newer request. */
  public readonly runCommand = (
    source: TevmNode | (() => Promise<TevmNode>),
    command: string,
    current?: () => boolean,
  ): Promise<void> => {
    const runner = current ? new CommandRunner({
      renderCommandLoading: () => { if (current()) this.html.renderCommandLoading() },
      renderCommandResult: (...args) => { if (current()) this.html.renderCommandResult(...args) },
    }) : this;
    return runner.execute(typeof source === 'function' ? source : async () => source, command);
  };

  /**
   * Giant switch statement that runs every command
   * This works for now but might be a good idea to use a cli library as this scales
   */
  private readonly execute = async (connect: () => Promise<TevmNode>, command: string): Promise<void> => {
    const getVm = async () => (await connect()).getVm();
    try {
      command = CLIParser.normalizeCommand(command);
      const { args, literal, wantsHelp } = CLIParser.commandArguments(command);
      const conversion = runConversion(command, args, wantsHelp);
      if (conversion !== undefined) {
        this.html.renderCommandResult(conversion);
        return;
      }
      switch (true) {
        case '' === command:
        case 'cast' === command:
        case 'cast ' === command:
        case 'cast --help' === command:
        case 'cast -h' === command:
          this.html.renderCommandResult(HelpText.help);
          return;

        case command === 'cast 4byte':
        case command.startsWith('cast 4byte ') && wantsHelp:
          this.html.renderCommandResult(HelpText.fourByteHelp);
          return;

        case command.startsWith('cast 4byte '):
          this.html.renderCommandLoading();
          const fetchFunctionSig = new FetchFunctionSignature();
          const [selector] = CLIParser.parsePositional(args, 1);
          if (!selector) {
            this.html.renderCommandResult('Selector is required for 4byte query');
            return;
          }
          try {
            const result = await fetchFunctionSig.run4Byte([selector]);
            this.html.renderCommandResult(result);
          } catch (error) {
            console.error(error);
            this.html.renderCommandResult(`Error: ${error.message}`);
          }
          return;
        case command === 'cast abi-decode':
        case command.startsWith('cast abi-decode ') && wantsHelp:
          this.html.renderCommandResult(HelpText.abiDecodeHelp);
          return;

        case command.startsWith('cast abi-decode '): {
          this.html.renderCommandLoading()
          const { positional, options } = CLIParser.parseArguments(args, {
            flags: ['input'],
            short: { '-i': 'input' },
          })
          const [sig, data] = CLIParser.parsePositional(positional, 2)
          if (sig === undefined || data === undefined) {
            this.html.renderCommandResult(HelpText.abiDecodeHelp)
            return
          }
          const isInput = options.has('input')

          try {
            const { inputs, outputs } = CLIParser.parseFunction(sig)
            const types = isInput ? inputs : outputs
            if (types.length === 0) {
              throw new Error(isInput
                ? 'The signature has no input types'
                : 'The signature has no output types. Use --input to decode input data')
            }
            if (!isHex(data)) throw new Error('Expected 0x-prefixed hex data')
            // Calldata is encoded words, optionally after a 4 byte selector
            const encoded = isInput && size(data) % 32 === 4 ? slice(data, 4) : data
            const decoded = decodeAbiParameters(types, encoded)
            this.html.renderCommandResult(decoded.map((value, i) => CLIParser.formatValue(types[i], value)).join('\n'))
          } catch (error) {
            this.html.renderCommandResult(`Error decoding ABI data: ${errorMessage(error)}`)
          }
          return
        }
        case command === 'cast abi-encode':
        case command.startsWith('cast abi-encode ') && wantsHelp:
          this.html.renderCommandResult(HelpText.abiEncodeHelp);
          return;

        case command.startsWith('cast abi-encode '): {
          this.html.renderCommandLoading()
          const { positional: [sig, ...values], options } = CLIParser.parseArguments(args, { flags: ['packed'], literal })
          if (sig === undefined) {
            this.html.renderCommandResult(HelpText.abiEncodeHelp)
            return
          }

          try {
            const { inputs } = CLIParser.parseFunction(sig)
            const parsed = CLIParser.parseValues(inputs, values)
            this.html.renderCommandResult(options.has('packed')
              ? encodePacked(inputs.map(({ type }) => type), parsed)
              : encodeAbiParameters(inputs, parsed))
          } catch (error) {
            this.html.renderCommandResult(`Error encoding ABI data: ${errorMessage(error)}`)
          }
          return
        }
        case command.startsWith('cast age ') && wantsHelp:
          this.html.renderCommandResult(HelpText.ageHelp);
          return;

        case command === 'cast age':
        case command.startsWith('cast age '): {
          this.html.renderCommandLoading();
          const [blockTag] = CLIParser.parsePositional(args, 1);
          try {
            const block = await getVm().then(vm => getBlock(vm, blockTag));
            if (!block) {
              throw new Error('Block not found');
            }
            const timestamp = Number(block.header.timestamp);
            const now = Math.floor(Date.now() / 1000);
            const age = now - timestamp;
            const result = `${age} seconds ago`;
            this.html.renderCommandResult(result);
          } catch (error) {
            console.error(error);
            this.html.renderCommandResult(`Error: ${error.message}`);
          }
          return;
        }
        case command.startsWith('cast base-fee ') && wantsHelp:
        case command.startsWith('cast ba ') && wantsHelp:
        case command.startsWith('cast fee ') && wantsHelp:
        case command.startsWith('cast basefee ') && wantsHelp:
          this.html.renderCommandResult(HelpText.baseFeeHelp);
          return;

        case command === 'cast base-fee':
        case command.startsWith('cast base-fee '):
        case command.startsWith('cast ba '):
        case command.startsWith('cast fee '):
        case command.startsWith('cast basefee '): {
          this.html.renderCommandLoading();
          const [blockTag] = CLIParser.parsePositional(args, 1);
          try {
            const block = await getVm().then(vm => getBlock(vm, blockTag));
            if (!block) {
              throw new Error('Block not found');
            }
            if (block.header.baseFeePerGas === undefined) {
              throw new Error('Base fee not available for this block');
            }
            const baseFee = block.header.baseFeePerGas;
            this.html.renderCommandResult(baseFee.toString());
          } catch (error) {
            console.error(error);
            this.html.renderCommandResult(`Error: ${error.message}`);
          }
          return;
        }

        case command === 'cast calldata':
        case command.startsWith('cast calldata ') && wantsHelp:
        case command === 'cast cd':
        case command.startsWith('cast cd ') && wantsHelp:
          this.html.renderCommandResult(HelpText.calldataHelp);
          return;

        case command.startsWith('cast calldata '):
        case command.startsWith('cast cd '): {
          this.html.renderCommandLoading();
          const [sig, ...values] = args;
          try {
            this.html.renderCommandResult(CLIParser.encodeCall(sig, values));
          } catch (error) {
            console.error(error);
            this.html.renderCommandResult(`Error: ${errorMessage(error)}`);
          }
          return;
        }
        case command === 'cast compute-address':
        case command.startsWith('cast compute-address ') && wantsHelp:
          this.html.renderCommandResult(HelpText.computeAddressHelp);
          return;

        case command.startsWith('cast compute-address '): {
          this.html.renderCommandLoading();
          const { positional, options } = CLIParser.parseArguments(args, { values: ['nonce'] });
          if (positional.length === 0) {
            this.html.renderCommandResult(HelpText.computeAddressHelp);
            return;
          }
          const deployer = CLIParser.parseAddress(positional[0]);
          CLIParser.parsePositional(positional, options.has('nonce') ? 1 : 2);
          const nonceArg = options.get('nonce') ?? positional[1];
          const nonce = nonceArg !== undefined ? CLIParser.parseInteger(nonceArg, 'nonce') : undefined;

          try {
            let computedAddress: EthjsAddress;
            if (nonce !== undefined) {
              // Compute address with provided nonce
              computedAddress = await LazyTevm.createContractAddress(
                await LazyTevm.createAddress(deployer),
                nonce
              );
            } else {
              // Compute address without nonce (use current nonce)
              const currentNonce = await getVm().then(async vm => vm.stateManager.getAccount(await LazyTevm.createAddress(deployer))).then(account => account?.nonce ?? 0n);
              computedAddress = await LazyTevm.createContractAddress(
                await LazyTevm.createAddress(deployer),
                currentNonce
              );
            }

            this.html.renderCommandResult(computedAddress.toString());
          } catch (error) {
            console.error(error);
            this.html.renderCommandResult(`Error: ${error instanceof Error ? error.message : String(error)}`);
          }
          return;
        }

        case command === 'cast create2':
        case command.startsWith('cast create2 ') && wantsHelp:
          this.html.renderCommandResult(HelpText.create2Help);
          return;

        case command.startsWith('cast create2 '): {
          this.html.renderCommandLoading();
          const { positional, options } = CLIParser.parseArguments(args, {
            values: ['deployer', 'salt', 'init-code', 'init-code-hash'],
            short: { '-d': 'deployer', '-s': 'salt', '-i': 'init-code' },
          });
          CLIParser.parsePositional(positional, 3);
          const deployer = options.get('deployer') ?? positional[0] ?? '0x4e59b44847b379578588920ca78fbf26c0b4956c';
          const salt = (options.get('salt') ?? positional[1]) as Hex | undefined;
          const initCode = (options.get('init-code') ?? positional[2]) as Hex | undefined;
          const initCodeHash = options.get('init-code-hash') as Hex | undefined;
          if (salt === undefined || (initCode === undefined && initCodeHash === undefined)) {
            this.html.renderCommandResult(HelpText.create2Help);
            return;
          }

          try {
            if (!isHex(salt) || size(salt) !== 32) throw new Error('Expected salt to be 32 bytes of hex');
            const from = CLIParser.parseAddress(deployer);
            const bytecodeHash = initCodeHash ?? (isHex(initCode) ? keccak256(initCode) : undefined);
            if (!isHex(bytecodeHash) || size(bytecodeHash) !== 32) {
              throw new Error('Expected init code to be hex, or an init code hash of 32 bytes');
            }
            this.html.renderCommandResult(getCreate2Address({ from, salt, bytecodeHash }));
          } catch (error) {
            console.error(error);
            this.html.renderCommandResult(`Error: ${errorMessage(error)}`);
          }
          return;
        }

        case command.startsWith('cast gas-price ') && wantsHelp:
        case command.startsWith('cast gp ') && wantsHelp:
          this.html.renderCommandResult(HelpText.gasPriceHelp);
          return;

        case /^cast\s+(?:gp|gas-price)\s*$/.test(command): {
          this.html.renderCommandLoading();

          const request = {
            jsonrpc: '2.0',
            id: 1,
            method: 'eth_gasPrice',
            params: [],
          } as const;

          const response = await gasPriceProcedure(await connect())(request);

          if ('error' in response && response.error !== undefined) {
            this.html.renderCommandResult(`Error: ${response.error.message}`);
          } else {
            // The RPC reports hex, but cast prints wei in decimal
            this.html.renderCommandResult(hexToBigInt(response.result).toString());
          }
          return;
        }


        case command === 'cast balance':
        case command === 'cast b':
        case command.startsWith('cast balance ') && wantsHelp:
        case command.startsWith('cast b ') && wantsHelp:
          this.html.renderCommandResult(HelpText.balanceHelp);
          return;

        case command.startsWith('cast balance '):
        case command.startsWith('cast b '): {
          this.html.renderCommandLoading();
          const { positional, options } = CLIParser.parseArguments(args, {
            values: ['block', 'erc20'],
            short: { '-B': 'block' },
          });
          const [who] = CLIParser.parsePositional(positional, 1);
          if (!who) {
            this.html.renderCommandResult('Address is required for balance query');
            return;
          }
          try {
            const balanceAddress = CLIParser.parseAddress(who);
            const block = options.get('block');
            const erc20 = options.get('erc20');
            if (erc20 !== undefined) {
              const token = CLIParser.parseAddress(erc20);
              const result = await CallHandler.execute(await connect(), {
                to: token,
                data: CLIParser.encodeCall('balanceOf(address)', [balanceAddress]),
                block,
              });
              if (!result.data || result.exceptionError || size(result.data) < 32) {
                throw new Error(`${token} did not return a balance. Is it an ERC-20 contract on this network?`);
              }
              this.html.renderCommandResult(hexToBigInt(slice(result.data, 0, 32)).toString());
              return;
            }
            const vm = await getVmAtBlock(await connect(), block);
            const account = await vm.stateManager.getAccount(await LazyTevm.createAddress(balanceAddress));
            this.html.renderCommandResult((account?.balance ?? 0n).toString());
          } catch (error) {
            console.error(error);
            this.html.renderCommandResult(`Error: ${errorMessage(error)}`);
          }
          return;
        }

        case command.startsWith('cast logs ') && wantsHelp:
          this.html.renderCommandResult(HelpText.logsHelp);
          return;

        case command === 'cast logs':
        case command.startsWith('cast logs '): {
          this.html.renderCommandLoading();
          const { positional: [signatureOrTopic, ...rest], options } = CLIParser.parseArguments(args, {
            literal,
            values: ['from-block', 'to-block', 'address'],
          });

          try {
            const node = await connect();
            const vm = await node.getVm();
            const block = async (name: string) => {
              const tag = options.get(name);
              if (tag === undefined) return undefined;
              // Reports a block that is not on the fork. Otherwise the request below finds it in the cache.
              if (/^\d/.test(tag)) await getBlock(vm, tag);
              return CLIParser.parseBlockTag(tag);
            };
            const address = options.get('address');

            // Topics filter by position. An empty topic matches anything.
            let topics: (Hex | null)[] | undefined;
            if (signatureOrTopic?.includes('(')) {
              const event = CLIParser.parseEvent(signatureOrTopic);
              const indexed = event.inputs.filter((input) => input.indexed);
              if (rest.length > indexed.length) {
                throw new Error(`Expected at most ${indexed.length} indexed arguments, but got ${rest.length}`);
              }
              topics = encodeEventTopics({
                abi: [event],
                eventName: event.name,
                args: rest.map((value, i) => value === '' ? undefined : CLIParser.parseValue(indexed[i], value)),
              } as any) as (Hex | null)[];
              while (topics.at(-1) === null) topics.pop();
            } else if (signatureOrTopic !== undefined) {
              topics = [signatureOrTopic, ...rest].map((topic) => {
                if (topic === '') return null;
                if (!isHex(topic) || size(topic) !== 32) throw new Error(`Invalid topic: ${topic}`);
                return topic;
              });
            }

            const request = {
              jsonrpc: '2.0',
              id: 1,
              method: 'eth_getLogs',
              params: [{
                // Default to the forked block, or to genesis on the local chain
                fromBlock: await block('from-block') ?? vm.blockchain.blocksByTag.get('forked')?.header.number ?? 0n,
                toBlock: await block('to-block') ?? 'latest',
                address: address === undefined ? undefined : CLIParser.parseAddress(address),
                topics,
              }],
            } as unknown as EthGetLogsJsonRpcRequest;

            const response = await ethGetLogsProcedure(node)(request);

            if ('error' in response && response.error !== undefined) {
              this.html.renderCommandResult(`Error: ${response.error.message}`);
            } else {
              this.html.renderCommandResult(JSON.stringify(response.result, null, 2));
            }
          } catch (error) {
            console.error(error);
            this.html.renderCommandResult(`Error: ${errorMessage(error)}`);
          }
          return;
        }

        case command === 'cast nonce':
        case command.startsWith('cast nonce ') && wantsHelp:
          this.html.renderCommandResult(HelpText.nonceHelp);
          return;

        case command.startsWith('cast nonce '): {
          this.html.renderCommandLoading();
          const { positional: [who], block } = CLIParser.parseStateQuery(args, 1);
          if (!who) {
            this.html.renderCommandResult('Address is required for nonce query');
            return;
          }
          try {
            const address = await LazyTevm.createAddress(CLIParser.parseAddress(who));
            const account = await getVmAtBlock(await connect(), block).then(vm => vm.stateManager.getAccount(address));
            this.html.renderCommandResult((account?.nonce ?? 0n).toString());
          } catch (error) {
            console.error(error);
            this.html.renderCommandResult(`Error: ${errorMessage(error)}`);
          }
          return;
        }

        case command.startsWith('cast block-number ') && wantsHelp:
        case command.startsWith('cast bn ') && wantsHelp:
          this.html.renderCommandResult(HelpText.blockNumberHelp);
          return;

        case /^cast\s+(?:block-number|bn)\s*$/.test(command):
          this.html.renderCommandLoading();
          const blockNumber = await getVm().then(vm => vm.blockchain.getCanonicalHeadBlock()).then(block => block.header.number);
          this.html.renderCommandResult(blockNumber.toString());
          return;

        case command.startsWith('cast block ') && wantsHelp:
        case command.startsWith('cast bl ') && wantsHelp:
          this.html.renderCommandResult(HelpText.blockHelp);
          return;

        case command === 'cast block': {
          this.html.renderCommandLoading();
          const blockTag = 'latest'
          const blockData = await getVm().then(vm => vm.blockchain.getBlockByTag(blockTag)).then(block => block.toJSON());
          this.html.renderCommandResult(JSON.stringify(blockData, null, 2));
          return;
        }
        case command.startsWith('cast block '):
        case command.startsWith('cast bl '): {
          this.html.renderCommandLoading();
          const [blockTag] = CLIParser.parsePositional(args, 1);
          const blockData = await getVm().then(vm => getBlock(vm, blockTag)).then(block => block.toJSON());
          this.html.renderCommandResult(JSON.stringify(blockData, null, 2));
          return;
        }

        case command === 'cast call':
        case command.startsWith('cast call ') && wantsHelp:
          this.html.renderCommandResult(HelpText.callHelp);
          return;

        case command === 'cast access-list':
        case command.startsWith('cast access-list ') && wantsHelp:
          this.html.renderCommandResult(HelpText.accessListHelp);
          return;

        case command.startsWith('cast call '):
        case command.startsWith('cast access-list '): {
          this.html.renderCommandLoading();
          const accessListOnly = command.startsWith('cast access-list ');
          const request = CallHandler.parse(args, literal);
          if (accessListOnly) request.reportAccessList = true;
          const { trace, ...result } = await CallHandler.execute(await connect(), request);
          const { accessList, exceptionError, executionGasUsed } = result;
          const output = accessListOnly ? { accessList, exceptionError, executionGasUsed } : result;
          this.html.renderCommandResult(stringify(output), trace);
          return;
        }

        case command === 'cast send':
        case command.startsWith('cast send ') && wantsHelp:
          this.html.renderCommandResult(HelpText.sendHelp);
          return;

        case command.startsWith('cast send '): {
          this.html.renderCommandLoading()
          const { trace, ...result } = await SendHandler.handleSendCommand(await connect(), command)
          this.html.renderCommandResult(stringify(result), trace)
          return;
        }

        case command.startsWith('cast chain-id ') && wantsHelp:
        case command.startsWith('cast ci ') && wantsHelp:
        case command.startsWith('cast cid ') && wantsHelp:
          this.html.renderCommandResult(HelpText.chainIdHelp);
          return;

        case /^cast\s+(?:chain-id|ci|cid)\s*$/.test(command):
          this.html.renderCommandLoading();
          const chainId = await getVm().then(vm => vm.common.id);
          this.html.renderCommandResult(chainId.toString());
          return;

        case command === 'cast code':
        case command === 'cast co':
        case command.startsWith('cast code ') && wantsHelp:
        case command.startsWith('cast co ') && wantsHelp:
          this.html.renderCommandResult(HelpText.codeHelp);
          return;

        case command.startsWith('cast code '):
        case command.startsWith('cast co '): {
          this.html.renderCommandLoading();
          const { positional: [who], block } = CLIParser.parseStateQuery(args, 1);
          if (who === undefined) {
            throw new Error('Usage: cast code [--block <BLOCK>] <ADDRESS>');
          }
          const address = await LazyTevm.createAddress(CLIParser.parseAddress(who));
          const code = await getVmAtBlock(await connect(), block).then(vm => vm.stateManager.getCode(address));
          this.html.renderCommandResult(bytesToHex(code));
          return;
        }

        case command === 'cast keccak':
        case command.startsWith('cast keccak ') && wantsHelp:
          this.html.renderCommandResult(HelpText.keccakHelp);
          return;

        case command.startsWith('cast keccak '):
          this.html.renderCommandLoading();
          if (args.length !== 1) {
            throw new Error('Usage: cast keccak <DATA>. Quote data that contains spaces');
          }
          this.html.renderCommandResult(keccak256(args[0] as Hex));
          return;

        case command === 'cast storage':
        case command.startsWith('cast storage ') && wantsHelp:
          this.html.renderCommandResult(HelpText.storageHelp);
          return;

        case command.startsWith('cast storage '): {
          this.html.renderCommandLoading();
          const { positional: [who, index], block } = CLIParser.parseStateQuery(args, 2);
          if (index === undefined) {
            throw new Error('Usage: cast storage [--block <BLOCK>] <ADDRESS> <SLOT>');
          }
          const address = await LazyTevm.createAddress(CLIParser.parseAddress(who));
          const slot = hexToBytes(numberToHex(CLIParser.parseInteger(index, 'slot'), { size: 32 }));
          const value = await getVmAtBlock(await connect(), block).then(vm => vm.stateManager.getStorage(address, slot));
          // Leading zeros are trimmed in the state manager
          this.html.renderCommandResult(pad(bytesToHex(value), { size: 32 }));
          return;
        }

        case command === 'cast receipt':
        case command.startsWith('cast receipt ') && wantsHelp:
          this.html.renderCommandResult(HelpText.receiptHelp);
          return;

        case command.startsWith('cast receipt '): {
          this.html.renderCommandLoading();
          const [txHash] = CLIParser.parsePositional(args, 1);
          if (!isHex(txHash) || size(txHash) !== 32) {
            throw new Error('Usage: cast receipt <TX_HASH>');
          }
          // Transactions that were not sent from here are only known to the RPC
          const node = await connect();
          const receipt = SendHandler.getReceipt(node, txHash) ?? await node.forkTransport?.request({
            method: 'eth_getTransactionReceipt',
            params: [txHash],
          });
          if (!receipt) {
            throw new Error('Transaction receipt not found');
          }
          this.html.renderCommandResult(stringify(receipt));
          return;
        }

        case command === 'cast sig':
        case command.startsWith('cast sig ') && wantsHelp:
          this.html.renderCommandResult(HelpText.sigHelp);
          return;

        case command.startsWith('cast sig '): {
          this.html.renderCommandLoading();
          try {
            // Join the rest so an unquoted signature may contain spaces
            this.html.renderCommandResult(toFunctionSelector(CLIParser.parseFunction(args.join(' '))));
          } catch (error) {
            console.error(error);
            this.html.renderCommandResult(`Error: ${errorMessage(error)}`);
          }
          return;
        }

        default:
          throw new Error(`Unknown command: ${command}. Try running cast --help`);
      }
    } catch (error) {
      console.error(error);
      this.html.renderCommandResult(`Error: ${errorMessage(error)}`);
    }
  }
}
