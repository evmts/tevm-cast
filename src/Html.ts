import type { Hex } from "viem";
import type { StructLog, Trace } from "./execution";

/**
 * Represents the HTML elements and rendering methods for the CLI interface.
 * @class
 */
export class Html {
  public readonly networkSelect = document.getElementById('networkSelect')! as HTMLSelectElement;
  public readonly rpcUrlDiv = document.getElementById('rpcUrl')! as HTMLInputElement;
  public readonly networkInfo = document.getElementById('networkInfo')! as HTMLTableElement;
  public readonly chainIdCell = document.getElementById('chainId')! as HTMLTableCellElement;
  public readonly baseFeeCell = document.getElementById('baseFee')! as HTMLTableCellElement;
  public readonly gasLimitCell = document.getElementById('gasLimit')! as HTMLTableCellElement;
  public readonly forkBlockCell = document.getElementById('forkBlock')! as HTMLTableCellElement;
  public readonly commandInput = document.getElementById('commandInput')! as HTMLTextAreaElement;
  public readonly output = document.getElementById('output')! as HTMLPreElement;
  public readonly traceOutput = document.getElementById('traceOutput')!;
  public readonly skeletonLoader = document.getElementById('skeletonLoader')! as HTMLDivElement;
  public readonly helpIcon = document.getElementById('helpIcon')! as HTMLButtonElement;
  public readonly runButton = document.getElementById('runButton')! as HTMLButtonElement;
  public readonly historyDropdown = document.getElementById('historyDropdown')! as HTMLSelectElement;
  public readonly exampleButton = document.getElementById('exampleButton')! as HTMLButtonElement;
  public readonly networkStatus = document.getElementById('networkStatus')!;
  public readonly rpcField = document.getElementById('rpcField')!;
  private readonly copyButton = document.getElementById('copyButton') as HTMLButtonElement;
  private readonly emptyOutput = document.getElementById('emptyOutput')!;
  private copyTimer?: number;
  private copyRequest = 0;

  constructor() {
    this.commandInput.addEventListener('keydown', this.handleCommandEnterKey);
    this.copyButton.addEventListener('click', this.copyOutput);
    this.output.addEventListener('click', () => {
      if (!window.getSelection()?.toString()) void this.copyOutput();
    });
  }

  private resetCopy = (disabled: boolean) => {
    this.copyRequest++;
    window.clearTimeout(this.copyTimer);
    this.copyButton.disabled = disabled;
    this.copyButton.textContent = 'Copy';
  };

  private copyOutput = async () => {
    const text = this.output.textContent;
    if (!text || this.copyButton.disabled) return;
    const request = ++this.copyRequest;
    window.clearTimeout(this.copyTimer);
    try {
      await navigator.clipboard.writeText(text);
      if (request !== this.copyRequest) return;
      this.copyButton.textContent = 'Copied';
      this.copyTimer = window.setTimeout(() => this.resetCopy(false), 1800);
    } catch {
      if (request === this.copyRequest) this.copyButton.textContent = 'Retry copy';
    }
  };

  public readonly renderCommandLoading = () => {
    this.resetCopy(true);
    this.emptyOutput.hidden = true;
    this.output.hidden = true;
    this.traceOutput.hidden = true;
    // Reveal the result area once per submission, keeping keyboard focus in place.
    if (this.skeletonLoader.hidden) {
      this.skeletonLoader.hidden = false;
      this.skeletonLoader.scrollIntoView({ block: 'nearest' });
    }
  };

  public readonly renderCommandResult = (content: string, trace?: Trace) => {
    this.resetCopy(!content);
    this.skeletonLoader.hidden = true;
    this.output.hidden = !content;
    this.emptyOutput.hidden = Boolean(content || trace);
    this.output.dataset.error = String(content.startsWith('Error:'));
    this.traceOutput.replaceChildren();
    this.traceOutput.hidden = !trace;

    if (this.isJson(content)) {
      const highlightedJson = this.syntaxHighlight(content);
      this.output.innerHTML = highlightedJson;
    } else {
      this.output.textContent = content;
    }

    // Render the trace if available
    this.output.scrollTop = 0;
    if (trace) this.renderTrace(trace);
  };

  public readonly renderHistoryDropdown = (history: string[]) => {
    while (this.historyDropdown.options.length > 1) {
      this.historyDropdown.remove(1);
    }
    history.forEach(command => {
      const option = document.createElement('option');
      option.value = command;
      option.textContent = command;
      this.historyDropdown.add(option);
    });
  }

  public readonly focusOnCommandInput = () => {
    this.commandInput.focus({ preventScroll: true });
  };

