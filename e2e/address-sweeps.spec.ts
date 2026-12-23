import { expect, test, type Page } from '@playwright/test';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { AVAX, mockNetwork, TELOS, watchForKey } from './fixtures';

// The sweep engine's checks, through the address page: what the old /sweep page's tests
// covered, kept when that page was removed (2026-10-08).

type NetOpts = Parameters<typeof mockNetwork>[2];

async function openAddress(page: Page, opts: NetOpts = {}) {
  const key = generatePrivateKey();
  const user = privateKeyToAccount(key).address;
  const net = await mockNetwork(page, user, opts);
  await page.goto(`/address/${user}`);
  await expect(page.locator('section.ap-grp').first()).toBeVisible();
  return { key, user, ...net };
}

const group = (page: Page, title: string | RegExp) => page.locator('section.ap-grp', { has: page.getByRole('heading', { name: title }) });

const sticky = (page: Page) => page.locator('.ap-sticky');

/** Opens a group that starts as one line */
async function openGroup(page: Page, title: string | RegExp) {
  const header = group(page, title).getByRole('heading').getByRole('button');
  if ((await header.getAttribute('aria-expanded')) === 'false') await header.click();
  await expect(header).toHaveAttribute('aria-expanded', 'true');
}

/** Selects exactly these chains in a group and starts its sweep from the bar */
async function sweepOnly(page: Page, title: string | RegExp, names: string[]) {
  await openGroup(page, title);
  const g = group(page, title);
  const all = g.getByRole('checkbox', { name: /^Select all in/ });
  // Make the group active with nothing selected, then pick the chains
  await all.click();
  if (await all.isChecked()) await all.click();
  for (const name of names) await g.getByRole('checkbox', { name: `Select ${name}` }).check();
  await sticky(page).getByRole('button', { name: `Sweep ${names.length} ${names.length === 1 ? 'chain' : 'chains'}` }).click();
}

/** The "Sweep with" dialog: the key, typed (never pasted) */
async function useKey(page: Page, key: string) {
  const dialog = page.getByRole('dialog', { name: /chains? with/ });
  await dialog.getByRole('button', { name: /Private key/ }).click();
  await dialog.locator('.keyfield input').focus();
  await page.keyboard.type(key, { delay: 1 });
  await page.keyboard.press('Enter');
}

const confirmDialog = (page: Page) => page.locator('dialog.zd-confirm');

async function confirmSweep(page: Page, n: number) {
  const dialog = confirmDialog(page);
  await expect(dialog.getByRole('button', { name: `Sweep ${n} ${n === 1 ? 'chain' : 'chains'}` })).toBeVisible({ timeout: 30_000 });
  await dialog.getByRole('button', { name: `Sweep ${n} ${n === 1 ? 'chain' : 'chains'}` }).click();
}

const row = (page: Page, name: string) => page.locator('.ap-row', { hasText: name });

test('the key never reaches the DOM, an input value, storage, a request or the console, and the page keeps its CSP', async ({ page }) => {
  const { key } = await openAddress(page);
  const watch = await watchForKey(page, key);
  await sticky(page).getByRole('button', { name: 'Sweep 1 chain' }).click();
  const dialog = page.getByRole('dialog', { name: /chain with/ });
  await dialog.getByRole('button', { name: /Private key/ }).click();
  const input = dialog.locator('.keyfield input');
  await input.focus();
  await page.keyboard.type(key, { delay: 2 });
  await expect(dialog.locator('#key-count')).toHaveText('66 characters');
  expect(await input.inputValue()).toBe('');
  await watch.checkPage();
  await page.keyboard.press('Enter');
  await confirmSweep(page, 1);
  await expect(row(page, 'Optimism')).toContainText('Done · 0 left', { timeout: 30_000 });
  await watch.checkPage();
  expect(watch.leaks).toEqual([]);
  expect(watch.cspViolations).toEqual([]);
});

test('pasting a key wipes the clipboard', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium', 'clipboard permissions');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const { key } = await openAddress(page);
  await sticky(page).getByRole('button', { name: 'Sweep 1 chain' }).click();
  const dialog = page.getByRole('dialog', { name: /chain with/ });
  await dialog.getByRole('button', { name: /Private key/ }).click();
  await page.evaluate((k) => navigator.clipboard.writeText(k), key);
  await dialog.locator('.keyfield input').focus();
  await page.keyboard.press('ControlOrMeta+V');
  // A whole key pasted is used at once: the confirmation follows
  await expect(confirmDialog(page).getByRole('button', { name: 'Sweep 1 chain' })).toBeVisible({ timeout: 30_000 });
  // The site's Permissions-Policy blocks clipboard reads, so read it from a
  // helper page served without that policy
  const reader = await context.newPage();
  await reader.route('http://localhost:4175/__clipboard', (r) => r.fulfill({ contentType: 'text/html', body: '<p>clipboard</p>' }));
  await reader.goto('http://localhost:4175/__clipboard');
  expect(await reader.evaluate(() => navigator.clipboard.readText())).toBe('');
});

test('rejects something that is not a key, without echoing it', async ({ page }) => {
  await openAddress(page);
  await sticky(page).getByRole('button', { name: 'Sweep 1 chain' }).click();
  const dialog = page.getByRole('dialog', { name: /chain with/ });
  await dialog.getByRole('button', { name: /Private key/ }).click();
  await dialog.locator('.keyfield input').focus();
  await page.keyboard.type('abc123');
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('alert')).toHaveText(/not a private key/);
  await expect(dialog).not.toContainText('abc123');
  await expect(dialog.locator('#key-count')).toHaveText('Paste or type');
});

