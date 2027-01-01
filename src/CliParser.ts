import {
  type AbiEvent,
  type AbiFunction,
  type AbiParameter,
  type Address,
  type Hex,
  encodeFunctionData,
  getAddress,
  isAddress,
  isHex,
  parseAbiItem,
} from "viem";

/** Aliases advertised by `cast --help` that map onto another command name */
const commandAliases = new Map([
  ['al', 'access-list'],
  ['ba', 'base-fee'],
  ['basefee', 'base-fee'],
  ['bl', 'block'],
  ['c', 'call'],
  ['fee', 'base-fee'],
  ['l', 'logs'],
  ['n', 'nonce'],
  ['r', 'receipt'],
  ['s', 'sig'],
  ['st', 'storage'],
]);

export type OptionSpec = {
  /** Tokens starting inside quotes are literal, even if they resemble options. */
  literal?: (index: number) => boolean;
  /** Options that take no value, such as `--trace` */
  flags?: readonly string[];
  /** Options that take a value, such as `--from <ADDRESS>` */
  values?: readonly string[];
  /** Short spellings, such as `-f` for `from` */
  short?: Readonly<Record<string, string>>;
};

export class CLIParser {
  /** BigInt treats an empty string as zero, which is never an explicit CLI quantity. */
  public static parseInteger(value: string, name: string): bigint {
    if (!value.trim()) throw new Error(`Missing value for ${name}`);
    return BigInt(value);
  }

  public static parseBlockTag(tag: string): Hex | bigint | 'latest' {
    if (!tag.trim()) throw new Error('Missing value for block');
    if (tag.startsWith('0x')) {
      return tag as Hex;
    }
    if (['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'].includes(tag[0])) {
      return BigInt(tag);
    }
    return (tag ?? 'latest') as 'latest';
  }

  /** Collapses whitespace around the command name and expands its alias */
  public static normalizeCommand(command: string): string {
    return command
      .trim()
      .replace(/^cast\s+(\S+)\s*/, (_, name) => `cast ${commandAliases.get(name) ?? name} `)
      .trimEnd();
  }

  /** Splits a command the way a shell would, so quoted arguments keep their spaces and lose their quotes */
  public static tokenize(command: string, quoted = new Set<number>()): string[] {
    const tokens: string[] = [];
    let current: string | undefined;
    let quote: string | undefined;
    for (let i = 0; i < command.length; i++) {
      const char = command[i];
      if (quote) {
        if (char === '\\' && (command[i + 1] === quote || command[i + 1] === '\\')) current += command[++i];
        else if (char === quote) quote = undefined;
        else current += char;
      } else if (char === '"' || char === "'") {
        if (current === undefined) quoted.add(tokens.length);
        quote = char;
        current ??= '';
      } else if (/\s/.test(char)) {
        if (current !== undefined) tokens.push(current);
        current = undefined;
      } else {
        current = (current ?? '') + char;
      }
    }
    if (quote) throw new Error(`Missing closing ${quote} in command`);
    if (current !== undefined) tokens.push(current);
    return tokens;
  }

  public static commandArguments(command: string) {
    const quoted = new Set<number>();
    const args = CLIParser.tokenize(command, quoted).slice(2);
    const literal = (index: number) => quoted.has(index + 2);
    const wantsHelp = args.some((arg, i) => !literal(i) && (arg === '--help' || arg === '-h'));
    return { args, literal, wantsHelp };
  }

