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

  migrateLocalStorage() {
    const mainnetUrl = localStorage.getItem('rpcUrl_mainnet');
    const optimismUrl = localStorage.getItem('rpcUrl_optimism');
    const baseUrl = localStorage.getItem('rpcUrl_base');

    if (mainnetUrl && mainnetUrl.includes('cloudflare')) {
      localStorage.setItem('rpcUrl_mainnet', alchemyUrls.mainnet);
    }

    if (optimismUrl && optimismUrl.includes('mainnet.optimism.io')) {
      localStorage.setItem('rpcUrl_optimism', alchemyUrls.optimism);
    }

    if (baseUrl && baseUrl.includes('https://mainnet.base.org')) {
      localStorage.setItem('rpcUrl_base', alchemyUrls.base);
    }
  }

  public async getStoredUrl(network: SupportedNetwork): Promise<string> {
    const storedUrl = localStorage.getItem(`rpcUrl_${network}`);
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
    localStorage.setItem(`rpcUrl_${network}`, url);
  }

  getStoredHistory(): string[] {
    const storedHistory = localStorage.getItem('commandHistory');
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
    localStorage.setItem('commandHistory', JSON.stringify(limitedHistory));
  }
}
