import type { Storage } from "./Storage";
import type { TevmNode } from 'tevm'
import type { Common } from 'tevm/common'
import { LazyTevm, type CommonNetwork, type SupportedNetwork } from "./LazyTevm";

export type NodeEntry = {
  common?: Common;
  node: TevmNode;
};

export class Nodes implements Record<SupportedNetwork, () => Promise<NodeEntry>> {
  public static createTevmNode = async (rpcUrl: string, common?: Common) => {
    const transport = (await LazyTevm.http(rpcUrl))({});
    await transport.request({ method: 'eth_chainId', params: [] });
    return LazyTevm.createTevmNode(
      common
        ? {
            common,
            fork: { transport },
          }
        : {
            fork: { transport },
          },
    );
  }

  private storage: Storage;
  public network: SupportedNetwork;
  private nodes: Partial<Record<SupportedNetwork, NodeEntry>> = {};
  private pendingNodes: Partial<Record<SupportedNetwork, Promise<NodeEntry>>> = {};
  private pendingRpcUpdates: Partial<Record<SupportedNetwork, PromiseWithResolvers<void>>> = {};

  constructor(storage: Storage, network: SupportedNetwork = 'mainnet') {
    this.storage = storage;
    this.network = network;
  }

  public getCachedNode(network: SupportedNetwork): NodeEntry | undefined {
    return this.nodes[network];
  }

  public clearNode(network: SupportedNetwork): void {
    delete this.nodes[network];
    delete this.pendingNodes[network];
  }

  private async createNodeForNetwork(network: SupportedNetwork, rpcUrl?: string): Promise<NodeEntry> {
    if (network === 'custom') {
      const url = rpcUrl ?? await this.storage.getStoredUrl('custom');
      return {
        node: await Nodes.createTevmNode(url),
      };
    }
    if (network === 'tevmDefault') {
      const common = await LazyTevm.getCommon('tevmDefault');
      return {
        common,
        node: await LazyTevm.createTevmNode({ common }),
      };
    }
    const url = rpcUrl ?? await this.storage.getStoredUrl(network);
    const common = await LazyTevm.getCommon(network);
    return {
      common,
      node: await Nodes.createTevmNode(url, common),
    };
  }

  public async updateRpcUrl(network: SupportedNetwork, rpcUrl: string): Promise<NodeEntry> {
    // Wake queued commands so they follow the latest edit even if the old RPC hangs.
    this.pendingRpcUpdates[network]?.resolve();
    const update = Promise.withResolvers<void>();
    this.pendingRpcUpdates[network] = update;
    try {
      const previousUrl = await this.storage.getStoredUrl(network);
      const url = rpcUrl || previousUrl;
      const existing = this.nodes[network];
      if (url === previousUrl && existing?.node.status === 'READY') return existing;

      const entry = await this.createNodeForNetwork(network, url);
      await entry.node.ready();
      if (this.pendingRpcUpdates[network] === update) {
        await this.storage.setStoredUrl(network, url);
        this.nodes[network] = entry;
        // A node still connecting to the previous URL must not replace this one
        delete this.pendingNodes[network];
      }
      return entry;
    } finally {
      if (this.pendingRpcUpdates[network] === update) delete this.pendingRpcUpdates[network];
      update.resolve();
    }
  }

  private async getEntry(network: SupportedNetwork): Promise<NodeEntry> {
    // Another edit can supersede the one we are waiting for. A failed edit keeps the previous node.
    while (this.pendingRpcUpdates[network]) {
      await this.pendingRpcUpdates[network].promise;
    }
    const cached = this.nodes[network];
    if (cached) return cached;

    // Concurrent callers share one node, because each node holds its own fork state
    const pending = this.pendingNodes[network] ??= this.createNodeForNetwork(network).then(async entry => {
      // A transport can connect before the VM has finished initializing.
      await entry.node.ready();
      return entry;
    });
    try {
      const entry = await pending;
      if (this.pendingNodes[network] === pending) this.nodes[network] = entry;
      return this.nodes[network] ?? entry;
    } finally {
      if (this.pendingNodes[network] === pending) delete this.pendingNodes[network];
    }
  }

  private async getNode(network: CommonNetwork): Promise<{ common: Common; node: TevmNode }> {
    return await this.getEntry(network) as { common: Common; node: TevmNode };
  }

  public async custom(): Promise<NodeEntry> { return this.getEntry('custom'); }
  public async tevmDefault() { return this.getNode('tevmDefault'); }

  public async ape() { return this.getNode('ape'); }
  public async arbitrum() { return this.getNode('arbitrum'); }
  public async arbitrumNova() { return this.getNode('arbitrumNova'); }
  public async arbitrumSepolia() { return this.getNode('arbitrumSepolia'); }
  public async aurora() { return this.getNode('aurora'); }
  public async auroraTestnet() { return this.getNode('auroraTestnet'); }
  public async avalanche() { return this.getNode('avalanche'); }
  public async base() { return this.getNode('base'); }
  public async baseSepolia() { return this.getNode('baseSepolia'); }
  public async bearNetworkChainMainnet() { return this.getNode('bearNetworkChainMainnet'); }
  public async berachainTestnet() { return this.getNode('berachainTestnet'); }
  public async blast() { return this.getNode('blast'); }
  public async blastSepolia() { return this.getNode('blastSepolia'); }
  public async boba() { return this.getNode('boba'); }
  public async bsc() { return this.getNode('bsc'); }
  public async celo() { return this.getNode('celo'); }
  public async cronos() { return this.getNode('cronos'); }
  public async cronosTestnet() { return this.getNode('cronosTestnet'); }
  public async fantom() { return this.getNode('fantom'); }
  public async filecoin() { return this.getNode('filecoin'); }
  public async gnosis() { return this.getNode('gnosis'); }
  public async harmonyOne() { return this.getNode('harmonyOne'); }
  public async kava() { return this.getNode('kava'); }
  public async kavaTestnet() { return this.getNode('kavaTestnet'); }
  public async linea() { return this.getNode('linea'); }
  public async lineaTestnet() { return this.getNode('lineaTestnet'); }
  public async lyra() { return this.getNode('lyra'); }
  public async mainnet() { return this.getNode('mainnet'); }
  public async manta() { return this.getNode('manta'); }
  public async mantle() { return this.getNode('mantle'); }
  public async metis() { return this.getNode('metis'); }
  public async mode() { return this.getNode('mode'); }
  public async moonbeam() { return this.getNode('moonbeam'); }
  public async moonriver() { return this.getNode('moonriver'); }
  public async opBNB() { return this.getNode('opBNB'); }
  public async optimism() { return this.getNode('optimism'); }
  public async optimismSepolia() { return this.getNode('optimismSepolia'); }
  public async polygon() { return this.getNode('polygon'); }
  public async polygonMumbai() { return this.getNode('polygonMumbai'); }
  public async polygonZkEvm() { return this.getNode('polygonZkEvm'); }
  public async polygonZkEvmTestnet() { return this.getNode('polygonZkEvmTestnet'); }
  public async redstone() { return this.getNode('redstone'); }
  public async scroll() { return this.getNode('scroll'); }
  public async sepolia() { return this.getNode('sepolia'); }
  public async zksync() { return this.getNode('zksync'); }
  public async zksyncSepolia() { return this.getNode('zksyncSepolia'); }
  public async zora() { return this.getNode('zora'); }
  public async zoraSepolia() { return this.getNode('zoraSepolia'); }
  public async zoraTestnet() { return this.getNode('zoraTestnet'); }
}
