import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CommandRunner } from './CommandRunner';
import { EventListeners } from './EventListeners';
import { LazyTevm } from './LazyTevm';
import { Nodes } from './Nodes';
import { DEFAULT_CUSTOM_RPC_URL, Storage } from './Storage';

const EMPTY_TRIE_ROOT = '0x56e81f171bcc55a6ff8345e692c0f86e5b48e01b996cadc001622fb5e363b421';
const EMPTY_UNCLES_HASH = '0x1dcc4de8dec75d7aab85b567b6ccd41ad312451b948a7413f0a142fd40d49347';

type MockRpcServerOptions = {
  chainId: number;
  blockNumber: number;
  gasLimit?: number;
  baseFeePerGas?: number;
  failAll?: boolean;
};

type StartedRpcServer = {
  url: string;
  methodsCalled: string[];
  close: () => Promise<void>;
};

async function startLocalJsonRpcServer(opts: MockRpcServerOptions): Promise<StartedRpcServer> {
  const methodsCalled: string[] = [];
  const chainIdHex = `0x${opts.chainId.toString(16)}`;
  const blockNumberHex = `0x${opts.blockNumber.toString(16)}`;
  const gasLimitHex = `0x${(opts.gasLimit ?? 30_000_000).toString(16)}`;
  const baseFeeHex = `0x${(opts.baseFeePerGas ?? 1_000_000_000).toString(16)}`;
  const blockHash = `0x${opts.chainId.toString(16).padStart(64, '0')}`;

  const block = {
    number: blockNumberHex,
    hash: blockHash,
    parentHash: `0x${'00'.repeat(32)}`,
    nonce: '0x0000000000000000',
    sha3Uncles: EMPTY_UNCLES_HASH,
    logsBloom: `0x${'00'.repeat(256)}`,
    transactionsRoot: EMPTY_TRIE_ROOT,
    stateRoot: EMPTY_TRIE_ROOT,
    receiptsRoot: EMPTY_TRIE_ROOT,
    miner: `0x${'00'.repeat(20)}`,
    difficulty: '0x0',
    totalDifficulty: '0x0',
    extraData: '0x',
    size: '0x200',
    gasLimit: gasLimitHex,
    gasUsed: '0x0',
    timestamp: '0x66000000',
    baseFeePerGas: baseFeeHex,
    mixHash: `0x${'00'.repeat(32)}`,
    withdrawalsRoot: EMPTY_TRIE_ROOT,
    blobGasUsed: '0x0',
    excessBlobGas: '0x0',
    parentBeaconBlockRoot: `0x${'00'.repeat(32)}`,
    transactions: [],
    uncles: [],
    withdrawals: [],
  };

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      if (opts.failAll) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'RPC unavailable' } }));
        return;
      }

      const parsed = JSON.parse(body);
      const requests = Array.isArray(parsed) ? parsed : [parsed];
      const responses = requests.map((rpcReq: { id: number; method: string }) => {
        methodsCalled.push(rpcReq.method);
        switch (rpcReq.method) {
          case 'eth_chainId':
            return { jsonrpc: '2.0', id: rpcReq.id, result: chainIdHex };
          case 'eth_blockNumber':
            return { jsonrpc: '2.0', id: rpcReq.id, result: blockNumberHex };
          case 'eth_getBlockByNumber':
          case 'eth_getBlockByHash':
            return { jsonrpc: '2.0', id: rpcReq.id, result: block };
          case 'eth_getBalance':
          case 'eth_getTransactionCount':
            return { jsonrpc: '2.0', id: rpcReq.id, result: '0x0' };
          case 'eth_getCode':
            return { jsonrpc: '2.0', id: rpcReq.id, result: '0x' };
          case 'eth_getStorageAt':
            return { jsonrpc: '2.0', id: rpcReq.id, result: `0x${'00'.repeat(32)}` };
          default:
            return {
              jsonrpc: '2.0',
              id: rpcReq.id,
              error: { code: -32601, message: `Unsupported method: ${rpcReq.method}` },
            };
        }
      });

      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(Array.isArray(parsed) ? responses : responses[0]));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${address.port}`,
    methodsCalled,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

function createMemoryLocalStorage() {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  } satisfies globalThis.Storage;
}

class FakeElement {
  public value = '';
  public textContent: string | null = '';
  public innerHTML = '';
  public style: Record<string, string> = { display: 'none' };
  public selectedIndex = 0;
  public lastBlurPromise: Promise<void> = Promise.resolve();
  private listeners = new Map<string, Array<(event: any) => any>>();

  addEventListener(type: string, listener: (event: any) => any) {
    const existing = this.listeners.get(type) ?? [];
    existing.push(listener);
    this.listeners.set(type, existing);
  }

  async dispatch(type: string, event: Record<string, unknown> = {}) {
    const existing = this.listeners.get(type) ?? [];
    for (const listener of existing) {
      await listener(event);
    }
  }

  blur() {
    this.lastBlurPromise = this.dispatch('blur');
    return this.lastBlurPromise;
  }

  async click() {
    await this.dispatch('click');
  }
}

describe('Custom RPC URL support', () => {
  const servers: StartedRpcServer[] = [];
  const originalLocalStorage = globalThis.localStorage;

  beforeEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: createMemoryLocalStorage(),
      configurable: true,
      writable: true,
    });
  });

  afterEach(async () => {
    while (servers.length > 0) {
      const server = servers.pop()!;
      await server.close();
    }
    Object.defineProperty(globalThis, 'localStorage', {
      value: originalLocalStorage,
      configurable: true,
      writable: true,
    });
  });

  it('includes a Custom option in index.html networkSelect', () => {
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const htmlPath = path.resolve(currentDir, '../index.html');
    const htmlContent = fs.readFileSync(htmlPath, 'utf8');
    assert.match(htmlContent, /<option\s+value="custom">Custom<\/option>/);
  });

  it('provides a node handler for every selectable network', () => {
    const markup = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    const selector = markup.match(/<select id="networkSelect">([\s\S]*?)<\/select>/)?.[1] ?? '';
    const networks = Array.from(selector.matchAll(/<option value="([^"]+)"/g), match => match[1]);
    assert.ok(networks.includes('tevmDefault'));
    for (const name of networks) {
      assert.equal(typeof Nodes.prototype[name as keyof Nodes], 'function', name);
    }
  });

  it('defaults custom RPC URL in Storage to mainnet Alchemy URL and persists updates in localStorage', async () => {
    const storage = new Storage();

    const defaultCustomUrl = await storage.getStoredUrl('custom');
    const defaultMainnetUrl = await storage.getStoredUrl('mainnet');
    assert.equal(defaultCustomUrl, DEFAULT_CUSTOM_RPC_URL);
    assert.equal(defaultCustomUrl, defaultMainnetUrl);

    const customLocalRpc = 'http://127.0.0.1:8545';
    await storage.setStoredUrl('custom', customLocalRpc);

    assert.equal(globalThis.localStorage.getItem('rpcUrl_custom'), customLocalRpc);
    assert.equal(await storage.getStoredUrl('custom'), customLocalRpc);
    assert.equal(await storage.getStoredUrl('mainnet'), defaultMainnetUrl);
  });

  it('creates a custom Tevm node without passing common and detects chainId from the custom RPC', async () => {
    const unknownChainId = 123456;
    const rpcServer = await startLocalJsonRpcServer({
      chainId: unknownChainId,
      blockNumber: 42,
      gasLimit: 25_000_000,
      baseFeePerGas: 2_000_000_000,
    });
    servers.push(rpcServer);

    const storage = new Storage();
    await storage.setStoredUrl('custom', rpcServer.url);

    const originalCreateTevmNode = LazyTevm.createTevmNode;
    let capturedOptions: Record<string, unknown> | undefined;
    LazyTevm.createTevmNode = async (params) => {
      capturedOptions = params as Record<string, unknown>;
      return originalCreateTevmNode(params);
    };

    try {
      const nodes = new Nodes(storage, 'custom');
      const entry = await nodes.custom();

      assert.equal(entry.common, undefined);
      assert.ok(capturedOptions !== undefined, 'expected LazyTevm.createTevmNode to be called');
      assert.equal('common' in capturedOptions, false, 'custom node must not pass common option');

      await entry.node.ready();
      const vm = await entry.node.getVm();
      const headBlock = await vm.blockchain.getCanonicalHeadBlock();

      assert.equal(vm.common.id, unknownChainId);
      assert.equal(headBlock.header.number, 42n);
      assert.equal(headBlock.header.gasLimit, 25_000_000n);
      assert.equal(headBlock.header.baseFeePerGas, 2_000_000_000n);
      assert.ok(rpcServer.methodsCalled.includes('eth_chainId'));
      assert.ok(rpcServer.methodsCalled.includes('eth_blockNumber'));
    } finally {
      LazyTevm.createTevmNode = originalCreateTevmNode;
    }
  });

  it('updates the custom node cleanly on updateRpcUrl and preserves previous node/url on failure', async () => {
    const rpcA = await startLocalJsonRpcServer({ chainId: 31337, blockNumber: 10 });
    const rpcB = await startLocalJsonRpcServer({ chainId: 999999, blockNumber: 77 });
    const badRpc = await startLocalJsonRpcServer({ chainId: 1, blockNumber: 1, failAll: true });
    servers.push(rpcA, rpcB, badRpc);

    const storage = new Storage();
    await storage.setStoredUrl('custom', rpcA.url);
    const nodes = new Nodes(storage, 'custom');

    const initial = await nodes.custom();
    await initial.node.ready();
    assert.equal((await initial.node.getVm()).common.id, 31337);

    // Update to second valid custom RPC URL
    const updated = await nodes.updateRpcUrl('custom', rpcB.url);
    assert.equal(updated.common, undefined);
    assert.equal((await updated.node.getVm()).common.id, 999999);
    assert.equal(await storage.getStoredUrl('custom'), rpcB.url);
    assert.equal((await nodes.custom()).node, updated.node);

    // Attempt update to failing RPC URL -> must reject and preserve rpcB + previous working node
    await assert.rejects(() => nodes.updateRpcUrl('custom', badRpc.url));
    assert.equal(await storage.getStoredUrl('custom'), rpcB.url);
    assert.equal((await nodes.custom()).node, updated.node);
    assert.equal((await (await nodes.custom()).node.getVm()).common.id, 999999);
  });

  it('wires network selection and RPC URL editing cleanly in EventListeners for custom network', { timeout: 15_000 }, async () => {
    const mainnetRpc = await startLocalJsonRpcServer({ chainId: 1, blockNumber: 20_000_000, gasLimit: 30_000_000, baseFeePerGas: 1_000_000_000 });
    const rpcA = await startLocalJsonRpcServer({ chainId: 424242, blockNumber: 123, gasLimit: 30_000_000, baseFeePerGas: 1_500_000_000 });
    const rpcB = await startLocalJsonRpcServer({ chainId: 535353, blockNumber: 456, gasLimit: 15_000_000, baseFeePerGas: 3_000_000_000 });
    const badRpc = await startLocalJsonRpcServer({ chainId: 1, blockNumber: 1, failAll: true });
    servers.push(mainnetRpc, rpcA, rpcB, badRpc);

    const storage = new Storage();
    await storage.setStoredUrl('mainnet', mainnetRpc.url);
    await storage.setStoredUrl('custom', rpcA.url);
    const nodes = new Nodes(storage, 'mainnet');

    const networkSelect = new FakeElement();
    const rpcUrlDiv = new FakeElement();
    const networkInfo = new FakeElement();
    const chainIdCell = new FakeElement();
    const baseFeeCell = new FakeElement();
    const gasLimitCell = new FakeElement();
    const forkBlockCell = new FakeElement();
    const output = new FakeElement();

    const fakeHtml = {
      networkSelect,
      networkStatus: new FakeElement(),
      rpcField: { hidden: true },
      rpcUrlDiv,
      networkInfo,
      chainIdCell,
      baseFeeCell,
      gasLimitCell,
      forkBlockCell,
      commandInput: new FakeElement(),
      output,
      traceOutput: new FakeElement(),
      skeletonLoader: new FakeElement(),
      helpIcon: new FakeElement(),
      runButton: new FakeElement(),
      historyDropdown: new FakeElement(),
      exampleButton: new FakeElement(),
      renderCommandResult(content: string) {
        output.textContent = content;
      },
      renderHistoryDropdown() {},
      addEnterKeyListener() {},
    };

    const fakeRunner = {
      runCommand: async () => {},
    };

    const listeners = new EventListeners(nodes, storage, fakeHtml as any, fakeRunner as any);
    listeners.addEventListeners();

    // Help must work before a network is selected.
    await fakeHtml.helpIcon.dispatch('click');
    assert.match(output.textContent, /Usage: cast/);

    // Select custom network
    networkSelect.value = 'custom';
    await networkSelect.dispatch('change');

    assert.equal(nodes.network, 'custom');
    assert.equal(rpcUrlDiv.value, rpcA.url);
    assert.equal(fakeHtml.rpcField.hidden, false);
    assert.equal(fakeHtml.networkStatus.textContent, 'Connected');
    assert.equal(rpcUrlDiv.style.display, 'block');
    assert.equal(networkInfo.style.display, 'table');
    assert.equal(chainIdCell.textContent, (424242).toLocaleString());
    assert.equal(forkBlockCell.textContent, (123).toLocaleString());

    // Change RPC URL via Enter key -> blurs and connects to rpcB
    rpcUrlDiv.value = rpcB.url;
    let prevented = false;
    await rpcUrlDiv.dispatch('keydown', {
      key: 'Enter',
      preventDefault() {
        prevented = true;
      },
    });
    await rpcUrlDiv.lastBlurPromise;
    assert.equal(prevented, true);
    assert.equal(await storage.getStoredUrl('custom'), rpcB.url);
    assert.equal(chainIdCell.textContent, (535353).toLocaleString());
    assert.equal(forkBlockCell.textContent, (456).toLocaleString());

    // Switch from custom -> mainnet -> custom and verify URL and chain info switch cleanly
    networkSelect.value = 'mainnet';
    await networkSelect.dispatch('change');
    assert.equal(nodes.network, 'mainnet');
    assert.equal(rpcUrlDiv.value, mainnetRpc.url);
    assert.equal(chainIdCell.textContent, (1).toLocaleString());
    assert.equal(forkBlockCell.textContent, (20_000_000).toLocaleString());

    networkSelect.value = 'custom';
    await networkSelect.dispatch('change');
    assert.equal(nodes.network, 'custom');
    assert.equal(rpcUrlDiv.value, rpcB.url);
    assert.equal(chainIdCell.textContent, (535353).toLocaleString());
    assert.equal(forkBlockCell.textContent, (456).toLocaleString());

    // Enter broken RPC URL -> reverts input to rpcB and displays error
    rpcUrlDiv.value = badRpc.url;
    await rpcUrlDiv.blur();
    assert.equal(rpcUrlDiv.value, rpcB.url);
    assert.equal(await storage.getStoredUrl('custom'), rpcB.url);
    assert.match(output.textContent ?? '', /Unable to connect to the network/);
  });

  it('keeps RPC input visible on initial connection error, recovers on edit, and executes cast commands on custom node', { timeout: 15_000 }, async () => {
    const badRpc = await startLocalJsonRpcServer({ chainId: 1, blockNumber: 1, failAll: true });
    const goodRpc = await startLocalJsonRpcServer({ chainId: 777777, blockNumber: 888 });
    servers.push(badRpc, goodRpc);

    const storage = new Storage();
    await storage.setStoredUrl('custom', badRpc.url);
    const nodes = new Nodes(storage, 'mainnet');

    const networkSelect = new FakeElement();
    const rpcUrlDiv = new FakeElement();
    const networkInfo = new FakeElement();
    const chainIdCell = new FakeElement();
    const baseFeeCell = new FakeElement();
    const gasLimitCell = new FakeElement();
    const forkBlockCell = new FakeElement();
    const output = new FakeElement();

    const fakeHtml = {
      networkSelect,
      networkStatus: new FakeElement(),
      rpcField: { hidden: true },
      rpcUrlDiv,
      networkInfo,
      chainIdCell,
      baseFeeCell,
      gasLimitCell,
      forkBlockCell,
      commandInput: new FakeElement(),
      output,
      traceOutput: new FakeElement(),
      skeletonLoader: new FakeElement(),
      helpIcon: new FakeElement(),
      runButton: new FakeElement(),
      historyDropdown: new FakeElement(),
      exampleButton: new FakeElement(),
      renderCommandLoading() {},
      renderCommandResult(content: string) {
        output.textContent = content;
      },
      renderHistoryDropdown() {},
      addEnterKeyListener() {},
    };

    const runner = new CommandRunner(fakeHtml as any);
    const listeners = new EventListeners(nodes, storage, fakeHtml as any, runner);
    listeners.addEventListeners();

    // Selecting custom with a dead stored URL must still expose the RPC input so the user can fix it
    networkSelect.value = 'custom';
    await networkSelect.dispatch('change');
    assert.equal(rpcUrlDiv.style.display, 'block');
    assert.equal(rpcUrlDiv.value, badRpc.url);
    assert.equal(networkInfo.style.display, 'none');
    assert.match(output.textContent ?? '', /Unable to connect to the network/);

    // Updating the RPC URL recovers cleanly and clears the error
    rpcUrlDiv.value = goodRpc.url;
    await rpcUrlDiv.blur();
    assert.equal(networkInfo.style.display, 'table');
    assert.equal(chainIdCell.textContent, (777777).toLocaleString());
    assert.equal(forkBlockCell.textContent, (888).toLocaleString());
    assert.equal(output.textContent, '');

    // Cast commands execute against the custom node without common
    const { node } = await nodes.custom();
    for (const command of ['cast chain-id', 'cast ci', 'cast cid']) {
      await runner.runCommand(node, command);
      assert.equal(output.textContent, '777777', command);
    }
    for (const command of ['cast block-number', 'cast bn', 'cast  bn', 'cast\tbn']) {
      await runner.runCommand(node, command);
      assert.equal(output.textContent, '888', command);
    }
    for (const name of ['chain-id', 'ci', 'cid', 'block-number', 'bn', 'gas-price', 'gp']) {
      const command = `cast ${name}foo`;
      await runner.runCommand(node, command);
      assert.equal(output.textContent, `Error: Unknown command: ${command}. Try running cast --help`);
    }
  });
});