  /** Separates options, wherever they appear, from positional arguments */
  public static parseArguments(tokens: readonly string[], { flags = [], values = [], short = {}, literal }: OptionSpec) {
    const positional: string[] = [];
    const options = new Map<string, string>();
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (literal?.(i)) {
        positional.push(token);
        continue;
      }
      let name = Object.entries(short).find(([alias]) => alias === token)?.[1];
      let inlineValue: string | undefined;
      if (name === undefined && token.startsWith('--')) {
        const separator = token.indexOf('=');
        name = separator === -1 ? token.slice(2) : token.slice(2, separator);
        inlineValue = separator === -1 ? undefined : token.slice(separator + 1);
      }
      if (name === undefined) {
        positional.push(token);
      } else if (flags.includes(name) && inlineValue === undefined) {
        options.set(name, 'true');
      } else if (values.includes(name)) {
        const value = inlineValue ?? tokens[++i];
        if (value === undefined) throw new Error(`Missing value for --${name}`);
        options.set(name, value);
      } else {
        throw new Error(`Unknown option: ${token}`);
      }
    }
    return { positional, options };
  }

  /** For commands without options. Rejects leftovers, so that an unsupported `--block` is not silently ignored. */
  public static parsePositional(tokens: readonly string[], max: number): string[] {
    const { positional } = CLIParser.parseArguments(tokens, {});
    if (positional.length > max) throw new Error(`Unexpected argument: ${positional[max]}`);
    return positional;
  }

  /** For commands that read account state, at the head or at the block given by `--block` */
  public static parseStateQuery(tokens: readonly string[], max: number) {
    const { positional, options } = CLIParser.parseArguments(tokens, {
      values: ['block'],
      short: { '-B': 'block' },
    });
    return { positional: CLIParser.parsePositional(positional, max), block: options.get('block') };
  }

  /** Rejects anything but a full address. Tevm pads shorter hex into a different address. */
  public static parseAddress(value: string): Address {
    if (!isAddress(value, { strict: false })) throw new Error(`Invalid address: ${value}`);
    return getAddress(value);
  }

  /** Parses `name(inputs)`, `name(inputs)(outputs)` or `name(inputs) returns (outputs)` */
  public static parseFunction(signature: string): AbiFunction {
    const [, name, rest] = signature.trim().match(/^(?:function\s+)?([A-Za-z_$][\w$]*)\s*(\(.*)$/s) ?? [];
    let depth = 0;
    let end = 0;
    for (const char of rest ?? '') {
      end++;
      if (char === '(') depth++;
      if (char === ')') depth--;
      if (depth === 0) break;
    }
    const outputs = rest
      ?.slice(end)
      .trim()
      .match(/^(?:(?:external|public|view|pure|payable|nonpayable)\b\s*)*(?:(?:returns\s*)?(\(.*\)))?$/s);
    if (!name || !outputs || depth !== 0) throw new Error(`Invalid function signature: ${signature}`);
    const returns = outputs[1] && !/^\(\s*\)$/.test(outputs[1]) ? ` returns ${outputs[1]}` : '';
    return parseAbiItem(`function ${name}${rest.slice(0, end)}${returns}` as string) as AbiFunction;
  }

  /** Parses an event signature. Without `indexed` markers every parameter can be filtered on. */
  public static parseEvent(signature: string): AbiEvent {
    const event = parseAbiItem(`event ${signature.trim().replace(/^event\s+/, '')}` as string) as AbiEvent;
    if (event.inputs.some((input) => input.indexed)) return event;
    return { ...event, inputs: event.inputs.map((input) => ({ ...input, indexed: true })) };
  }

  /** Converts command line text into the values viem expects for the given ABI types */
  public static parseValues(inputs: readonly AbiParameter[], values: readonly string[]): unknown[] {
    if (inputs.length !== values.length) {
      throw new Error(`Expected ${inputs.length} arguments, but got ${values.length}`);
    }
    return inputs.map((input, index) => CLIParser.parseValue(input, values[index]));
  }

  public static parseValue(input: AbiParameter, value: string): unknown {
    const array = input.type.match(/^(.*)\[\d*\]$/s);
    if (array) {
      const item = { ...input, type: array[1] } as AbiParameter;
      return CLIParser.splitGroup(value, '[', ']').map((entry) => CLIParser.parseValue(item, entry));
    }
    if ('components' in input) {
      return CLIParser.parseValues(input.components, CLIParser.splitGroup(value, '(', ')'));
    }
    if (input.type === 'bool') {
      if (value !== 'true' && value !== 'false') throw new Error(`Invalid bool: ${value}`);
      return value === 'true';
    }
    if (/^u?int/.test(input.type)) {
      return CLIParser.parseInteger(value, input.type);
    }
    if (input.type.startsWith('bytes') && !isHex(value)) {
      throw new Error(`Invalid ${input.type}: ${value}. Expected 0x-prefixed hex`);
    }
    return value;
  }

  /** ABI-encodes a call. Without a signature the calldata is empty, as for a plain transfer. */
  public static encodeCall(signature: string | undefined, values: readonly string[]): Hex {
    if (signature === undefined) return '0x';
    const abiItem = CLIParser.parseFunction(signature);
    return encodeFunctionData({
      abi: [abiItem],
      functionName: abiItem.name,
      args: CLIParser.parseValues(abiItem.inputs, values),
    });
  }

  /** Formats a decoded value, keeping array and struct boundaries */
  public static formatValue(output: AbiParameter, value: any, nested = false): string {
    const array = output.type.match(/^(.*)\[\d*\]$/s);
    if (array) {
      const item = { ...output, type: array[1] } as AbiParameter;
      return `[${value.map((entry: unknown) => CLIParser.formatValue(item, entry, true)).join(', ')}]`;
    }
    if ('components' in output) {
      const entries = output.components.map((component, index) =>
        CLIParser.formatValue(component, Array.isArray(value) ? value[index] : value[component.name!], true),
      );
      return `(${entries.join(', ')})`;
    }
    if (nested && output.type === 'string' && (!value || value.trim() !== value || /[\[\](),'"\\]/.test(value))) {
      return '"' + value.replace(/["\\]/g, '\\$&') + '"';
    }
    return String(value);
  }

  /** Splits `[a,b]` or `(a,b)` on its top-level commas */
  private static splitGroup(value: string, open: string, close: string): string[] {
    const text = value.trim();
    if (!text.startsWith(open) || !text.endsWith(close)) {
      throw new Error(`Expected a value like ${open}a,b${close}, but got ${value}`);
    }
    const body = text.slice(1, -1).trim();
    if (!body) return [];
    const items: string[] = [];
    let start = 0;
    let depth = 0;
    let quote: string | undefined;
    for (let i = 0; i < body.length; i++) {
      const char = body[i];
      if (quote) {
        if (char === '\\' && (body[i + 1] === quote || body[i + 1] === '\\')) i++;
        else if (char === quote) quote = undefined;
        continue;
      }
      if (char === '"' || char === "'") {
        quote = char;
        continue;
      }
      if (char === '[' || char === '(') depth++;
      if (char === ']' || char === ')') depth--;
      if (char === ',' && depth === 0) {
        items.push(body.slice(start, i));
        start = i + 1;
      }
    }
    if (depth !== 0 || quote) throw new Error(`Unbalanced value: ${value}`);
    items.push(body.slice(start));
    // Leave quotes inside nested groups intact until their own split.
    return items.map((item) => {
      const token = item.trim();
      const first = token[0];
      if ((first !== '"' && first !== "'") || !token.endsWith(first)) return token;
      return token.slice(1, -1).replace(/\\(["'\\])/g, (escaped, char) =>
        char === first || char === '\\' ? char : escaped,
      );
    });
  }
}
