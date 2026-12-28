# Tevm Cast Clone

- [Tevm cast website](https://tevm-cast.vercel.app)

Tevm Cast Clone is a web-based Ethereum command-line interface (CLI) emulator similar to [foundry cast](https://book.getfoundry.sh/cast/).

It's goal is:

1. To provide a convenient lightweight peformant interface to do simple ethereum queries in a mobile browser
2. Show off Tevm features such as network forking and in-browser EVM

![image](https://github.com/user-attachments/assets/652e7c98-1e3f-4672-b8d6-34577f632ef6)

## Features

- Support for multiple Ethereum networks (Mainnet, Optimism, Base). Feel free to add new networks
- Real-time network information display (Chain ID, Base Fee, Gas Limit, Fork Block)
- Command history functionality
- Execution of various Ethereum commands, including:
  - `cast block`
  - `cast receipt`
  - `cast call`
  - `cast send` simulates a transaction on the local fork without broadcasting it
  - `cast chain-id`
  - `cast code`
  - `cast keccak`
  - And more...
- Command history and rpc urls saved in local storage

## How to Use

1. Select a network from the dropdown menu or enter a custom RPC URL.
2. Enter a command in the input area (e.g., `cast bn` for block number or `cast age` for the latest block's age in seconds).
3. Click the "Run" button or press Enter to execute the command.
4. View the output in the result area below.

Help and local commands such as `cast sig` work without an RPC connection. The first network query connects to the selected network. Network queries wait for the latest RPC URL edit to finish. Clear the field or restore the saved URL to cancel a pending change and keep your current fork. If the connection fails, the previous URL stays active.
If saved command history is unreadable or contains invalid entries, the app resets it to `cast --help` on startup.
If the browser blocks storage, the current tab keeps history and RPC edits in memory.

For simulated transactions, `--gas-price` sets the maximum fee per gas in wei. The priority fee is capped at 2 gwei. Resending an identical transaction with the same explicit nonce on the same node preserves the original receipt and reports an error.

The trace panel stores up to 10,000 steps and 4 MiB of stack and memory snapshots. A notice identifies partial traces. The VM still runs to completion. The text view displays up to 64 KiB of return and revert data across all steps and labels partial values.

## Technical Stack

This website is built using just good old fashioned html and vanilla js

- Frontend: HTML, CSS, TypeScript
- Ethereum Interaction: Tevm library
- Build Tool: Vite

## Getting Started

To run this project locally:

1. Clone the repository
2. Install dependencies with `pnpm install`. Other package managers ignore the version overrides in `pnpm-workspace.yaml` and install an incompatible EVM.
3. Start the development server with `pnpm dev`
4. Open the provided localhost URL in your browser
5. Run the tests with `bun test`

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

#### Adding a new network

1. Add it to local storage https://github.com/evmts/tevm-cast/blob/main/src/Storage.ts#L1
2. Add to html https://github.com/evmts/tevm-cast/blob/main/index.html#L37
3. Add a tevm node https://github.com/evmts/tevm-cast/blob/main/src/Nodes.ts#L35

#### Adding or updating a command

Check [src/CommandRunner.ts](./src/CommandRunner.ts)

## License

This project is open source and available under the [MIT License](LICENSE).