test('while ZeroDust is paused: the sweep dialog says so and takes no key; nothing when it works', async ({ page }) => {
  const { user } = await openAddress(page, { paused: true });
  await sticky(page).getByRole('button', { name: 'Sweep 1 chain' }).click();
  const dialog = page.getByRole('dialog', { name: /chain with/ });
  await expect(dialog.getByRole('status')).toContainText('ZeroDust is paused');
  await expect(dialog.getByRole('button', { name: /Private key/ })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: /MetaMask/ })).toBeDisabled();

  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await mockNetwork(page, user);
  await page.reload();
  await sticky(page).getByRole('button', { name: 'Sweep 1 chain' }).click();
  await expect(page.getByRole('dialog', { name: /chain with/ }).getByRole('button', { name: /Private key/ })).toBeEnabled();
  await expect(page.getByText('ZeroDust is paused')).toHaveCount(0);
});

test('sweeps a direct chain: plan checked and replayed in the page, signed here, sent to the chain, reported once', async ({ page }) => {
  const { key, swept, sent, reports } = await openAddress(page, { direct: true });
  const watch = await watchForKey(page, key);
  await sweepOnly(page, 'Arrives as gas on Base', ['Avalanche']);
  await useKey(page, key);
  await confirmSweep(page, 1);
  await expect(row(page, 'Avalanche')).toContainText('Done · 0 left', { timeout: 60_000 });
  // Two signed legacy transactions went to the chain's RPC: the fee, then the deposit
  expect(sent).toHaveLength(2);
  expect(sent.every((raw) => raw.startsWith('0xf8') || raw.startsWith('0xf9'))).toBe(true);
  expect(swept.has(43114)).toBe(true);
  // A direct sweep is reported once, done, with both transactions (the API never sees it otherwise)
  await expect.poll(() => reports.length).toBe(1);
  expect(reports[0]).toMatchObject({ kind: 'direct', outcome: 'done', chainId: 43114, route: 'gaszip', mode: 'route' });
  expect(reports[0]!.txHashes).toHaveLength(2);
  expect(reports[0]).not.toHaveProperty('failureKind');
  await watch.checkPage();
  expect(watch.leaks).toEqual([]);
  expect(watch.cspViolations).toEqual([]);
});

test('refuses a direct plan that pays someone else, and sends nothing', async ({ page }) => {
  const { key, sent } = await openAddress(page, { direct: true, tamper: true });
  await sweepOnly(page, 'Arrives as gas on Base', ['Avalanche']);
  await useKey(page, key);
  const dialog = confirmDialog(page);
  await expect(dialog.getByRole('heading', { name: 'Nothing can be swept right now' })).toBeVisible({ timeout: 30_000 });
  await expect(dialog.locator('.zd-cl', { hasText: 'Avalanche' })).toContainText(/Gas\.zip deposit does not name the address you set|safety check/);
  await expect(dialog.getByRole('button', { name: /^Sweep/ })).toHaveCount(0);
  expect(sent).toEqual([]);
});

test('a chain whose bridges cannot reach the destination stays with the rest, says where it goes instead, and goes there', async ({ page }) => {
  const { key, swept, sent } = await openAddress(page, { direct: true, onlyTo: 10 });
  // After the route is asked again (twice, 3 s apart), Avalanche is known not to reach Base, but Optimism
  const gas = group(page, 'Arrives as gas on Base');
  const avax = gas.locator('.ap-row', { hasText: 'Avalanche' });
  await expect(avax).toContainText('To Optimism, not Base', { timeout: 20_000 });
  await expect(avax).toContainText(/ETH on Optimism/);
  await expect(page.getByRole('heading', { name: /Can't reach/ })).toHaveCount(0);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT.replace('.png', '-alt.png') });
  await sweepOnly(page, 'Arrives as gas on Base', ['Avalanche']);
  await useKey(page, key);
  const dialog = confirmDialog(page);
  await expect(dialog.getByRole('heading', { name: 'Sweep 1 chain to Optimism?' })).toBeVisible({ timeout: 30_000 });
  await expect(dialog).toContainText('on Optimism');
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT.replace('.png', '-alt-confirm.png') });
  await confirmSweep(page, 1);
  await expect(row(page, 'Avalanche')).toContainText('Done · 0 left', { timeout: 60_000 });
  expect(sent).toHaveLength(2);
  expect(swept.has(43114)).toBe(true);
});

test('a sponsored chain no bridge takes to the destination right now is quoted to another chain and swept there with the rest', async ({ page }) => {
  const { key, quoted } = await openAddress(page, { busyTo: 10 });
  const gas = group(page, 'Arrives as gas on Base');
  const op = gas.locator('.ap-row', { hasText: 'Optimism' });
  // Base first, then the next candidate a bridge serves: Arbitrum
  await expect(op).toContainText('To Arbitrum, not Base', { timeout: 20_000 });
  await expect(op).toContainText(/ETH on Arbitrum/);
  await expect(page.locator('.ap-sticky')).toContainText('1 goes to another chain');
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT.replace('.png', '-busy.png') });
  await page.locator('.ap-sticky .btn-primary').click();
  await useKey(page, key);
  const dialog = confirmDialog(page);
  await expect(dialog.getByRole('heading', { name: 'Sweep 1 chain to Arbitrum?' })).toBeVisible({ timeout: 30_000 });
  await expect(dialog).toContainText('on Arbitrum');
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT.replace('.png', '-busy-confirm.png') });
  // The sweep's own quote goes to Arbitrum
  expect(quoted.filter((q) => q.from === 10).at(-1)?.to).toBe(42161);
});

