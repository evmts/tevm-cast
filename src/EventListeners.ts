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
        let latestOutput = 0;
        let outputNode: TevmNode | undefined;

        const cancelPendingCommand = () => {
            ++latestOutput;
            if (html.runButton.disabled || outputNode) {
                outputNode = undefined;
                html.runButton.disabled = false;
                html.exampleButton.disabled = false;
                html.renderCommandResult('');
            }
        };

        const showRpcUrl = async (network: SupportedNetwork, requestId: number) => {
            const previous = html.rpcUrlDiv.value;
            const url = network === 'tevmDefault' ? '' : await storage.getStoredUrl(network);
            if (requestId !== latestRequestId || html.rpcUrlDiv.value !== previous) return;
            html.rpcUrlDiv.value = url;
            html.rpcUrlDiv.style.display = 'block';
        };

        // The browser does not fire a change event for the initial selection.
        // Expose its URL immediately, but keep local commands usable offline.
        const initial = html.networkSelect.value as SupportedNetwork;
        if (initial) {
            nodes.network = initial;
            html.rpcField.hidden = initial === 'tevmDefault';
            void showRpcUrl(initial, latestRequestId).catch(() => {
                if (latestRequestId === 0) html.networkStatus.textContent = 'Connection failed';
            });
        }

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
            cancelPendingCommand();
            const output = latestOutput;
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
                await showRpcUrl(newNetwork, requestId);
                if (requestId !== latestRequestId) return;
                const selectedUrl = html.rpcUrlDiv.value;
                const { node } = await nodes[newNetwork]();
                if (requestId !== latestRequestId) {
                    return;
                }
                // A pending edit may have committed while this selection waited for the node.
                if (html.rpcUrlDiv.value === selectedUrl) await showRpcUrl(newNetwork, requestId);
                await updateNetworkInfo(node, requestId);
            } catch {
                if (requestId !== latestRequestId) {
                    return;
                }
                nodes.clearNode(newNetwork);
                html.networkInfo.style.display = 'none';
                html.networkStatus.textContent = 'Connection failed';
                if (output === latestOutput) html.renderCommandResult(connectionErrorMessage);
            }
        });

        /**
         * Event listener for RPC URL changes.
         * Creates a new tevm node when the RPC URL is changed.
         */
        html.rpcUrlDiv.addEventListener('blur', async function onRpcUrlChange() {
            const requestId = ++latestRequestId;
            const draft = html.rpcUrlDiv.value;
            const newUrl = draft.trim();
            const output = latestOutput;
            const currentNetwork = nodes.network;
            try {
                html.networkStatus.textContent = 'Connecting…';
                const { node } = await nodes.updateRpcUrl(currentNetwork, newUrl);
                if (requestId !== latestRequestId) return;
                const url = newUrl || await storage.getStoredUrl(currentNetwork);
                if (requestId !== latestRequestId) return;
                // A query queued behind the edit will use the new node and can still render.
                if (outputNode && outputNode !== node) cancelPendingCommand();
                if (html.rpcUrlDiv.value === draft) html.rpcUrlDiv.value = url;
                await updateNetworkInfo(node, requestId);
            } catch {
                if (requestId !== latestRequestId) return;
                const storedUrl = await storage.getStoredUrl(currentNetwork);
                if (requestId !== latestRequestId) return;
                if (html.rpcUrlDiv.value === draft) html.rpcUrlDiv.value = storedUrl;
                html.networkStatus.textContent = 'Connection failed';
                if (output === latestOutput) html.renderCommandResult(connectionErrorMessage);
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
            cancelPendingCommand();
            html.renderCommandResult(HelpText.help);
        });

        html.runButton.addEventListener('click', async () => {
            const output = ++latestOutput;
            outputNode = undefined;
            const current = () => output === latestOutput;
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
            const network = nodes.network;
            const connect = async () => {
                try {
                    const requestId = latestRequestId;
                    const { node } = await nodes[network]();
                    if (current()) outputNode = node;
                    if (current() && html.networkStatus.textContent !== 'Connected') {
                        await updateNetworkInfo(node, requestId);
                    }
                    if (current()) return node;
                } catch {
                    if (current()) html.networkStatus.textContent = 'Connection failed';
                }
                throw new Error(connectionErrorMessage.slice('Error: '.length));
            };
            try {
                await runner.runCommand(connect, command, current);
            } catch {
                if (current()) html.renderCommandResult(connectionErrorMessage);
            } finally {
                if (current()) {
                    html.runButton.disabled = false;
                    html.exampleButton.disabled = false;
                }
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
