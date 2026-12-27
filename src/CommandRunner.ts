import type { TevmNode } from "tevm";
import { type Hex, bytesToHex, decodeAbiParameters, encodeAbiParameters, encodeEventTopics, encodePacked, getCreate2Address, hexToBigInt, hexToBytes, isHex, keccak256, numberToHex, pad, size, slice, toFunctionSelector } from "viem";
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
  constructor(private readonly html: Html) { }

  /**
   * Giant switch statement that runs every command
   * This works for now but might be a good idea to use a cli library as this scales
   */
  public readonly runCommand = async (node: TevmNode, command: string): Promise<void> => {
    try {
      command = CLIParser.normalizeCommand(command);
      const args = CLIParser.tokenize(command).slice(2);
      const wantsHelp = args.includes('--help') || args.includes('-h');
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
          const { positional: [sig, data], options } = CLIParser.parseArguments(args, {
            flags: ['input'],
            short: { '-i': 'input' },
          })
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
          const { positional: [sig, ...values], options } = CLIParser.parseArguments(args, { flags: ['packed'] })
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
            const block = await node.getVm().then(vm => getBlock(vm, blockTag));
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
            const block = await node.getVm().then(vm => getBlock(vm, blockTag));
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
          const nonceArg = options.get('nonce') ?? positional[1];
          const nonce = nonceArg !== undefined ? BigInt(nonceArg) : undefined;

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
              const currentNonce = await node.getVm().then(async vm => vm.stateManager.getAccount(await LazyTevm.createAddress(deployer))).then(account => account?.nonce ?? 0n);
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

          const response = await gasPriceProcedure(node)(request);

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
              const result = await CallHandler.execute(node, {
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
            const vm = await getVmAtBlock(node, block);
            const account = await vm.stateManager.getAccount(await LazyTevm.createAddress(balanceAddress));
            this.html.renderCommandResult((account?.balance ?? 0n).toString());
          } catch (error) {
            console.error(error);
            this.html.renderCommandResult(`Error: ${errorMessage(error)}`);
          }
          return;
        }

        case command === 'cast logs':
        case command.startsWith('cast logs ') && wantsHelp:
          this.html.renderCommandResult(HelpText.logsHelp);
          return;

        case command.startsWith('cast logs '): {
          this.html.renderCommandLoading();
          const { positional: [signatureOrTopic, ...rest], options } = CLIParser.parseArguments(args, {
            values: ['from-block', 'to-block', 'address'],
          });

          try {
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
            const account = await getVmAtBlock(node, block).then(vm => vm.stateManager.getAccount(address));
            this.html.renderCommandResult((account?.nonce ?? 0n).toString());
          } catch (error) {
            console.error(error);
            this.html.renderCommandResult(`Error: ${errorMessage(error)}`);
          }
          return;
        }

        case command === 'cast to-ascii' || command.startsWith('cast to-ascii --help') || command.startsWith('cast to-ascii -h'):
        case command === 'cast tas' || command.startsWith('cast tas --help') || command.startsWith('cast tas -h'):
        case command === 'cast 2as' || command.startsWith('cast 2as --help') || command.startsWith('cast 2as -h'):
          this.html.renderCommandResult(HelpText.toAsciiHelp);
          return;

        case command === 'cast to-base' || command.startsWith('cast to-base --help') || command.startsWith('cast to-base -h'):
        case command === 'cast tr' || command.startsWith('cast tr --help') || command.startsWith('cast tr -h'):
        case command === 'cast 2r' || command.startsWith('cast 2r --help') || command.startsWith('cast 2r -h'):
          this.html.renderCommandResult(HelpText.toBaseHelp);
          return;

        case command === 'cast to-bytes32' || command.startsWith('cast to-bytes32 --help') || command.startsWith('cast to-bytes32 -h'):
        case command === 'cast tb' || command.startsWith('cast tb --help') || command.startsWith('cast tb -h'):
        case command === 'cast 2b' || command.startsWith('cast 2b --help') || command.startsWith('cast 2b -h'):
          this.html.renderCommandResult(HelpText.toBytes32Help);
          return;

        case command === 'cast to-check-sum-address' || command.startsWith('cast to-check-sum-address --help') || command.startsWith('cast to-check-sum-address -h'):
        case command === 'cast ta' || command.startsWith('cast ta --help') || command.startsWith('cast ta -h'):
        case command === 'cast 2a' || command.startsWith('cast 2a --help') || command.startsWith('cast 2a -h'):
          this.html.renderCommandResult(HelpText.toCheckSumAddressHelp);
          return;

        case command === 'cast to-dec' || command.startsWith('cast to-dec --help') || command.startsWith('cast to-dec -h'):
        case command === 'cast td' || command.startsWith('cast td --help') || command.startsWith('cast td -h'):
        case command === 'cast 2d' || command.startsWith('cast 2d --help') || command.startsWith('cast 2d -h'):
          this.html.renderCommandResult(HelpText.toDecHelp);
          return;

        case command === 'cast to-fixed-point' || command.startsWith('cast to-fixed-point --help') || command.startsWith('cast to-fixed-point -h'):
        case command === 'cast tf' || command.startsWith('cast tf --help') || command.startsWith('cast tf -h'):
        case command === 'cast 2f' || command.startsWith('cast 2f --help') || command.startsWith('cast 2f -h'):
          this.html.renderCommandResult(HelpText.toFixedPointHelp);
          return;

        case command === 'cast to-hex' || command.startsWith('cast to-hex --help') || command.startsWith('cast to-hex -h'):
        case command === 'cast th' || command.startsWith('cast th --help') || command.startsWith('cast th -h'):
        case command === 'cast 2h' || command.startsWith('cast 2h --help') || command.startsWith('cast 2h -h'):
          this.html.renderCommandResult(HelpText.toHexHelp);
          return;

        case command === 'cast to-hexdata' || command.startsWith('cast to-hexdata --help') || command.startsWith('cast to-hexdata -h'):
        case command === 'cast thd' || command.startsWith('cast thd --help') || command.startsWith('cast thd -h'):
        case command === 'cast 2hd' || command.startsWith('cast 2hd --help') || command.startsWith('cast 2hd -h'):
          this.html.renderCommandResult(HelpText.toHexdataHelp);
          return;

        case command === 'cast to-int256' || command.startsWith('cast to-int256 --help') || command.startsWith('cast to-int256 -h'):
        case command === 'cast ti' || command.startsWith('cast ti --help') || command.startsWith('cast ti -h'):
        case command === 'cast 2i' || command.startsWith('cast 2i --help') || command.startsWith('cast 2i -h'):
          this.html.renderCommandResult(HelpText.toInt256Help);
          return;

        case command === 'cast to-rlp' || command.startsWith('cast to-rlp --help') || command.startsWith('cast to-rlp -h'):
          this.html.renderCommandResult(HelpText.toRlpHelp);
          return;

        case command === 'cast to-uint256' || command.startsWith('cast to-uint256 --help') || command.startsWith('cast to-uint256 -h'):
        case command === 'cast tu' || command.startsWith('cast tu --help') || command.startsWith('cast tu -h'):
        case command === 'cast 2u' || command.startsWith('cast 2u --help') || command.startsWith('cast 2u -h'):
          this.html.renderCommandResult(HelpText.toUint256Help);
          return;

        case command === 'cast to-unit' || command.startsWith('cast to-unit --help') || command.startsWith('cast to-unit -h'):
        case command === 'cast tun' || command.startsWith('cast tun --help') || command.startsWith('cast tun -h'):
        case command === 'cast 2un' || command.startsWith('cast 2un --help') || command.startsWith('cast 2un -h'):
          this.html.renderCommandResult(HelpText.toUnitHelp);
          return;

        case command === 'cast to-utf8' || command.startsWith('cast to-utf8 --help') || command.startsWith('cast to-utf8 -h'):
        case command === 'cast tu8' || command.startsWith('cast tu8 --help') || command.startsWith('cast tu8 -h'):
        case command === 'cast 2u8' || command.startsWith('cast 2u8 --help') || command.startsWith('cast 2u8 -h'):
          this.html.renderCommandResult(HelpText.toUtf8Help);
          return;

        case command === 'cast to-wei' || command.startsWith('cast to-wei --help') || command.startsWith('cast to-wei -h'):
        case command === 'cast tw' || command.startsWith('cast tw --help') || command.startsWith('cast tw -h'):
        case command === 'cast 2w' || command.startsWith('cast 2w --help') || command.startsWith('cast 2w -h'):
          this.html.renderCommandResult(HelpText.toWeiHelp);
          return;

        case command.startsWith('cast block-number ') && wantsHelp:
        case command.startsWith('cast bn ') && wantsHelp:
          this.html.renderCommandResult(HelpText.blockNumberHelp);
          return;

        case /^cast\s+(?:block-number|bn)\s*$/.test(command):
          this.html.renderCommandLoading();
          const blockNumber = await node.getVm().then(vm => vm.blockchain.getCanonicalHeadBlock()).then(block => block.header.number);
          this.html.renderCommandResult(blockNumber.toString());
          return;

        case command.startsWith('cast block ') && wantsHelp:
        case command.startsWith('cast bl ') && wantsHelp:
          this.html.renderCommandResult(HelpText.blockHelp);
          return;

        case command === 'cast block': {
          this.html.renderCommandLoading();
          const blockTag = 'latest'
          const blockData = await node.getVm().then(vm => vm.blockchain.getBlockByTag(blockTag)).then(block => block.toJSON());
          this.html.renderCommandResult(JSON.stringify(blockData, null, 2));
          return;
        }
        case command.startsWith('cast block '):
        case command.startsWith('cast bl '): {
          this.html.renderCommandLoading();
          const [blockTag] = CLIParser.parsePositional(args, 1);
          const blockData = await node.getVm().then(vm => getBlock(vm, blockTag)).then(block => block.toJSON());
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
          const request = CallHandler.parse(args);
          if (accessListOnly) request.reportAccessList = true;
          const { trace, ...result } = await CallHandler.execute(node, request);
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
          const { trace, ...result } = await SendHandler.handleSendCommand(node, command)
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
          const chainId = await node.getVm().then(vm => vm.common.id);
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
          const code = await getVmAtBlock(node, block).then(vm => vm.stateManager.getCode(address));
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
          const slot = hexToBytes(numberToHex(BigInt(index), { size: 32 }));
          const value = await getVmAtBlock(node, block).then(vm => vm.stateManager.getStorage(address, slot));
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