test('a bridge that does not answer is asked once, not once per destination, and its chain is left out', async ({ page }) => {
  const { unanswered } = await openAddress(page, { silentFrom: 10 });
  const op = group(page, 'Arrives as gas on Base').locator('.ap-row', { hasText: 'Optimism' });
  await expect(op).toContainText('Bridges not answering', { timeout: 20_000 });
  await expect(op).not.toContainText('not Base');
  await expect(op.getByRole('checkbox')).not.toBeChecked();
  await page.waitForTimeout(2_000);
  expect(unanswered).toEqual([8453]);
  if (process.env.SHOT) { await op.scrollIntoViewIfNeeded(); await page.screenshot({ path: process.env.SHOT.replace('.png', '-silent.png') }); }
});

test('a passing "unknown" route does not send a chain elsewhere', async ({ page }) => {
  await openAddress(page, { direct: true, hiccups: 1 });
  await expect(group(page, 'Arrives as gas on Base')).toContainText('Avalanche');
  await page.waitForTimeout(4_000);
  await expect(group(page, 'Arrives as gas on Base')).toContainText('Avalanche');
  await expect(page.getByRole('heading', { name: /Can't reach/ })).toHaveCount(0);
});

test('the sweep reuses the page\'s route check instead of asking the API again', async ({ page }) => {
  // One address on ~30 chains made 95 route checks in 20 s and the API refused 35 (2026-10-27)
  const { key, routeChecks } = await openAddress(page, { direct: true });
  await expect(group(page, 'Arrives as gas on Base').locator('.ap-row', { hasText: 'Avalanche' }).locator('.ap-recv')).toContainText('ETH');
  await sweepOnly(page, 'Arrives as gas on Base', ['Avalanche']);
  await useKey(page, key);
  await expect(confirmDialog(page).getByRole('heading', { name: 'Sweep 1 chain to Base?' })).toBeVisible({ timeout: 30_000 });
  expect(routeChecks.filter((c) => c === `${AVAX}->8453`)).toHaveLength(1);
});

test('token delivery: Mitosis is swept to exactly 0 and arrives as MITO (a token) on BNB Chain, said plainly', async ({ page }) => {
  const { key, swept } = await openAddress(page, { mitosis: true });
  await openGroup(page, 'Arrives as a token');
  const tokens = group(page, 'Arrives as a token');
  await expect(tokens.locator('.ap-row', { hasText: 'Mitosis' })).toContainText('MITO on BNB Chain');
  await sweepOnly(page, 'Arrives as a token', ['Mitosis']);
  await useKey(page, key);
  const dialog = confirmDialog(page);
  await expect(dialog.getByRole('heading', { name: 'Sweep 1 chain as tokens?' })).toBeVisible({ timeout: 30_000 });
  await expect(dialog).toContainText('arrives as MITO on BNB Chain');
  await expect(dialog).toContainText(/MITO/);
  await confirmSweep(page, 1);
  await expect(row(page, 'Mitosis')).toContainText('Done · 0 left', { timeout: 60_000 });
  expect(swept.has(124816)).toBe(true);
});

test('token delivery, own wallet only: Endurance goes as ACE to this wallet on BNB Chain', async ({ page }) => {
  const { key, swept } = await openAddress(page, { endurance: true });
  await openGroup(page, 'Arrives as a token');
  await expect(group(page, 'Arrives as a token').locator('.ap-row', { hasText: 'Endurance' })).toContainText('ACE on BNB Chain');
  await sweepOnly(page, 'Arrives as a token', ['Endurance']);
  await useKey(page, key);
  await expect(confirmDialog(page)).toContainText('arrives as ACE on BNB Chain', { timeout: 30_000 });
  await confirmSweep(page, 1);
  await expect(row(page, 'Endurance')).toContainText('Done · 0 left', { timeout: 60_000 });
  expect(swept.has(648)).toBe(true);
});

test('token delivery to another recipient: Endurance is left out, the bridge pays only the sending wallet', async ({ page }) => {
  const { key, swept } = await openAddress(page, { endurance: true });
  await page.getByRole('button', { name: 'Send to another address' }).click();
  await page.getByRole('textbox', { name: 'Send to address' }).fill('0x2222222222222222222222222222222222222222');
  await page.getByRole('region', { name: 'Where swept gas goes' }).getByRole('button', { name: 'Use this address' }).click();
  await expect(page.getByRole('region', { name: 'Where swept gas goes' })).toContainText('(another address)');
  // Said on the row before anything is signed, and not selected
  await openGroup(page, 'Arrives as a token');
  const endurance = row(page, 'Endurance');
  await expect(endurance.getByText('Your wallet only')).toHaveAttribute('title', /can only be swept to your own wallet/);
  await expect(endurance.getByRole('checkbox')).not.toBeChecked();
  // Ticked anyway: the page refuses it before signing
  await sweepOnly(page, 'Arrives as a token', ['Endurance']);
  await useKey(page, key);
  const dialog = confirmDialog(page);
  await expect(dialog.getByRole('heading', { name: 'Nothing can be swept right now' })).toBeVisible({ timeout: 30_000 });
  await expect(dialog.locator('.zd-cl', { hasText: 'Endurance' })).toContainText('Stopped before signing');
  expect(swept.has(648)).toBe(false);
});

test('token exit: Telos leaves through its own bridge as TLOS (a token) on Base; fee, bridge send and the leftover, reported', async ({ page }) => {
  const { key, swept, sent, reports } = await openAddress(page, { telos: true });
  await openGroup(page, 'Arrives as a token');
  await expect(group(page, 'Arrives as a token').locator('.ap-row', { hasText: 'Telos' })).toContainText('TLOS on Base');
  await sweepOnly(page, 'Arrives as a token', ['Telos']);
  await useKey(page, key);
  const dialog = confirmDialog(page);
  await expect(dialog).toContainText('arrives as TLOS on Base', { timeout: 30_000 });
  await expect(dialog).not.toContainText('donated');
  await confirmSweep(page, 1);
  await expect(row(page, 'Telos')).toContainText('Done · 0 left', { timeout: 60_000 });
  // Fee, bridge send, then the leftover
  expect(sent).toHaveLength(3);
  expect(swept.has(TELOS)).toBe(true);
  await expect.poll(() => reports.length).toBe(1);
  expect(reports[0]).toMatchObject({ kind: 'direct', outcome: 'done', chainId: TELOS, route: 'oft', mode: 'exit' });
});

test('a direct chain below every bridge minimum says so before anything is signed', async ({ page }) => {
  await openAddress(page, { monad: true, tooSmall: 'direct' });
  const monad = row(page, 'Monad');
  const tag = monad.getByText('Below the minimum');
  await expect(tag).toBeVisible({ timeout: 30_000 });
  await expect(tag).toHaveAttribute('title', /needs at least 64\.2 MON/);
});

test('a sponsored chain too small at the check is left out with the minimum, not a failure', async ({ page }) => {
  const { key } = await openAddress(page, { mitosis: true, tooSmall: 'check' });
  await sweepOnly(page, 'Arrives as a token', ['Mitosis']);
  await useKey(page, key);
  await expect(confirmDialog(page).locator('.zd-cl', { hasText: 'Mitosis' })).toContainText('Too small to bridge: needs at least 17.94 MITO, add 17.41 more', { timeout: 30_000 });
});

test('a sponsored chain too small at the sweep names the minimum and is reported with a reference, never the key', async ({ page }) => {
  const { key, reports } = await openAddress(page, { mitosis: true, tooSmall: 'sweep' });
  await sweepOnly(page, 'Arrives as a token', ['Mitosis']);
  await useKey(page, key);
  await confirmSweep(page, 1);
  const mitosis = row(page, 'Mitosis');
  await expect(mitosis).toContainText('Too small to bridge: needs at least 17.94 MITO, add 17.41 more', { timeout: 60_000 });
  await expect(mitosis.getByText('Too small', { exact: true })).toBeVisible();
  await expect(mitosis).not.toContainText('Check needed');
  // Reported with a reference to quote, and the details to copy hold it, never the key
  await expect(mitosis).toContainText('Ref ZD-1A2B3C01');
  await expect(mitosis.getByRole('button', { name: 'Copy details' })).toBeVisible();
  await expect.poll(() => reports.length).toBe(1);
  expect(reports[0]).toMatchObject({ kind: 'sponsored', outcome: 'failed', failureKind: 'too-small', chainId: 124816, toChainId: 56 });
  expect(JSON.stringify(reports)).not.toContain(key.slice(2));
});

// The API does not offer Across (owner, 2026-10-02); the page still verifies one if it ever arrives
test('sweeps Monad through Across: gas-limit rules, deposit decoded and its Settler checked in the page', async ({ page }) => {
  const { key, swept, sent } = await openAddress(page, { monad: true });
  const watch = await watchForKey(page, key);
  await sweepOnly(page, 'Arrives as gas on Base', ['Monad']);
  await useKey(page, key);
  await confirmSweep(page, 1);
  await expect(row(page, 'Monad')).toContainText('Done · 0 left', { timeout: 60_000 });
  expect(sent).toHaveLength(2);
  expect(swept.has(143)).toBe(true);
  await watch.checkPage();
  expect(watch.leaks).toEqual([]);
  expect(watch.cspViolations).toEqual([]);
});

test('refuses an Across plan whose deposit pays someone else, and sends nothing', async ({ page }) => {
  const { key, sent } = await openAddress(page, { monad: true, tamper: true });
  await sweepOnly(page, 'Arrives as gas on Base', ['Monad']);
  await useKey(page, key);
  const dialog = confirmDialog(page);
  await expect(dialog.getByRole('heading', { name: 'Nothing can be swept right now' })).toBeVisible({ timeout: 30_000 });
  await expect(dialog.locator('.zd-cl', { hasText: 'Monad' })).toContainText(/fallback recipient is not the address you set|safety check/);
  expect(sent).toEqual([]);
});

test('the header says plainly when MetaMask is not installed', async ({ page }) => {
  await mockNetwork(page, privateKeyToAccount(generatePrivateKey()).address);
  await page.goto('/');
  await page.getByRole('button', { name: 'Connect MetaMask', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText(/MetaMask was not found in this browser/);
});

test("a row's details sweep just that chain", async ({ page }) => {
  const { key, swept } = await openAddress(page, { direct: true });
  await row(page, 'Avalanche').getByRole('button', { name: 'Details for Avalanche' }).click();
  await expect(row(page, 'Avalanche')).toContainText('Key only: MetaMask does not cover this chain.');
  await page.getByRole('button', { name: 'Sweep only Avalanche' }).click();
  await useKey(page, key);
  await expect(confirmDialog(page).getByRole('heading', { name: 'Sweep 1 chain to Base?' })).toBeVisible({ timeout: 30_000 });
  await confirmSweep(page, 1);
  await expect(row(page, 'Avalanche')).toContainText('Done · 0 left', { timeout: 60_000 });
  expect([...swept]).toEqual([43114]);
  // The other chains keep their own button
  await row(page, 'Optimism').getByRole('button', { name: 'Details for Optimism' }).click();
  await expect(page.getByRole('button', { name: 'Sweep only Optimism' })).toBeEnabled();
});

test('a row\'s details say how long its bridge usually takes; slow lately is said on the row itself', async ({ page }) => {
  const timings = (slowLately: boolean) => ({
    routes: { relay: { typicalSeconds: 18, p90Seconds: 40, samples: 12, slowLately } },
    pairs: { 'relay:10': { typicalSeconds: 9, samples: 4 } },
  });
  // Optimism has its own measured time
  await openAddress(page, { timings: timings(false) });
  await expect(row(page, 'Optimism').locator('.ap-recv')).toContainText('ETH', { timeout: 20_000 });
  await expect(row(page, 'Optimism')).not.toContainText('Relay');
  await row(page, 'Optimism').getByRole('button', { name: 'Details for Optimism' }).click();
  await expect(row(page, 'Optimism')).toContainText('Relay · usually 9s');
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await openAddress(page, { timings: timings(true) });
  const slow = row(page, 'Optimism').getByText('Relay · slower lately');
  await expect(slow).toBeVisible({ timeout: 20_000 });
  await expect(slow).toHaveAttribute('title', 'Usually 9s, but slower than usual lately');
});

test('one gas group: the key sweeps a MetaMask chain and a key-only chain together; the dialog says what MetaMask would leave', async ({ page }) => {
  const { key, swept, sent } = await openAddress(page, { direct: true });
  await sticky(page).getByRole('button', { name: 'Sweep 2 chains' }).click();
  const dialog = page.getByRole('dialog', { name: /Sweep 2 chains with/ });
  await expect(dialog.getByRole('button', { name: /MetaMask/ })).toContainText('Covers 1 of 2 · fails right now because of a bug in MetaMask 13.55 and later');
  await expect(dialog).toContainText('With MetaMask, Avalanche is left for later: it needs the key');
  await expect(dialog.getByRole('button', { name: /Private key/ })).toContainText('Covers all 2');
  await useKey(page, key);
  await confirmSweep(page, 2);
  await expect(row(page, 'Optimism')).toContainText('Done · 0 left', { timeout: 60_000 });
  await expect(row(page, 'Avalanche')).toContainText('Done · 0 left', { timeout: 60_000 });
  expect([...swept].sort()).toEqual([10, 43114].sort());
  expect(sent).toHaveLength(2);
});

test('a recipient on the scam list is said plainly and used only after a second step; a down check blocks nothing', async ({ page }) => {
  const SCAM = '0x101ce0cedd142f199c9ef61739ae59b6611a0fc0';
  await openAddress(page, { scam: [SCAM] });
  const dest = page.getByRole('region', { name: 'Where swept gas goes' });
  await dest.getByRole('button', { name: 'Send to another address' }).click();
  await dest.getByRole('textbox', { name: 'Send to address' }).fill(SCAM);
  await dest.getByRole('button', { name: 'Use this address' }).click();
  const warning = dest.getByRole('alert').filter({ hasText: "ScamSniffer's list of scam addresses" });
  await expect(warning).toBeVisible();
  // Nothing changed yet
  await expect(dest).toContainText('(this wallet)');
  await warning.getByRole('button', { name: "Don't use it" }).click();
  await expect(warning).toHaveCount(0);
  await expect(dest).toContainText('(this wallet)');
  // Asked again, and this time used on purpose
  await dest.getByRole('button', { name: 'Use this address' }).click();
  await dest.getByRole('alert').getByRole('button', { name: 'Use it anyway' }).click();
  await expect(dest).toContainText('(another address)');

  // The same-chain address gets the same check
  await openGroup(page, 'Stays on its own chain');
  const own = group(page, 'Stays on its own chain');
  await own.getByRole('textbox', { name: 'Address on each chain' }).fill(SCAM);
  await own.getByRole('button', { name: 'Use this address' }).click();
  await expect(own.getByRole('alert')).toContainText("ScamSniffer's list");
  await own.getByRole('button', { name: 'Use it anyway' }).click();
  await expect(own).toContainText("Each chain's gas goes to");

  // The check down: an address is used straight away, no warning
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await openAddress(page, { scam: [SCAM], scamCheckDown: true });
  const dest2 = page.getByRole('region', { name: 'Where swept gas goes' });
  await dest2.getByRole('button', { name: 'Send to another address' }).click();
  await dest2.getByRole('textbox', { name: 'Send to address' }).fill(SCAM);
  await dest2.getByRole('button', { name: 'Use this address' }).click();
  await expect(dest2).toContainText('(another address)');
});

test('a chain whose RPCs did not answer in time is named, never shown as empty, and Check again reads it', async ({ page }) => {
  await openAddress(page, { unchecked: 1 });
  const note = page.getByRole('status').filter({ hasText: "Couldn't read" });
  await expect(note).toHaveText(/Couldn't read Arbitrum just now, so it may hold gas that isn't shown here\./);
  await expect(page.getByRole('checkbox', { name: 'Select Arbitrum' })).toHaveCount(0);

  await note.getByRole('button', { name: 'Check again' }).click();
  await expect(note).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: 'Select Arbitrum' })).toBeVisible();
});

test('a closing chain: tagged, named in a notice, never offered or defaulted as the destination', async ({ page }) => {
  // Base holds the most gas, so it would be the default destination; it is closing instead
  await openAddress(page, { closing: { 8453: 'closing' } });
  const note = page.locator('.ap-closing');
  await expect(note).toContainText('Base closes on 31 October. Sweep the');
  await expect(note).toContainText("ZeroDust won't send anything there.");
  // The notice stands clear of the first group (it touched it until 2026-12-23)
  const [noteBox, groupBox] = [await note.boundingBox(), await page.locator('section.ap-grp').first().boundingBox()];
  expect(groupBox!.y - (noteBox!.y + noteBox!.height)).toBeGreaterThanOrEqual(12);
  await expect(page.locator('li.ap-row', { hasText: 'Base' }).locator('.tag.warn')).toHaveText('Closes 31 Oct');
  const dest = page.getByRole('region', { name: 'Where swept gas goes' });
  await expect(dest).not.toContainText('Base');
  await dest.getByRole('button', { name: 'Change chain' }).click();
  await expect(page.getByRole('dialog').getByText('Base', { exact: true })).toHaveCount(0);
});

test('several closing chains are one line with the first date, opened for each one', async ({ page }) => {
  await openAddress(page, { closing: { 8453: 'closing', [AVAX]: 'closing' }, direct: true });
  const note = page.locator('.ap-closing');
  await expect(note.locator('summary')).toHaveText('2 chains are closing, the first on 31 October. Sweep them before then.');
  await expect(note.getByText('Base closes on 31 October.')).toBeHidden();
  await note.locator('summary').click();
  await expect(note.getByText('Base closes on 31 October.')).toBeVisible();
  await expect(note.getByText('Avalanche closes on 31 October.')).toBeVisible();
});

test('on a phone, the first balance shows above the bar on the first screen, closing notice included', async ({ page }) => {
  // What Safari's own bars leave of a 390 x 844 iPhone
  await page.setViewportSize({ width: 390, height: 664 });
  await openAddress(page, { many: 14, direct: true, closing: { 8453: 'closing', 10: 'closing' } });
  await expect(page.locator('.ap-closing')).toBeVisible();
  await expect(sticky(page)).toContainText('you receive at least');
  const amount = (await page.locator('.ap-row .ap-bal').first().boundingBox())!;
  const bar = (await sticky(page).boundingBox())!;
  expect(amount.y + amount.height).toBeLessThanOrEqual(bar.y);
  // The search waits behind its icon
  await expect(page.getByRole('searchbox')).toBeHidden();
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page.getByRole('searchbox')).toBeFocused();
});

test('the other groups start as one line each; the gas group is open', async ({ page }) => {
  await openAddress(page, { mitosis: true });
  await expect(row(page, 'Optimism')).toBeVisible();
  const tokens = group(page, 'Arrives as a token');
  await expect(tokens).toContainText('1 chain');
  await expect(row(page, 'Mitosis')).toHaveCount(0);
  await openGroup(page, 'Arrives as a token');
  await expect(row(page, 'Mitosis')).toBeVisible();
  // Opening a group selects nothing: the bar still sweeps the gas group
  await expect(row(page, 'Mitosis').getByRole('checkbox')).not.toBeChecked();
  await expect(sticky(page)).toContainText('1 chain · you receive at least');
});

test('a long group shows its 8 largest balances; the bar counts all of them, and the rest open on request', async ({ page }) => {
  await openAddress(page, { many: 14 });
  const gas = group(page, /^Arrives as gas/);
  await expect(gas.locator('.ap-row')).toHaveCount(8);
  const total = Number((await gas.locator('.ap-grp-sub').innerText()).match(/^\d+/)![0]);
  expect(total).toBeGreaterThan(10);
  await expect(sticky(page).getByRole('button', { name: `Sweep ${total} chains` })).toBeVisible();
  // On a phone nothing in a row runs past the card's edge
  await page.setViewportSize({ width: 390, height: 844 });
  const card = (await gas.boundingBox())!;
  for (const cell of await gas.locator('.ap-row > *, .ap-row .tag').all()) {
    const box = await cell.boundingBox();
    if (box) expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width);
  }
  await gas.getByRole('button', { name: `Show ${total - 8} more` }).click();
  await expect(gas.locator('.ap-row')).toHaveCount(total);
});