  private handleCommandEnterKey = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && !event.isComposing && !event.shiftKey) {
      event.preventDefault();
      if (!event.repeat) this.runButton.click();
    }
  };

  private syntaxHighlight(json: string): string {
    json = json.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  
    return json.replace(/("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?)/g, function (match) {
      let cls = 'json-number';
      if (/^"/.test(match)) {
        if (/:$/.test(match)) {
          cls = 'json-key';
        } else {
          cls = 'json-string';
        }
      } else if (/true|false/.test(match)) {
        cls = 'json-boolean';
      } else if (/null/.test(match)) {
        cls = 'json-null';
      }
      return '<span class="' + cls + '">' + match + '</span>';
    });
  }

  private isJson(str: string): boolean {
    try {
      JSON.parse(str);
      return true;
    } catch (e) {
      return false;
    }
  }

  public readonly renderTrace = (trace: Trace) => {
    const views = document.createElement('div');
    views.className = 'trace-views';
    views.setAttribute('role', 'group');
    views.setAttribute('aria-label', 'Trace format');
    const container = document.createElement('div');
    container.className = 'trace-container';
    container.tabIndex = 0;

    const options = ['Formatted', 'JSON', 'Text'] as const;
    const buttons = options.map((label) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.addEventListener('click', () => select(label));
      views.appendChild(button);
      return button;
    });

    const select = (label: typeof options[number]) => {
      buttons.forEach((button) => {
        button.setAttribute('aria-pressed', String(button.textContent === label));
      });
      if (label === 'Formatted') {
        container.replaceChildren(this.createTraceTreeView(trace.structLogs));
      } else {
        const pre = document.createElement('pre');
        pre.textContent = label === 'JSON'
          ? JSON.stringify(trace, (_, value) => typeof value === 'bigint' ? String(value) : value, 2)
          : this.createTraceTextView(trace);
        container.replaceChildren(pre);
      }
      container.scrollTo(0, 0);
    };
    select('Formatted');
    if (trace.truncated) {
      const notice = document.createElement('p');
      notice.textContent = 'Trace truncated at the snapshot limit. Gas and return data reflect the full execution.';
      views.appendChild(notice);
    }
    this.traceOutput.replaceChildren(views, container);
  };

  private createTraceTreeView(structLogs: StructLog[]): HTMLElement {
    const table = document.createElement('table');
    table.className = 'trace-table';

    const thead = table.createTHead();
    const headerRow = thead.insertRow();
    ['PC', 'Gas', 'Op', 'Stack', 'Memory', 'Address' ].forEach(header => {
      const th = document.createElement('th');
      th.textContent = header;
      headerRow.appendChild(th);
    });

    const tbody = table.createTBody();
    structLogs.forEach(log => {
      const row = tbody.insertRow();
      row.className = `depth-${log.depth} op-${log.op.toLowerCase()}`;

      const cells = [log.pc, `${log.gasCost}/${log.gas}`, log.op, log.stack?.join(', '),
        log.memory ? this.formatMemory(String(log.memory)) : '', log.address ? String(log.address) : ''];
      for (const value of cells) row.insertCell().textContent = String(value ?? '');
    });

    return table;
  }

  private createTraceTextView(trace: Trace): string {
    let output = 'Traces:\n';
    // Unwritten memory is zero. Bound the padding across all RETURN and REVERT instructions.
    let remainingBytes = 64 * 1024;

    trace.structLogs.forEach(log => {
      const indent = '  '.repeat(log.depth);
      if (log.op === 'CALL' || log.op === 'STATICCALL' || log.op === 'DELEGATECALL') {
        const prefix = log.depth > 0 ? '├─ ' : '';
        output += `${indent}${prefix}[${log.gasCost}] ${log.op} ${log.stack?.at(-2) ?? ''}\n`;
      } else if (log.op === 'RETURN' || log.op === 'REVERT') {
        const { text, shown } = this.readReturnData(log, remainingBytes);
        remainingBytes -= shown;
        output += `${indent}  └─ ← ${log.op === 'REVERT' ? '[Reverted]' : '[Return]'} ${text}\n`;
      }
    });

    return output + `\nGas used: ${trace.gas}`;
  }

  /** RETURN and REVERT take a memory offset and size from the stack, not the data itself */
  private readReturnData(log: StructLog, remainingBytes: number) {
    const offset = Number(log.stack?.at(-1) ?? 0);
    const size = BigInt(log.stack?.at(-2) ?? 0);
    const shown = Math.min(Number(size), remainingBytes);
    const data = log.memory.slice(2 + offset * 2, 2 + (offset + shown) * 2);
    const suffix = size > shown ? `… [truncated, showing ${shown} of ${size} bytes]` : '';
    return { text: `0x${data.padEnd(shown * 2, '0')}${suffix}`, shown };
  }

  private formatMemory(memory: string): string {
    // this is simple way to remove preceding 0s 
    const trimmedMemory = memory.replace(/^0x0+/, '0x');
    return (trimmedMemory.length > 20 ? trimmedMemory.substring(0, 20) + '...' : trimmedMemory) as Hex;
  }
}
