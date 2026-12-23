import { expect, test } from '@playwright/test';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { METAMASK_DELEGATE, mockNetwork, watchForKey } from './fixtures';

// The address page (redesign phase 2): read-only, any address, chains grouped by how
// they are swept and what arrives, one group selected at a time.

test('groups every chain by how it is swept, quotes the gas groups, and selects one group at a time', async ({ page }) => {
  const user = privateKeyToAccount(generatePrivateKey()).address;
  await mockNetwork(page, user, { direct: true, mitosis: true });
  await page.goto(`/address/${user}`);

  const group = (title: string | RegExp) => page.locator('section.ap-grp', { has: page.getByRole('heading', { name: title }) });
  const open = (title: string) => group(title).getByRole('heading').getByRole('button').click();
  const dest = page.getByRole('region', { name: 'Where swept gas goes' });
  // Default destination: the chain holding most of the wallet's bridgeable gas, said plainly and changeable
  await expect(dest).toContainText('Base');
  await expect(dest).toContainText('Picked because most of this wallet\'s gas is already there');
  // Sent to this same wallet, Base's own balance already is where everything goes: not a sweep
  await expect(dest).toContainText('which stays where it is');
  // Two tabs: the balances (open), and withdrawals waiting to be claimed (none here, so no count)
  await expect(page.getByRole('tab', { name: 'Balances' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab')).toHaveText(['Balances', 'Waiting to be claimed']);
  // One gas group whoever signs; the rows stay plain, and Avalanche's details say it is key only
  const gas = group('Arrives as gas on Base');
  await expect(gas.locator('.ap-row')).toHaveCount(2);
  await expect(gas).not.toContainText('Key only');
  await gas.getByRole('button', { name: 'Details for Avalanche' }).click();
  await expect(gas.locator('.ap-row', { hasText: 'Avalanche' })).toContainText('Key only');
  await open('Arrives as a token');
  await open('Stays on its own chain');
  await expect(group('Arrives as a token')).toContainText('MITO on BNB Chain');
  await expect(group('Stays on its own chain')).toContainText('Scroll');
  // The numbers count what moves: Base's own balance stays where it is
  await expect(page.locator('.ap-total')).toContainText('to sweep on 4 chains');

  // Quoted against the default chain
  await expect(gas.locator('.ap-recv').first()).toContainText('ETH');
  await expect(page.locator('.ap-sticky')).toContainText('2 chains');
  await expect(page.locator('.ap-sticky')).toContainText('you receive at least');

  // Another chain: Base becomes a source, Optimism the one already in place
  await dest.getByRole('button', { name: 'Change chain' }).click();
  const picker = page.getByRole('dialog', { name: 'Receive on' }).filter({ visible: true });
  await picker.getByLabel('Search chains').fill('Optimism');
  await picker.locator('.pick', { hasText: 'Optimism' }).first().click();
  await expect(dest).toContainText('Already there:');
  await expect(dest).not.toContainText('Picked because');
  await expect(group('Arrives as gas on Optimism')).toContainText('Base');
  // Optimism's own balance stays now, Base's moves
  await expect(page.locator('.ap-total')).toContainText('to sweep on 4 chains');

  // To another address, the destination chain's own balance is a real same-chain transfer
  await dest.getByRole('button', { name: 'Send to another address' }).click();
  await dest.getByLabel('Send to address').fill('0x000000000000000000000000000000000000bEEF');
  await dest.getByRole('button', { name: 'Use this address' }).click();
  await expect(dest).toContainText('(another address)');
  await expect(dest).not.toContainText('Already there');
  await expect(group('Arrives as gas on Optimism').locator('.ap-row')).toHaveCount(3);
  await expect(page.locator('.ap-total')).toContainText('to sweep on 5 chains');

  // Ticking a chain in another group starts a selection there; the first group lets go
  await group('Stays on its own chain').getByRole('checkbox', { name: 'Select Scroll' }).check();
  await expect(page.locator('.ap-sticky')).toContainText('Stays on its own chain · 1 chain');
  await expect(group('Arrives as gas on Optimism').getByRole('checkbox', { name: 'Select Base' })).not.toBeChecked();
  await expect(group('Stays on its own chain')).toHaveClass(/active/);
});

test('a key sweep keeps a MetaMask smart account: the closing authorization goes back to MetaMask, the row says done', async ({ page }) => {
  const key = generatePrivateKey();
  const user = privateKeyToAccount(key).address;
  const net = await mockNetwork(page, user, { metamaskSmartAccount: true });
  await page.goto(`/address/${user}`);
  const group = page.locator('section.ap-grp', { has: page.getByRole('heading', { name: 'Arrives as gas on Base' }) });
  await page.locator('.ap-sticky').getByRole('button', { name: 'Sweep 1 chain' }).click();
  const withDialog = page.getByRole('dialog', { name: /Sweep 1 chain with/ });
  await withDialog.getByRole('button', { name: /Private key/ }).click();
  await withDialog.locator('.keyfield input').focus();
  await page.keyboard.type(key, { delay: 1 });
  await page.keyboard.press('Enter');
  const confirm = page.getByRole('dialog', { name: /Sweep 1 chain to Base/ });
  await expect(confirm).toBeVisible({ timeout: 20_000 });
  await confirm.getByRole('button', { name: 'Sweep 1 chain' }).click();

  const row = group.locator('.ap-row', { hasText: 'Optimism' });
  await expect(row).toContainText('Done · 0 left', { timeout: 30_000 });
  expect(net.closings).toEqual([METAMASK_DELEGATE]);
});

// A reload starts the page's own pacing over, the API's limit does not (2026-12-19)
test('over the API\'s limit: the rows wait and then show their quotes, never "Bridges not answering"', async ({ page }) => {
  const user = privateKeyToAccount(generatePrivateKey()).address;
  const { refused } = await mockNetwork(page, user, { direct: true, limited: 12 });
  await page.goto(`/address/${user}`);
  const gas = page.locator('section.ap-grp', { has: page.getByRole('heading', { name: 'Arrives as gas on Base' }) });
  await expect.poll(() => refused.length).toBeGreaterThan(0);
  await page.waitForTimeout(8000);
  await expect(gas).not.toContainText('Bridges not answering');
  await expect(gas.locator('.ap-row')).toHaveCount(2);
  await expect(gas.locator('.ap-recv', { hasText: 'ETH' })).toHaveCount(2, { timeout: 20_000 });
  // The few already on their way when the first refusal came, not one per chain and retry
  expect(refused.length).toBeLessThanOrEqual(4);
});

test('home: the search opens the address page; a bad entry says why', async ({ page }) => {
  const user = privateKeyToAccount(generatePrivateKey()).address;
  await mockNetwork(page, user);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Leave nothing behind.' })).toBeVisible();
  await page.getByLabel('Address or ENS name').fill(user);
  await page.getByRole('button', { name: 'Look it up' }).click();
  await expect(page).toHaveURL(new RegExp(`/address/${user}$`));
  await expect(page.locator('section.ap-grp').first()).toBeVisible();

  await page.getByLabel('Search any address or ENS name').fill('not-an-address');
  await page.getByLabel('Search any address or ENS name').press('Enter');
  await expect(page.getByRole('alert')).toContainText('not an address or an ENS name');
});

test('sweeps a group with the key of this address: the key stays out of the page, the confirm lists every chain, rows end at 0 with their links', async ({ page }) => {
  const key = generatePrivateKey();
  const user = privateKeyToAccount(key).address;
  const { quoted, relayAsks } = await mockNetwork(page, user);
  const watch = await watchForKey(page, key);
  await page.goto(`/address/${user}`);

  const group = (title: string) => page.locator('section.ap-grp', { has: page.getByRole('heading', { name: title }) });
  // Default destination Base (to this wallet): Optimism is what moves in the MetaMask-or-key group
  await expect(group('Arrives as gas on Base').locator('.ap-row')).toHaveCount(1);
  await page.locator('.ap-sticky').getByRole('button', { name: 'Sweep 1 chain' }).click();

  const withDialog = page.getByRole('dialog', { name: /Sweep 1 chain with/ });
  await expect(withDialog).toContainText('MetaMask');
  await withDialog.getByRole('button', { name: /Private key/ }).click();

  // Another wallet's key is refused before anything happens
  const input = withDialog.locator('.keyfield input');
  await input.focus();
  await page.keyboard.type(generatePrivateKey(), { delay: 1 });
  await page.keyboard.press('Enter');
  await expect(withDialog.getByRole('alert')).toContainText('not');

  await input.focus();
  await page.keyboard.type(key, { delay: 1 });
  await watch.checkPage();
  await page.keyboard.press('Enter');

  const confirm = page.getByRole('dialog', { name: /Sweep 1 chain to Base/ });
  await expect(confirm).toBeVisible({ timeout: 20_000 });
  await expect(confirm).toContainText('Optimism');
  await expect(confirm).toContainText('You receive at least');
  await watch.checkPage();
  await confirm.getByRole('button', { name: 'Sweep 1 chain' }).click();

  const row = group('Arrives as gas on Base').locator('.ap-row', { hasText: 'Optimism' });
  await expect(row).toContainText('Done · 0 left', { timeout: 30_000 });
  await expect(row.getByRole('link', { name: 'Sent ↗' })).toHaveAttribute('href', /optimistic\.etherscan\.io\/tx\/0x/);
  await expect(page.getByRole('button', { name: 'Refresh balances' })).toBeVisible();
  // A chain swept to 0 is not offered again until the balances are read again
  await expect(page.locator('.ap-sticky .btn-primary')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'More for the selected chains' })).toBeDisabled();
  // The site keeps Relay: the SDK asks the site's own Worker for the deposit (it adds the Relay key)
  expect(quoted.filter((q) => q.to !== q.from && 'relay' in q)).toEqual([]);
  expect(relayAsks.length).toBeGreaterThan(0);
  expect(new Set(relayAsks)).toEqual(new Set([new URL(page.url()).origin]));
  await watch.checkPage();
  expect(watch.leaks).toEqual([]);
});

test('"Stays on its own chain": the gas goes to an address on the same chain, after one is given', async ({ page }) => {
  const key = generatePrivateKey();
  const user = privateKeyToAccount(key).address;
  await mockNetwork(page, user);
  await page.goto(`/address/${user}`);
  const group = page.locator('section.ap-grp', { has: page.getByRole('heading', { name: 'Stays on its own chain' }) });
  await group.getByRole('heading').getByRole('button').click();
  await expect(group).toContainText('Scroll');
  await group.getByRole('checkbox', { name: 'Select Scroll' }).check();
  await expect(page.locator('.ap-sticky').getByRole('button', { name: 'Sweep 1 chain' })).toBeDisabled();
  await group.getByLabel('Address on each chain').fill('0x000000000000000000000000000000000000bEEF');
  await group.getByRole('button', { name: 'Use this address' }).click();
  await expect(group).toContainText('0x000000000000000000000000000000000000bEEF');
  await page.locator('.ap-sticky').getByRole('button', { name: 'Sweep 1 chain' }).click();
  await page.getByRole('dialog', { name: /with/ }).getByRole('button', { name: /Private key/ }).click();
  await page.locator('.zd-with .keyfield input').focus();
  await page.keyboard.type(key, { delay: 1 });
  await page.keyboard.press('Enter');
  const confirm = page.getByRole('dialog', { name: /to an address on its chain/ });
  await expect(confirm).toBeVisible({ timeout: 20_000 });
  await expect(confirm).toContainText('0x0000…bEEF');
  await confirm.getByRole('button', { name: 'Sweep 1 chain' }).click();
  await expect(group.locator('.ap-row', { hasText: 'Scroll' })).toContainText('Done · 0 left', { timeout: 30_000 });
});

async function loadKeyAndBackOut(page: import('@playwright/test').Page, key: string) {
  await page.locator('.ap-sticky').getByRole('button', { name: 'Sweep 1 chain' }).click();
  await page.getByRole('dialog', { name: /with/ }).getByRole('button', { name: /Private key/ }).click();
  await page.locator('.zd-with .keyfield input').focus();
  await page.keyboard.type(key, { delay: 1 });
  await page.keyboard.press('Enter');
  // Back out at the confirm: no sweep session runs, the key is still held
  const confirm = page.getByRole('dialog', { name: /Sweep 1 chain to Base/ });
  await expect(confirm).toBeVisible({ timeout: 20_000 });
  await confirm.getByRole('button', { name: 'Back' }).click();
  await expect(page.locator('.ap-acct')).toContainText('Key loaded');
}

test('a loaded key is forgotten after 15 idle minutes, also between groups (no sweep session open)', async ({ page }) => {
  const key = generatePrivateKey();
  const user = privateKeyToAccount(key).address;
  await mockNetwork(page, user);
  await page.goto(`/address/${user}`);
  await loadKeyAndBackOut(page, key);
  const acct = page.locator('.ap-acct');
  // From here time is simulated: any activity restarts the idle timer on the fake clock
  await page.clock.install();
  await page.locator('.ap-acct h1').click();
  await page.clock.runFor(15 * 60 * 1000 - 5000);
  await expect(acct).toContainText('Key loaded');
  await page.clock.runFor(10_000);
  await expect(acct).not.toContainText('Key loaded', { timeout: 10_000 });
});

test('"Forget it" drops a loaded key at once', async ({ page }) => {
  const key = generatePrivateKey();
  const user = privateKeyToAccount(key).address;
  await mockNetwork(page, user);
  await page.goto(`/address/${user}`);
  await loadKeyAndBackOut(page, key);
  await page.locator('.ap-acct').getByRole('button', { name: 'Forget it' }).click();
  await expect(page.locator('.ap-acct')).not.toContainText('Key loaded', { timeout: 10_000 });
});

test('MetaMask: one session for the site, shown in the header and reused by the sweep dialog', async ({ page }) => {
  const user = privateKeyToAccount(generatePrivateKey()).address;
  await mockNetwork(page, user);
  // A stand-in MetaMask on window.ethereum: shares `user`, and lets the test switch accounts
  await page.addInitScript((account) => {
    const listeners: Record<string, Array<(...args: unknown[]) => void>> = {};
    const provider = {
      isMetaMask: true,
      async request({ method }: { method: string }) {
        if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [account];
        if (method === 'wallet_getSupportedExecutionPermissions') return { 'native-token-allowance': { chainIds: ['0xa', '0x2105'] } };
        throw new Error(`unexpected ${method}`);
      },
      on(event: string, fn: (...args: unknown[]) => void) { (listeners[event] ??= []).push(fn); },
      removeListener(event: string, fn: (...args: unknown[]) => void) { listeners[event] = (listeners[event] ?? []).filter((f) => f !== fn); },
    };
    (window as unknown as { ethereum: unknown }).ethereum = provider;
    (window as unknown as { switchAccount: (a: string) => void }).switchAccount = (a) => { for (const fn of listeners.accountsChanged ?? []) fn([a]); };
  }, user);
  await page.goto('/');

  const header = page.getByRole('navigation', { name: 'Main' });
  await header.getByRole('button', { name: 'Connect MetaMask' }).click();
  await expect(page).toHaveURL(new RegExp(`/address/${user}$`));
  // Connected: the header names the account instead of offering to connect again
  const chip = header.getByRole('link', { name: `${user.slice(0, 6)}…${user.slice(-4)}` });
  await expect(chip).toBeVisible();
  await expect(header.getByRole('button', { name: 'Connect MetaMask' })).toHaveCount(0);
  await expect(page.locator('.ap-badges')).toContainText('MetaMask connected');

  // The sweep dialog uses the same session: no second connect
  await page.locator('.ap-sticky').getByRole('button', { name: 'Sweep 1 chain' }).click();
  const withDialog = page.getByRole('dialog', { name: /Sweep 1 chain with/ });
  await expect(withDialog.locator('.zd-opt', { hasText: 'MetaMask' })).toContainText('Connected');
  await withDialog.getByRole('button', { name: 'Close' }).click();

  // Switching accounts in MetaMask ends the session
  await page.evaluate(() => (window as unknown as { switchAccount: (a: string) => void }).switchAccount('0x000000000000000000000000000000000000bEEF'));
  await expect(header.getByRole('button', { name: 'Connect MetaMask' })).toBeVisible();
  await expect(page.locator('.ap-badges')).not.toContainText('MetaMask connected');
});

test('"Native bridges only": a chain no other bridge takes out, with its claim said up front', async ({ page }) => {
  const user = privateKeyToAccount(generatePrivateKey()).address;
  await mockNetwork(page, user, { nova: true, fraxtal: true });
  await page.goto(`/address/${user}`);
  const group = page.locator('section.ap-grp', { has: page.getByRole('heading', { name: 'Native bridges only' }) });
  await group.getByRole('heading').getByRole('button').click();
  await expect(group).toContainText('Needs a claim later.');
  await expect(group.locator('.ap-row', { hasText: 'Arbitrum Nova' })).toContainText('Native bridge · claim in');
  // Fraxtal's FRAX arrives as FXS on Ethereum: said in the group and in its row
  await expect(group).toContainText('Fraxtal arrives as FXS, a token on Ethereum, not ETH.');
  await expect(group.locator('.ap-row', { hasText: 'Fraxtal' })).toContainText('as FXS on Ethereum');
  // Scroll has no own bridge pinned: it stays on its own chain
  await expect(page.locator('section.ap-grp', { has: page.getByRole('heading', { name: 'Stays on its own chain' }) })).toContainText('1 chain');
  if (process.env.SHOT) await group.screenshot({ path: process.env.SHOT });
});

test('"Native bridges only" with Taiko: its relayer delivers, nothing to claim; the rows say which need a claim', async ({ page }) => {
  const user = privateKeyToAccount(generatePrivateKey()).address;
  await mockNetwork(page, user, { nova: true, fraxtal: true, taiko: true });
  await page.goto(`/address/${user}`);
  const group = page.locator('section.ap-grp', { has: page.getByRole('heading', { name: 'Native bridges only' }) });
  await group.getByRole('heading').getByRole('button').click();
  await expect(group).toContainText('Most need a claim there later, after a wait of days; the rows say which.');
  await expect(group).toContainText('Fraxtal arrives as FXS, a token on Ethereum, not ETH.');
  await expect(group.locator('.ap-row', { hasText: 'Taiko' })).toContainText('Native bridge · arrives in about an hour');
  await expect(group.locator('.ap-row', { hasText: 'Taiko' })).toContainText('on Ethereum, by itself');
  await expect(group.locator('.ap-row', { hasText: 'Arbitrum Nova' })).toContainText('Native bridge · claim in');
  if (process.env.SHOT) await group.screenshot({ path: process.env.SHOT.replace('.png', '-taiko.png') });
});

test('opBNB: Meson\'s fixed fee is on the row before anything is chosen, and after', async ({ page }) => {
  const user = privateKeyToAccount(generatePrivateKey()).address;
  await mockNetwork(page, user, { opbnb: true });
  await page.goto(`/address/${user}`);
  // Gas goes to Base: Meson only reaches BNB Chain, so it goes there with the rest, and says what it keeps
  const gasGroup = page.locator('section.ap-grp', { has: page.getByRole('heading', { name: 'Arrives as gas on Base' }) });
  const row = gasGroup.locator('.ap-row', { hasText: 'opBNB' });
  await expect(row).toContainText('To BNB Chain · Meson keeps 0.00051 BNB', { timeout: 20_000 });
  await expect(row).toContainText('BNB on BNB Chain');
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT.replace('.png', '-elsewhere.png'), fullPage: true });
  // Gas goes to BNB Chain: the row names Meson's fixed fee, and what arrives is after it
  const dest = page.getByRole('region', { name: 'Where swept gas goes' });
  await dest.getByRole('button', { name: 'Change chain' }).click();
  const picker = page.getByRole('dialog', { name: 'Receive on' }).filter({ visible: true });
  await picker.getByLabel('Search chains').fill('BNB');
  await picker.locator('.pick', { hasText: 'BNB Chain' }).first().click();
  const gas = page.locator('.ap-row', { hasText: 'opBNB' });
  await expect(gas).toContainText('Meson · fixed fee 0.00051 BNB');
  await expect(gas.locator('.tag', { hasText: 'Meson' })).toHaveAttribute('title', /Meson keeps a fixed 0.00051 BNB of every transfer from opBNB, whatever the amount/);
  await expect(gas).toContainText('0.00234 BNB');
  if (process.env.SHOT) await page.locator('section.ap-grp', { has: gas }).screenshot({ path: process.env.SHOT });
});

