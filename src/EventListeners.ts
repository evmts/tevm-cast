import type { TevmNode } from "tevm";
import type { Nodes} from "./Nodes";
import { HelpText } from "./HelpText";
import type { Html } from "./Html";
import type { CommandRunner } from "./CommandRunner";
import type { Storage } from "./Storage";
import type { SupportedNetwork } from "./LazyTevm";

/**
 * Manages event listeners for the application.
 * This class sets up and handles various user interactions and UI updates.
 */
export class EventListeners {
    /**
     * Creates an instance of EventListeners.
     * @param {Nodes} nodes - The Nodes instance for managing network nodes.
     * @param {Storage} storage - The Storage instance for managing local storage.
     * @param {Html} html - The Html instance for managing UI elements.
     * @param {CommandRunner} runner - The CommandRunner instance for executing commands.
     */
    constructor(
        private readonly nodes: Nodes,
        private readonly storage: Storage,
        private readonly html: Html,
        private readonly runner: CommandRunner,
    ) { }

    /**
     * Adds all event listeners to the application.
     * This method sets up listeners for network selection, RPC URL changes,
     * help icon clicks, command execution and history selection.
     */
    public readonly addEventListeners = () => {
        const { nodes, storage, html, runner } = this
        const connectionErrorMessage = "Error: Unable to connect to the network. Please check your RPC URL and try again."
        let latestRequestId = 0;

        const updateNetworkInfo = async (node: TevmNode, requestId: number) => {
            const [chainId, block] = await Promise.all([
                node.getVm().then((vm) => vm.common.id),
                node.getVm().then((vm) => vm.blockchain.getCanonicalHeadBlock()),
            ]);
            if (requestId !== latestRequestId) {
                return;
            }
            html.networkInfo.style.display = 'table';
            html.networkStatus.textContent = 'Connected';
            html.rpcUrlDiv.style.display = 'block';
            html.chainIdCell.textContent = chainId.toLocaleString();
            html.baseFeeCell.textContent =
                block.header.baseFeePerGas?.toLocaleString() ?? "";
            html.gasLimitCell.textContent = block.header.gasLimit.toLocaleString();
            html.forkBlockCell.textContent = block.header.number.toLocaleString();
            const currentOutput = html.output.textContent || '';
            if (currentOutput.includes(connectionErrorMessage)) {
                html.renderCommandResult('');
            }
        };

        /**
         * Event listener for network selection.
         * Creates a new tevm node and updates the UI when a network is selected.
         */
        html.networkSelect.addEventListener('change', async function onNetworkSelect() {
            const requestId = ++latestRequestId;
            const newNetwork = html.networkSelect.value as SupportedNetwork;
            nodes.network = newNetwork;
            html.networkInfo.style.display = 'none';
            html.rpcField.hidden = !newNetwork || newNetwork === 'tevmDefault';
            html.networkStatus.textContent = newNetwork ? 'Connecting…' : '';
            if (!html.networkSelect.value) {
                html.networkInfo.style.display = 'none';
                html.rpcUrlDiv.style.display = 'none';
                return;
            }

            try {
                const url = newNetwork === 'tevmDefault' ? '' : await storage.getStoredUrl(newNetwork);
                if (requestId !== latestRequestId) return;
                html.rpcUrlDiv.value = url;
                html.rpcUrlDiv.style.display = 'block';
                const { node } = await nodes[newNetwork]();
                await node.ready();
                if (requestId !== latestRequestId) {
                    return;
                }
                await updateNetworkInfo(node, requestId);
            } catch {
                if (requestId !== latestRequestId) {
                    return;
                }
                nodes.clearNode(newNetwork);
                html.networkInfo.style.display = 'none';
                html.networkStatus.textContent = 'Connection failed';
                html.renderCommandResult(connectionErrorMessage);
            }
        });

        /**
         * Event listener for RPC URL changes.
         * Creates a new tevm node when the RPC URL is changed.
         */
        html.rpcUrlDiv.addEventListener('blur', async function onRpcUrlChange() {
            const requestId = ++latestRequestId;
            const newUrl = html.rpcUrlDiv.value.trim();
            const currentNetwork = nodes.network;
            const previousUrl = await storage.getStoredUrl(currentNetwork);
            if (requestId !== latestRequestId) {
                return;
            }
            if (!newUrl) {
                html.rpcUrlDiv.value = previousUrl;
                return;
            }
            const existing = nodes.getCachedNode(currentNetwork);
            if (newUrl === previousUrl && existing?.node.status === 'READY') {
                return;
            }
            try {
                html.networkStatus.textContent = 'Connecting…';
                const { node } = await nodes.updateRpcUrl(currentNetwork, newUrl);
                if (requestId !== latestRequestId) {
                    return;
                }
                html.rpcUrlDiv.value = newUrl;
                await updateNetworkInfo(node, requestId);
            } catch {
                if (requestId !== latestRequestId) {
                    return;
                }
                // Revert to the previously stored URL
                html.rpcUrlDiv.value = previousUrl;
                html.networkStatus.textContent = 'Connection failed';
                html.renderCommandResult(connectionErrorMessage);
            }
        });

        html.rpcUrlDiv.addEventListener('keydown', function onRpcUrlKeydown(event: KeyboardEvent) {
            if (event.key === 'Enter') {
                event.preventDefault();
                html.rpcUrlDiv.blur();
            }
        });

        // Usage help does not need an RPC connection.
        html.helpIcon.addEventListener('click', () => {
            html.renderCommandResult(HelpText.help);
        });

        html.runButton.addEventListener('click', async () => {
            const input = html.commandInput.value.trim().replace(/^Cast\b/, 'cast');
            const command = input.startsWith('cast') ? input : `cast ${input}`.trim();
            const history = storage.getStoredHistory().filter(entry => entry !== command);
            history.unshift(command);
            storage.setStoredHistory(history.slice(0, 10));
            html.renderHistoryDropdown(storage.getStoredHistory());

            if (['cast', 'cast -h', 'cast --help'].includes(command)) {
                html.renderCommandResult(HelpText.help);
                return;
            }

            html.renderCommandLoading();
            html.runButton.disabled = true;
            html.exampleButton.disabled = true;
            try {
                const { node } = await nodes[nodes.network]();
                await runner.runCommand(node, command);
            } catch {
                html.renderCommandResult(connectionErrorMessage);
            } finally {
                html.runButton.disabled = false;
                html.exampleButton.disabled = false;
            }
        });

        html.historyDropdown.addEventListener('change', () => {
            html.commandInput.value = html.historyDropdown.value;
            html.historyDropdown.selectedIndex = 0;
            html.focusOnCommandInput();
        });

        /**
         * Event listener for the example button.
         * Sets the network to mainnet, fills the command input with an example command,
         * and triggers the run button click.
         */
        html.exampleButton.addEventListener('click', function onExampleButtonClick() {
            html.networkSelect.value = 'mainnet';
            html.networkSelect.dispatchEvent(new Event('change'));
            html.commandInput.value = 'cast call 0xb47e3cd837ddf8e4c57f05d70ab865de6e193bbb "balanceOf(address)" 0xb47e3cd837ddf8e4c57f05d70ab865de6e193bbb --trace --access-list';
            html.runButton.click();
        });
    }
}
