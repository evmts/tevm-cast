import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { TevmNode } from 'tevm';
import { CommandRunner } from './CommandRunner';
import { EventListeners } from './EventListeners';
import type { Nodes } from './Nodes';
import type { Storage } from './Storage';
import type { Html } from './Html';

class Element {
  handlers = new Map<string, () => Promise<void>>();
  style = { display: '' };
  hidden = false;
  disabled = false;
  textContent = '';
  value = '';
  addEventListener(event: string, handler: () => Promise<void>) { this.handlers.set(event, handler); }
  fire(event: string) { return this.handlers.get(event)!(); }
}

function fixture() {
  const html = {
    networkSelect: new Element(), networkInfo: new Element(), networkStatus: new Element(),
    rpcField: new Element(), rpcUrlDiv: new Element(), commandInput: new Element(),
    helpIcon: new Element(), exampleButton: new Element(), historyDropdown: new Element(),
    runButton: new Element(), output: new Element(), chainIdCell: new Element(),
    baseFeeCell: new Element(), gasLimitCell: new Element(), forkBlockCell: new Element(),
    renderCommandResult(text: string) { html.output.textContent = text; },
    renderCommandLoading() { html.output.textContent = 'loading'; },
    renderHistoryDropdown() {},
  };
  html.networkSelect.value = 'custom';
  html.rpcField.hidden = true;
  let url = 'https://old.example';
  const storage = {
    getStoredHistory: () => [],
    setStoredHistory() {},
    getStoredUrl: async () => url,
  };
  const node = {
    getVm: async () => ({
      common: { id: 42 },
      blockchain: { getCanonicalHeadBlock: async () => ({ header: { number: 8, gasLimit: 30 } }) },
    }),
  } as unknown as TevmNode;
  let attempts = 0;
  const nodes = {
    network: 'mainnet',
    custom: async () => { attempts++; return { node }; },
    tevmDefault: async () => ({ node }),
    clearNode() {},
    updateRpcUrl: async (_network: string, next: string) => { url = next; return { node }; },
  };
  const runner = new CommandRunner(html);
  new EventListeners(nodes as unknown as Nodes, storage as unknown as Storage, html as unknown as Html, runner).addEventListeners();
  const run = (command: string) => {
    html.commandInput.value = command;
    return html.runButton.fire('click');
  };
  return { html, nodes, node, run, attempts: () => attempts };
}

it('shows the initial RPC, keeps help and encoding offline, and connects on the first query', async () => {
  const { html, nodes, run, attempts } = fixture();
  await run('chain-id --help');
  assert.match(html.output.textContent, /Usage: cast chain-id/);
  await run('sig "transfer(address,uint256)"');
  assert.equal(html.output.textContent, '0xa9059cbb');
  assert.equal(attempts(), 0);
  assert.equal(nodes.network, 'custom');
  assert.equal(html.rpcField.hidden, false);
  assert.equal(html.rpcUrlDiv.value, 'https://old.example');
  await run('chain-id');
  assert.equal(attempts(), 1);
  assert.equal(html.output.textContent, '42');
  assert.equal(html.networkStatus.textContent, 'Connected');
  assert.equal(html.forkBlockCell.textContent, '8');
});

it('keeps the initial RPC editable after a failed command and recovers on edit', async () => {
  const { html, nodes, run } = fixture();
  nodes.custom = async () => { throw new Error('offline'); };
  await run('chain-id');
  assert.match(html.output.textContent, /Unable to connect/);
  assert.equal(html.networkStatus.textContent, 'Connection failed');
  assert.equal(html.rpcField.hidden, false);
  html.rpcUrlDiv.value = 'https://new.example';
  await html.rpcUrlDiv.fire('blur');
  assert.equal(html.networkStatus.textContent, 'Connected');
  assert.equal(html.output.textContent, '');
});

it('shows the committed URL after switching away and back during an edit', async () => {
  const { html, node, nodes } = fixture();
  await html.networkSelect.fire('change');
  const edit = Promise.withResolvers<void>();
  const apply = nodes.updateRpcUrl;
  nodes.updateRpcUrl = async (network, url) => { await edit.promise; return apply(network, url); };
  html.rpcUrlDiv.value = 'https://new.example';
  const editing = html.rpcUrlDiv.fire('blur');
  html.networkSelect.value = 'tevmDefault';
  await html.networkSelect.fire('change');
  const waiting = Promise.withResolvers<void>();
  nodes.custom = async () => { waiting.resolve(); await editing; return { node }; };
  html.networkSelect.value = 'custom';
  const returning = html.networkSelect.fire('change');
  await waiting.promise;
  edit.resolve();
  await returning;
  assert.equal(html.rpcUrlDiv.value, 'https://new.example');
  assert.equal(html.networkStatus.textContent, 'Connected');
});