test('past its cut-off a sponsored chain leaves the groups and points to its own bridge; a direct chain sweeps without a fee', async ({ page }) => {
  await openAddress(page, { closing: { 10: 'cutoff', [AVAX]: 'cutoff' }, direct: true });
  const note = page.locator('.ap-closing');
  await expect(note).toContainText('Optimism closes on 31 October and ZeroDust stopped sweeping it on 28 October.');
  await expect(note.getByRole('link', { name: "Optimism's announcement" })).toHaveAttribute('href', 'https://example.org/optimism-closing');
  await expect(page.getByRole('checkbox', { name: 'Select Optimism' })).toHaveCount(0);
  await expect(note).toContainText('Avalanche closes on 31 October.');
  await expect(note).toContainText('No ZeroDust fee in its last days.');
  await expect(page.getByRole('checkbox', { name: 'Select Avalanche' })).toBeVisible();
});

test("own bridges: one list with each chain's summary, Fraxtal's FRAX shown arriving as FXS, and the sweep held until it is understood", async ({ page }) => {
  const { key } = await openAddress(page, { nova: true, fraxtal: true });
  await openGroup(page, 'Native bridges only');
  await group(page, 'Native bridges only').getByRole('checkbox', { name: /^Select all in/ }).check();
  await page.locator('.ap-sticky .btn-primary').click();
  await useKey(page, key);
  const dialog = confirmDialog(page);
  const sweep = dialog.getByRole('button', { name: 'Sweep 2 chains' });
  await expect(sweep).toBeVisible({ timeout: 30_000 });
  // Focus starts on Back, not on a link in the list
  await expect(dialog.getByRole('button', { name: 'Back' })).toBeFocused();
  // What arrives from Fraxtal is FXS, a token, never counted as ETH
  await expect(dialog.locator('.zd-cl', { hasText: 'Fraxtal' })).toContainText('0.532554 FXS');
  const note = dialog.getByRole('note');
  await expect(note).toContainText('Nothing arrives by itself');
  await expect(note.locator('.zd-native-chain', { hasText: 'Arbitrum Nova' })).toContainText('Claim it after about 6.5 days.');
  await expect(note.locator('.zd-native-chain', { hasText: 'Fraxtal' })).toContainText('Prove it within a few hours, then claim it after about 7 days in total.');
  await expect(note.locator('.zd-native-chain', { hasText: 'Fraxtal' })).toContainText('Arrives as FXS (Frax Share), a token on Ethereum, not ETH.');
  await expect(note.getByRole('link', { name: /Arbitrum Bridge/ })).toHaveAttribute('href', 'https://bridge.arbitrum.io');
  await expect(note).not.toContainText('https://');
  await expect(sweep).toBeDisabled();
  await dialog.getByRole('checkbox', { name: /I understand/ }).check();
  await expect(sweep).toBeEnabled();
});