test('opBNB while Meson is paused: its own bridge to BNB Chain, claimed there in BNB', async ({ page }) => {
  const user = privateKeyToAccount(generatePrivateKey()).address;
  await mockNetwork(page, user, { opbnb: 'native', nova: true });
  await page.goto(`/address/${user}`);
  const group = page.locator('section.ap-grp', { has: page.getByRole('heading', { name: 'Native bridges only' }) });
  await group.getByRole('heading').getByRole('button').click();
  await expect(group).toContainText("each chain's own bridge sends it to Ethereum (opBNB's to BNB Chain), where you claim it");
  const row = group.locator('.ap-row', { hasText: 'opBNB' });
  await expect(row).toContainText('Native bridge · claim in about 7 days');
  await expect(row).toContainText('on BNB Chain, once claimed');
  await expect(group.locator('.ap-row', { hasText: 'Arbitrum Nova' })).toContainText('on Ethereum, once claimed');
  if (process.env.SHOT) await group.screenshot({ path: process.env.SHOT.replace('.png', '-native.png') });
});

test('X Layer: its own bridge, claimed on Ethereum within about an hour, OKB arriving as a token', async ({ page }) => {
  const user = privateKeyToAccount(generatePrivateKey()).address;
  await mockNetwork(page, user, { xlayer: true });
  await page.goto(`/address/${user}`);
  const group = page.locator('section.ap-grp', { has: page.getByRole('heading', { name: 'Native bridges only' }) });
  await group.getByRole('heading').getByRole('button').click();
  await expect(group).toContainText('X Layer arrives as OKB, a token on Ethereum, not ETH.');
  await expect(group).toContainText('where you claim it after about an hour');
  const row = group.locator('.ap-row', { hasText: 'X Layer' });
  await expect(row).toContainText('Native bridge · claim in about an hour');
  await expect(row).toContainText('as OKB on Ethereum');
  if (process.env.SHOT) await group.screenshot({ path: process.env.SHOT.replace('.png', '-xlayer.png') });
});