it('leaves an in-progress edit intact when the selected node finishes connecting', async () => {
  const { html, node, nodes } = fixture();
  const started = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<void>();
  nodes.custom = async () => { started.resolve(); await ready.promise; return { node }; };
  const selecting = html.networkSelect.fire('change');
  await started.promise;
  html.rpcUrlDiv.value = 'https://typing.example';
  ready.resolve();
  await selecting;
  assert.equal(html.rpcUrlDiv.value, 'https://typing.example');
});

for (const action of ['help', 'network']) {
  it(`ignores late command output after a newer ${action} request`, async () => {
    const { html, node, run } = fixture();
    await html.networkSelect.fire('change');
    const started = Promise.withResolvers<void>();
    const vm = await node.getVm();
    const pending = Promise.withResolvers<typeof vm>();
    node.getVm = () => { started.resolve(); return pending.promise; };
    const query = run('chain-id');
    await started.promise;
    if (action === 'help') {
      await html.helpIcon.fire('click');
    } else {
      html.networkSelect.value = 'tevmDefault';
      node.getVm = async () => vm;
      await html.networkSelect.fire('change');
      await run('sig "transfer(address,uint256)"');
    }
    pending.resolve(vm);
    await query;
    assert.match(html.output.textContent, action === 'help' ? /Usage: cast <COMMAND>/ : /^0xa9059cbb$/);
    assert.equal(html.runButton.disabled, false);
  });
}

it('does not replace new help with an older connection error', async () => {
  const { html, nodes } = fixture();
  const pending = Promise.withResolvers<{node: TevmNode}>();
  nodes.custom = () => pending.promise;
  const connecting = html.networkSelect.fire('change');
  await html.helpIcon.fire('click');
  pending.reject(new Error('unreachable'));
  await connecting;
  assert.equal(html.networkStatus.textContent, 'Connection failed');
  assert.match(html.output.textContent, /Usage: cast <COMMAND>/);
});

for (const succeeds of [true, false]) {
  it(`keeps a newer draft when the previous RPC edit ${succeeds ? 'connects' : 'fails'}`, async () => {
    const { html, nodes } = fixture();
    await html.networkSelect.fire('change');
    const first = Promise.withResolvers<void>();
    const apply = nodes.updateRpcUrl;
    const submitted: string[] = [];
    nodes.updateRpcUrl = async (network, url) => {
      submitted.push(url);
      if (submitted.length === 1) await first.promise;
      return apply(network, url);
    };
    html.rpcUrlDiv.value = 'https://first.example';
    const editing = html.rpcUrlDiv.fire('blur');
    html.rpcUrlDiv.value = ' https://draft.example ';
    if (succeeds) first.resolve();
    else first.reject(new Error('offline'));
    await editing;
    assert.equal(html.rpcUrlDiv.value, ' https://draft.example ');
    assert.equal(html.networkStatus.textContent, succeeds ? 'Connected' : 'Connection failed');
    await html.rpcUrlDiv.fire('blur');
    assert.deepEqual(submitted, ['https://first.example', 'https://draft.example']);
    assert.equal(html.rpcUrlDiv.value, 'https://draft.example');
    assert.equal(html.networkStatus.textContent, 'Connected');
  });
}

it('discards an old RPC result after switching endpoints on the same network', async () => {
  const { html, nodes, node, run } = fixture();
  await html.networkSelect.fire('change');
  const vm = await node.getVm();
  const started = Promise.withResolvers<void>();
  const slow = Promise.withResolvers<typeof vm>();
  node.getVm = () => { started.resolve(); return slow.promise; };
  const oldQuery = run('chain-id');
  await started.promise;

  const next = { getVm: async () => ({ ...vm, common: { id: 77 } }) } as unknown as TevmNode;
  nodes.updateRpcUrl = async () => ({ node: next });
  html.rpcUrlDiv.value = 'https://next.example';
  await html.rpcUrlDiv.fire('blur');
  assert.equal(html.runButton.disabled, false);
  assert.equal(html.exampleButton.disabled, false);
  assert.equal(html.chainIdCell.textContent, '77');
  slow.resolve(vm);
  await oldQuery;
  assert.equal(html.output.textContent, '');
  assert.equal(html.runButton.disabled, false);
});

it('keeps a query started after the RPC edit even if the field blurs again unchanged', async () => {
  const { html, nodes, node, run } = fixture();
  await html.networkSelect.fire('change');
  const ready = Promise.withResolvers<{node: TevmNode}>();
  nodes.updateRpcUrl = nodes.custom = () => ready.promise;
  html.rpcUrlDiv.value = 'https://next.example';
  const editing = html.rpcUrlDiv.fire('blur');
  const query = run('chain-id');
  ready.resolve({ node });
  await editing;
  await html.rpcUrlDiv.fire('blur');
  await query;
  assert.equal(html.output.textContent, '42');
  assert.equal(html.runButton.disabled, false);
});