test("any row's menu gives its whole balance to ZeroDust, or burns it, on its own chain: no bridge, and said before signing", async ({ page }) => {
  const { key, quoted } = await openAddress(page, { mitosis: true });
  await openGroup(page, /Arrives as a token/);
  const mitosis = row(page, 'Mitosis');
  // Still in its own group: a small balance is not an unbridgeable chain
  await expect(group(page, /Arrives as a token/).locator('.ap-row', { hasText: 'Mitosis' })).toBeVisible();
  const more = mitosis.getByRole('button', { name: 'Details for Mitosis' });
  await more.click();
  const options = page.getByRole('group', { name: 'Details for Mitosis' });
  await expect(options.getByRole('button')).toHaveText(['Sweep only Mitosis', 'Donate it to ZeroDust', 'Burn it']);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT.replace('.png', '-menu.png') });
  await page.keyboard.press('Escape');
  await expect(options).toBeHidden();
  await expect(more).toBeFocused();
  await more.click();
  await options.getByRole('button', { name: 'Donate it to ZeroDust' }).click();
  await useKey(page, key);
  const dialog = confirmDialog(page);
  await expect(dialog.getByRole('heading', { name: 'Donate everything on Mitosis to ZeroDust?' })).toBeVisible({ timeout: 30_000 });
  await expect(dialog).toContainText("The whole balance goes to ZeroDust's address on the same chain (0x01eD…ff7D)");
  await expect(dialog).toContainText('Donated to ZeroDust · 1');
  await expect(dialog.getByRole('button', { name: 'Donate 1 chain' })).toBeVisible();
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT.replace('.png', '-donate.png') });
  // Quoted on Mitosis itself, to ZeroDust's address
  expect(quoted.filter((q) => q.from === 124816).at(-1)).toEqual({ from: 124816, to: 124816, destination: '0x01eD5c94DE39E73C986b98B85C2c0A3d1BEDff7D' });
});

