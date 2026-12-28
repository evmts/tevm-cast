import { type Hex, encodeAbiParameters, formatUnits, hexToBytes, padHex, parseEther, toRlp } from 'viem';
import { CLIParser } from './CliParser';
import { HelpText } from './HelpText';

function hex(input: string): Hex {
  const digits = input.replace(/^0x/i, '');
  if (!/^[0-9a-f]*$/i.test(digits) || (!digits && !input)) throw new Error('Expected hex data');
  return `0x${digits.toLowerCase()}`;
}

function bytes(input: string): Hex {
  const value = hex(input);
  if (value.length % 2) throw new Error('Expected whole bytes of hex data');
  return value;
}

function text(input: string, ascii = false): string {
  const data = hexToBytes(bytes(input));
  if (ascii && data.some(byte => byte > 127)) throw new Error('Expected ASCII bytes');
  // TextDecoder drops a leading byte order mark unless told to keep it.
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
}

function base(input: string): number {
  const names = new Map([['bin', 2], ['oct', 8], ['dec', 10], ['hex', 16]]);
  const radix = names.get(input.toLowerCase()) ?? Number(input);
  if (!Number.isInteger(radix) || radix < 2 || radix > 36) throw new Error('Expected a base between 2 and 36');
  return radix;
}

/** Parse digits without routing potentially 256-bit values through Number. */
function convertBase(value: string, from: string, to: string): string {
  const radix = base(from);
  const target = base(to);
  const sign = value.startsWith('-') ? '-' : '';
  let digits = value.slice(sign.length).toLowerCase();
  const prefixes = new Map([[2, '0b'], [8, '0o'], [16, '0x']]);
  const prefix = prefixes.get(radix);
  if (prefix && digits.startsWith(prefix)) digits = digits.slice(prefix.length);
  if (!digits) throw new Error('Expected a number');
  let result = 0n;
  for (const char of digits) {
    const digit = parseInt(char, radix);
    if (!Number.isInteger(digit)) throw new Error(`Invalid base-${radix} digit: ${char}`);
    result = result * BigInt(radix) + BigInt(digit);
  }
  return (result ? sign : '') + (prefixes.get(target) ?? '') + result.toString(target);
}

function ether(value: string, unit: string): string {
  const decimals = new Map([['ether', 18], ['gwei', 9], ['wei', 0]]).get(unit);
  if (decimals === undefined) throw new Error('Expected ether, gwei or wei');
  if (!/^-?(?:\d+(?:\.\d{0,18})?|\.\d{1,18})$/.test(value)) throw new Error('Expected an ETH amount with at most 18 decimals');
  return formatUnits(parseEther(value), decimals);
}

function rlp(...inputs: string[]): Hex {
  if (inputs.length === 1 && inputs[0].startsWith('[')) {
    const items = CLIParser.parseValue({ type: 'bytes[]' }, inputs[0]) as string[];
    return toRlp(items.map(bytes));
  }
  return toRlp(inputs.length === 1 ? bytes(inputs[0]) : inputs.map(bytes));
}

const integer = (value: string) => CLIParser.parseInteger(value, 'number');
type Conversion = {
  names: string[];
  help: string;
  count: number | 'many';
  run: (...args: string[]) => string;
};

const commands: Conversion[] = [
  { names: ['to-ascii', 'tas', '2as'], help: HelpText.toAsciiHelp, count: 1, run: input => text(input, true) },
  { names: ['to-base', 'tr', '2r'], help: HelpText.toBaseHelp, count: 3, run: convertBase },
  { names: ['to-bytes32', 'tb', '2b'], help: HelpText.toBytes32Help, count: 1,
    run: input => padHex(bytes(input), { size: 32, dir: 'right' }) },
  { names: ['to-check-sum-address', 'ta', '2a'], help: HelpText.toCheckSumAddressHelp, count: 1, run: CLIParser.parseAddress },
  { names: ['to-dec', 'td', '2d'], help: HelpText.toDecHelp, count: 1, run: input => integer(input).toString() },
  { names: ['to-fixed-point', 'tf', '2f'], help: HelpText.toFixedPointHelp, count: 2,
    run: (input, places) => {
      const decimals = integer(places);
      if (decimals < 0n || decimals > 255n) throw new Error('Expected 0 to 255 decimals');
      return formatUnits(integer(input), Number(decimals));
    } },
  { names: ['to-hex', 'th', '2h'], help: HelpText.toHexHelp, count: 1,
    run: input => convertBase(integer(input).toString(), '10', '16') },
  { names: ['to-hexdata', 'thd', '2hd'], help: HelpText.toHexdataHelp, count: 1, run: hex },
  { names: ['to-int256', 'ti', '2i'], help: HelpText.toInt256Help, count: 1,
    run: input => encodeAbiParameters([{ type: 'int256' }], [integer(input)]) },
  { names: ['to-rlp'], help: HelpText.toRlpHelp, count: 'many', run: rlp },
  { names: ['to-uint256', 'tu', '2u'], help: HelpText.toUint256Help, count: 1,
    run: input => encodeAbiParameters([{ type: 'uint256' }], [integer(input)]) },
  { names: ['to-unit', 'tun', '2un'], help: HelpText.toUnitHelp, count: 2, run: ether },
  { names: ['to-utf8', 'tu8', '2u8'], help: HelpText.toUtf8Help, count: 1, run: input => text(input) },
  { names: ['to-wei', 'tw', '2w'], help: HelpText.toWeiHelp, count: 1, run: input => ether(input, 'wei') },
];
const conversions = new Map(commands.flatMap(command => command.names.map(name => [name, command] as const)));

export function runConversion(command: string, args: string[], wantsHelp: boolean): string | undefined {
  if (!command.startsWith('cast ')) return;
  const conversion = conversions.get(command.split(' ', 2)[1]);
  if (!conversion) return;
  if (wantsHelp || !args.length) return conversion.help;
  if (conversion.count !== 'many' && args.length !== conversion.count) {
    throw new Error(`Expected ${conversion.count} arguments, but got ${args.length}`);
  }
  return conversion.run(...args);
}
