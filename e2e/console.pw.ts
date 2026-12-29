import { expect, test, type Page } from '@playwright/test';

const receiver = '0x0000000000000000000000000000000000005678';
const sender = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';

async function connect(page: Page) {
  await page.locator('#networkSelect').selectOption('tevmDefault');
  await expect(page.locator('#networkStatus')).toHaveText('Connected');
  await expect(page.locator('#rpcField')).toBeHidden();
  await expect(page.locator('#forkBlock')).toHaveText('0');
}

async function run(page: Page, command: string) {
  const input = page.locator('#commandInput');
  await input.fill(command);
  await input.press('Enter');
  await expect(page.locator('#runButton')).toBeEnabled();
  await expect(page.locator('#skeletonLoader')).toBeHidden();
  await expect(page.locator('#output')).toBeVisible();
  return page.locator('#output').innerText();
}

test('shows the initial RPC field and runs local commands without connecting', async ({ page }) => {
  let requests = 0;
  await page.route('**/*', route => {
    if (route.request().method() !== 'POST') return route.continue();
    requests++;
    return route.abort();
  });
  await page.goto('/');
  await expect(page.locator('#rpcField')).toBeVisible();
  await expect(page.locator('#rpcUrl')).not.toHaveValue('');
  expect(await run(page, 'chain-id --help')).toContain('Usage: cast chain-id');
  expect(await run(page, 'to-dec 0xff')).toBe('255');
  expect(await run(page, 'sig "transfer(address,uint256)"')).toBe('0xa9059cbb');
  expect(requests).toBe(0);
});

test('opens help offline and runs a command from history by button and keyboard', async ({ page }) => {
  await page.goto('/');
  const input = page.locator('#commandInput');
  const output = page.locator('#output');
  await expect(input).toBeFocused();
  await expect(page.locator('#emptyOutput')).toBeVisible();
  await expect(page.locator('#copyButton')).toBeDisabled();
  await page.locator('#helpIcon').click();
  await expect(output).toContainText('Usage: cast <COMMAND>');
  await input.fill('bn');
  await input.press('Shift+Enter');
  await expect(input).toHaveValue('bn\n');
  await expect(output).toContainText('Usage: cast <COMMAND>');

  await connect(page);
  const chain = await run(page, '  Cast chain-id  ');
  expect(chain).toMatch(/^\d+$/);
  expect(chain).toBe((await page.locator('#chainId').innerText()).replace(/,/g, ''));
  expect(await run(page, 'bn')).toBe('0');
  const history = page.locator('#historyDropdown');
  await history.selectOption('cast chain-id');
  await expect(input).toHaveValue('cast chain-id');
  await expect(input).toBeFocused();
  await expect(history).toHaveValue('');
  await page.locator('#runButton').click();
  await expect(output).toHaveText(chain);
  await expect(history.locator('option')).toHaveText(['History', 'cast chain-id', 'cast bn', 'cast --help']);
});

test('keeps command history but discards local balances and nonces on reload', async ({ page }) => {
  await page.goto('/');
  await connect(page);
  const amount = '18014398509481985';
  const transfer = `cast send ${receiver} --value ${amount}`;
  const sent = JSON.parse(await run(page, transfer));
  expect(sent.transactionHash).toMatch(/^0x[\da-f]{64}$/i);
  const receipt = JSON.parse(await run(page, `receipt ${sent.transactionHash}`));
  expect(receipt).toMatchObject({ transactionHash: sent.transactionHash, gasUsed: '0x5208', logs: [] });
  expect(await run(page, `balance ${receiver}`)).toBe(amount);
  expect(await run(page, `nonce ${sender}`)).toBe('1');

  await page.reload();
  await expect(page.locator('#historyDropdown option')).toContainText([transfer]);
  await connect(page);
  expect(await run(page, `balance ${receiver}`)).toBe('0');
  expect(await run(page, `nonce ${sender}`)).toBe('0');
});