test('the bar under the list donates every selected chain in one go, each on its own chain', async ({ page }) => {
  const { key, quoted } = await openAddress(page, { mitosis: true, endurance: true });
  await openGroup(page, /Arrives as a token/);
  await group(page, /Arrives as a token/).getByRole('checkbox', { name: /^Select all in/ }).check();
  const more = page.getByRole('button', { name: 'More for the selected chains' });
  await more.click();
  const options = page.getByRole('group', { name: 'Other ways out for the selected chains' });
  await expect(options).toContainText('Instead of bridging them, on each chain itself:');
  await expect(options.getByRole('button')).toHaveText(['Donate 2 chains to ZeroDust', 'Burn 2 chains', 'Cancel']);
  await expect(options.getByRole('button', { name: 'Donate 2 chains to ZeroDust' })).toBeFocused();
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT.replace('.png', '-bar.png') });
  await page.keyboard.press('Escape');
  await expect(options).toBeHidden();
  await expect(more).toBeFocused();
  await more.click();
  await options.getByRole('button', { name: 'Donate 2 chains to ZeroDust' }).click();
  await useKey(page, key);
  const dialog = confirmDialog(page);
  await expect(dialog.getByRole('button', { name: 'Donate 2 chains' })).toBeVisible({ timeout: 30_000 });
  await expect(dialog.getByRole('heading', { name: 'Donate everything on Endurance and Mitosis to ZeroDust?' })).toBeVisible();
  await expect(dialog).toContainText('Donated to ZeroDust · 2');
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT.replace('.png', '-donate2.png') });
  for (const from of [124816, 648]) {
    expect(quoted.filter((q) => q.from === from).at(-1)).toEqual({ from, to: from, destination: '0x01eD5c94DE39E73C986b98B85C2c0A3d1BEDff7D' });
  }
});

