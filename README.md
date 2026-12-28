# Tevm Cast Clone

[Open Tevm Cast](https://tevm-cast.vercel.app) to run [Foundry Cast](https://book.getfoundry.sh/cast/)-style commands in a desktop or mobile browser. You can query Ethereum networks or simulate transactions on a fork using Tevm's in-browser EVM.

![image](https://github.com/user-attachments/assets/652e7c98-1e3f-4672-b8d6-34577f632ef6)

## Features

- Support for multiple Ethereum networks (Mainnet, Optimism, Base). Feel free to add new networks
- Real-time network information display (Chain ID, Base Fee, Gas Limit, Fork Block)
- Execution of various Ethereum commands, including:
  - `cast block`
  - `cast receipt`
  - `cast call`
  - `cast send` simulates a transaction on the local fork without broadcasting it
  - `cast chain-id`
  - `cast code`
  - `cast keccak`
  - And more...
- Command history and RPC URLs saved in local storage

## How to Use

Try a local query without a wallet or a public RPC endpoint.

1. Select **Tevm local chain** from the network menu and wait for **Connected**.
2. Type `cast bn` in **Command** and press **Enter** or click **Run**.
3. Check the output below the command. A fresh local chain returns `0`, its first block number.

If you see a different block number, reload the page and select **Tevm local chain** again. Reloading resets local chain state and keeps saved command history.

To query a fork, select a network or choose **Custom** and enter an RPC URL. Try `cast age` to see the latest block's age in seconds.

Help and local commands such as `cast sig` work without an RPC connection. On startup, the default network connects on the first network query. Changing the network starts a connection immediately. Network queries wait for the latest RPC URL edit to finish. Clear the field or restore the saved URL to cancel a pending change and keep your current fork. If the connection fails, the previous URL stays active.
If saved command history is unreadable or contains invalid entries, the app resets it to `cast --help` on startup.
If the browser blocks storage, the current tab keeps history and RPC edits in memory.

For simulated transactions, `--gas-price` sets the maximum fee per gas in wei. The priority fee is capped at 2 gwei. Resending an identical transaction with the same explicit nonce on the same node preserves the original receipt and reports an error.

The trace panel stores up to 10,000 steps and 4 MiB of stack and memory snapshots. A notice identifies partial traces. The VM still runs to completion. The text view displays up to 64 KiB of return and revert data across all steps and labels partial values.

## Technical Stack

- Frontend: HTML, CSS, TypeScript
- Ethereum Interaction: Tevm library
- Build Tool: Vite

## Getting Started

Use Node.js 26.x and pnpm 10.34.10 as specified in [package.json](./package.json). The [workspace overrides](./pnpm-workspace.yaml) pin compatible EVM and viem versions. Other package managers can install an incompatible EVM.

```sh
git clone https://github.com/evmts/tevm-cast.git
cd tevm-cast
pnpm install
pnpm dev
```

Open the local URL printed by Vite and try the [local query](#how-to-use). Press **Ctrl+C** in the terminal to stop the server.

To run the unit tests, install Bun and run `bun test` from the repository root.

## Browser and history verification

With Node 26 and the project dependencies installed, run
`pnpm exec playwright install chromium --only-shell` once, then `pnpm test:e2e`.
Playwright builds the site and serves it on `127.0.0.1:4173`. The tests drive
the terminal in Chromium using Tevm's local chain. They require no public RPC
endpoint or wallet. To replay a different command sequence, set
`CAST_FUZZ_SEED=42 pnpm test:e2e`.

With Z3 on your PATH, run `sh verify/check.sh` to check two models. Storage
keeps the last 100 supplied entries. The dropdown promotes a command to the
front and keeps ten distinct entries. Its model starts from a valid,
duplicate-free history and checks ordering, retention, eviction, and repeated
commands. The browser test compares the displayed and saved histories against
an independent last-use timestamp model after each command.

## Files

- `index.html`: The main HTML file that structures the web application's layout and includes necessary scripts and styles.
- `index.css`: The stylesheet that defines the application's appearance, including responsive design and animations.
- `src/main.ts`: The primary TypeScript file that initializes the application, setting up storage, nodes, HTML rendering, command runner, and event listeners.
- `src/Nodes.ts`: Manages the creation and handling of Tevm nodes for different networks.
- `src/Storage.ts`: Handles local storage operations, including Fork URL management and command history.
- `src/Html.ts`: Responsible for rendering and updating HTML elements in the UI.
- `src/EventListeners.ts`: Sets up and manages all event listeners for user interactions.
- `src/CommandRunner.ts`: Contains the logic for executing various Ethereum commands using the Tevm Node library.


## Contributing

Contributions are welcome! Please feel free to submit a Pull Request. Especially looking for contributions to add more cast commands.

### Adding a new network

1. For a named export from `@tevm/common`, add the network to [the generator](./src/networks/__generate__.ts) and run `node src/networks/__generate__.ts`. Include the generated module in your change. For a custom chain definition, follow [ape.ts](./src/networks/ape.ts).
2. Add the network to `SupportedNetwork` and register its lazy import in [LazyTevm.ts](./src/LazyTevm.ts).
3. Use the same name for the node method in [Nodes.ts](./src/Nodes.ts) and the option value in [index.html](./index.html). [Storage.ts](./src/Storage.ts) falls back to the chain's default HTTP RPC URL.
4. Run `bun test src/NetworkCatalog.test.ts` to verify generated exports, chain IDs and default URLs.

### Adding or updating a command

Start with [CommandRunner.ts](./src/CommandRunner.ts), update [HelpText.ts](./src/HelpText.ts) and cover the command in [commands.test.ts](./src/commands.test.ts).

## License

This project is open source and available under the [MIT License](LICENSE).

## Tested behavior

The [command sessions](src/CommandSessions.test.ts) run against local in-memory accounts. The [parser](src/CliParser.test.ts) and [command language tests](src/CommandLanguage.test.ts) also cover quoted arguments, aliases and tuple arrays.

Run `bun test src/CliParser.test.ts src/CommandLanguage.test.ts src/CommandSessions.test.ts` after setup. When changing these tests, update this guide in the same change. [How the check works](https://github.com/smithersai/action/blob/2c1ef951d3fdb397325333f7c3a26429e5a315af/docs/impact.md)