test('switches trace formats and clears stale trace and error state', async ({ page }) => {
  await page.goto('/');
  await connect(page);
  const call = `call ${receiver} --trace`;
  const result = JSON.parse(await run(page, call));
  expect(result.data).toBe('0x');
  const trace = page.locator('#traceOutput');
  await expect(trace.getByRole('table')).toBeVisible();
  await trace.getByRole('button', { name: 'JSON' }).click();
  await expect(trace.getByRole('button', { name: 'JSON' })).toHaveAttribute('aria-pressed', 'true');
  const json = JSON.parse(await trace.locator('pre').innerText());
  expect(json).toMatchObject({ failed: false, returnValue: result.data, structLogs: [] });
  await trace.getByRole('button', { name: 'Text' }).click();
  await expect(trace.locator('pre')).toContainText(`Gas used: ${json.gas}`);
  await trace.getByRole('button', { name: 'Formatted' }).click();
  await expect(trace.getByRole('table')).toBeVisible();

  expect(await run(page, `${call} --from`)).toMatch(/^Error: .*--from/);
  await expect(page.locator('#output')).toHaveAttribute('data-error', 'true');
  await expect(trace).toBeHidden();
  await expect(trace).toBeEmpty();
  expect(await run(page, 'bn')).toBe('0');
  await expect(page.locator('#output')).toHaveAttribute('data-error', 'false');
});

const seed = Number(process.env.CAST_FUZZ_SEED ?? 20261227);
test(`restores the ten most recently used distinct commands (seed ${seed})`, async ({ page }) => {
  expect(Number.isSafeInteger(seed)).toBe(true);
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('commandHistory', '['));
  await page.reload();
  const options = page.locator('#historyDropdown option');
  await expect(options).toHaveText(['History', 'cast --help']);
  await connect(page);

  // Exercise every promotion rank at capacity, then interleave hits and
  // evictions. Use timestamps as the oracle, independent of filter/unshift.
  const lastRun = new Map([['cast --help', 0]]);
  let state = seed;
  const orders = Array.from({ length: 32 }, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state >>> 28;
  });
  const fill = Array.from({ length: 10 }, (_, i) => i);
  const commands = [...fill, ...fill.slice().reverse(), ...orders];
  for (const [step, id] of commands.entries()) {
    const address = '0x' + (0x5600 + id).toString(16).padStart(40, '0');
    const query = `balance ${address}`;
    const prefix = ['', 'cast ', 'Cast '][step % 3];
    expect(await run(page, ` ${prefix}${query} `)).toBe('0');
    lastRun.set(`cast ${query}`, step + 1);
    const expected = [...lastRun].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([cmd]) => cmd);
    await expect(options, `step ${step}, command ${query}`).toHaveText(['History', ...expected]);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('commandHistory')!))).toEqual(expected);
  }
  const saved = await options.allTextContents();
  await page.reload();
  await expect(options).toHaveText(saved);
});

test('copies highlighted JSON as plain text on a narrow screen', async ({ context, page }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto('/');
  await connect(page);
  const result = await run(page, `call ${receiver}`);
  expect(JSON.parse(result).data).toBe('0x');
  const output = page.locator('#output');
  await expect(output.locator('.json-key').first()).toBeVisible();
  await page.locator('#copyButton').click();
  const readClipboard = () => page.evaluate(() => navigator.clipboard.readText());
  await expect.poll(readClipboard).toBe(result);
  expect(await run(page, 'bn')).toBe('0');
  await expect(page.locator('#copyButton')).toHaveText('Copy');
  await output.click();
  await expect.poll(readClipboard).toBe('0');
});

test('reveals and copies an offline conversion by keyboard on a short screen', async ({ context, page, baseURL }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 320, height: 568 });
  const blocked: string[] = [];
  await context.route('**/*', route => {
    const request = route.request();
    if (request.method() === 'GET' && new URL(request.url()).origin === baseURL) return route.continue();
    blocked.push(request.url());
    return route.abort();
  });
  await page.goto('/');
  const expected = (2n ** 256n - 1n).toString();
  expect(await run(page, 'cast to-dec 0x' + 'f'.repeat(64))).toBe(expected);
  await expect(page.locator('#output')).toBeInViewport({ ratio: 1 });
  const input = page.getByLabel('Command', { exact: true });
  await expect(input).toBeFocused();
  await expect(input).toBeInViewport({ ratio: 1 });
  const copy = page.getByRole('button', { name: 'Copy', exact: true });
  await expect(copy).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(copy).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
  expect(blocked).toEqual([]);
});