// 2026-11-26: the key was entered, the dialog closed, and the confirmation never opened: one chain's
// check waited on a network that never answered. Now each request has its own time limit, and each
// chain's whole check one more (for what a request limit cannot reach, like the fork replay's reads).
test('from picking how to sign until the confirmation opens, the page says it is checking and takes no second sweep', async ({ page }) => {
  const { key } = await openAddress(page, { direct: true });
  // The session's own balance reload: held until the test has looked at the page
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route((url) => url.pathname.startsWith('/balances/'), async (route) => {
    await held;
    await route.fallback();
  });
  await sweepOnly(page, 'Arrives as gas on Base', ['Avalanche', 'Optimism']);
  await useKey(page, key);
  await expect(sticky(page).getByRole('button', { name: 'Checking…' })).toBeDisabled();
  await row(page, 'Avalanche').getByRole('button', { name: 'Details for Avalanche' }).click();
  await expect(page.getByRole('button', { name: 'Sweep only Avalanche' })).toBeDisabled();
  await expect(page.getByRole('status').filter({ hasText: 'Checking 2 chains before you confirm' })).toHaveCount(1);
  await expect(confirmDialog(page)).not.toBeVisible();
  release();
  const dialog = confirmDialog(page);
  await expect(dialog.getByRole('button', { name: 'Sweep 2 chains' })).toBeVisible({ timeout: 30_000 });
  // Back: the page's own buttons are back
  await dialog.getByRole('button', { name: 'Back' }).click();
  await expect(sticky(page).getByRole('button', { name: 'Sweep 2 chains' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Sweep only Avalanche' })).toBeEnabled();
});

test('a chain whose plan request never answers is left out after its request limit; the confirmation opens for the rest', async ({ page }) => {
  test.setTimeout(90_000);
  const { key } = await openAddress(page, { direct: true });
  // Avalanche's plan: the API takes the request and never answers
  await page.route((url) => url.pathname === '/direct/prepare', () => {});
  await sweepOnly(page, 'Arrives as gas on Base', ['Avalanche', 'Optimism']);
  await useKey(page, key);
  const dialog = confirmDialog(page);
  await expect(dialog.getByRole('button', { name: 'Sweep 1 chain' })).toBeVisible({ timeout: 45_000 });
  await expect(dialog).toContainText('Not included · 1');
  await expect(dialog.locator('.zd-cl-out', { hasText: 'Avalanche' })).toContainText('Took too long to check');
});

test("a chain whose check outlives its time limit is left out and stays out, whatever it answers later", async ({ page }) => {
  await page.clock.install();
  const { key } = await openAddress(page, { direct: true });
  // Avalanche's node answers every request, but each only after 15 s: under every request's own
  // limit, while the whole check runs past the chain's limit
  const held: Array<() => void> = [];
  let slow = true;
  await page.route((url) => url.origin === 'https://api.avax.network', async (route) => {
    if (!slow || route.request().method() !== 'POST') return route.fallback();
    await new Promise<void>((resolve) => { held.push(resolve); });
    await route.fallback();
  });
  await sweepOnly(page, 'Arrives as gas on Base', ['Avalanche', 'Optimism']);
  await useKey(page, key);
  const dialog = confirmDialog(page);
  const one = dialog.getByRole('button', { name: 'Sweep 1 chain' });
  for (let i = 0; i < 12 && !(await one.isVisible()); i++) {
    await expect.poll(() => held.length, { timeout: 10_000 }).toBeGreaterThan(0).catch(() => {});
    await page.clock.runFor(15_000);
    for (const release of held.splice(0)) release();
    await page.waitForTimeout(300);
  }
  await expect(one).toBeVisible({ timeout: 10_000 });
  await expect(dialog.locator('.zd-cl-out', { hasText: 'Avalanche' })).toContainText('Took too long to check');
  // The rest of its check answers now: it must not come back under the open confirmation
  slow = false;
  for (const release of held.splice(0)) release();
  await page.clock.runFor(60_000);
  await expect(one).toBeVisible();
  await expect(dialog.locator('.zd-cl-out', { hasText: 'Avalanche' })).toContainText('Took too long to check');
});
