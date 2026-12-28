import { LazyTevm, type CommonNetwork, type SupportedNetwork } from './LazyTevm';

const alchemyApiKey = 'beaEwjczm1iCOAcSco_F8QbtqnwnginU';

export const DEFAULT_CUSTOM_RPC_URL = `https://eth-mainnet.g.alchemy.com/v2/${alchemyApiKey}`;

const alchemyUrls = {
  mainnet: `https://eth-mainnet.g.alchemy.com/v2/${alchemyApiKey}`,
  custom: DEFAULT_CUSTOM_RPC_URL,
  sepolia: `https://eth-sepolia.g.alchemy.com/v2/${alchemyApiKey}`,
  optimism: `https://opt-mainnet.g.alchemy.com/v2/${alchemyApiKey}`,
  optimismSepolia: `https://opt-sepolia.g.alchemy.com/v2/${alchemyApiKey}`,
  polygon: `https://polygon-mainnet.g.alchemy.com/v2/${alchemyApiKey}`,
  arbitrum: `https://arb-mainnet.g.alchemy.com/v2/${alchemyApiKey}`,
  arbitrumSepolia: `https://arb-sepolia.g.alchemy.com/v2/${alchemyApiKey}`,
  zora: `https://zora-mainnet.g.alchemy.com/v2/${alchemyApiKey}`,
  zoraSepolia: `https://zora-sepolia.g.alchemy.com/v2/${alchemyApiKey}`,
  base: `https://base-mainnet.g.alchemy.com/v2/${alchemyApiKey}`,
  baseSepolia: `https://base-sepolia.g.alchemy.com/v2/${alchemyApiKey}`,
  zksync: `https://zksync-era.g.alchemy.com/v2/${alchemyApiKey}`,
  zksyncSepolia: `https://zksync-sepolia.g.alchemy.com/v2/${alchemyApiKey}`,
} satisfies Partial<Record<SupportedNetwork, string>>;

export class Storage {
  // If browser policy or quota blocks a write, keep this tab's value ahead of any stale saved one.
  private readonly unsaved = new Map<string, string>();

  private read(key: string): string | null {
    const value = this.unsaved.get(key);
    if (value !== undefined) return value;
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  private write(key: string, value: string): void {
    try {
      localStorage.setItem(key, value);
      this.unsaved.delete(key);
    } catch {
      this.unsaved.set(key, value);
    }
  }

  migrateLocalStorage() {
    for (const [network, legacyUrl] of [
      ['mainnet', 'https://cloudflare-eth.com'],
      ['optimism', 'https://mainnet.optimism.io'],
      ['base', 'https://mainnet.base.org'],
    ] as const) {
      const key = `rpcUrl_${network}`;
      if (this.read(key) === legacyUrl) {
        this.write(key, alchemyUrls[network]);
      }
    }
  }

  public async getStoredUrl(network: SupportedNetwork): Promise<string> {
    const storedUrl = this.read(`rpcUrl_${network}`);
    if (storedUrl) return storedUrl;
    if (network in alchemyUrls) {
      return alchemyUrls[network as keyof typeof alchemyUrls];
    }
    if (network === 'custom') return DEFAULT_CUSTOM_RPC_URL;
    return (await this.getUrlFromCommon(network)) ?? '';
  }

  private async getUrlFromCommon(network: CommonNetwork): Promise<string> {
      const common = await LazyTevm.getCommon(network);
      return common.rpcUrls.default.http[0] ?? '';
  }

  async setStoredUrl(network: string, url: string): Promise<void> {
    this.write(`rpcUrl_${network}`, url);
  }

  getStoredHistory(): string[] {
    const storedHistory = this.read('commandHistory');
    if (storedHistory) {
      try {
        const history: unknown = JSON.parse(storedHistory);
        if (Array.isArray(history) && history.every(entry => typeof entry === 'string')) {
          return history;
        }
      } catch {
        // Malformed history should not prevent the app from starting.
      }
    }
    const initialHistory = ['cast --help'];
    this.setStoredHistory(initialHistory);
    return initialHistory;
  }

  setStoredHistory(history: string[]) {
    const limitedHistory = history.slice(-100);
    this.write('commandHistory', JSON.stringify(limitedHistory));
  }
}
