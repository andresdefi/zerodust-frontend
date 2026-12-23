import { describe, expect, it } from 'vitest';
import { rowInfo, type RowInput } from '../src/address/row-info';

const base: RowInput = {
  row: { chainId: 10, name: 'Optimism', token: 'ETH', decimals: 18, balance: 10n ** 18n, usd: 2000, explorerUrl: '', direct: false, metamask: true } as RowInput['row'],
  group: 'gas', destination: 8453, destName: 'Base', destToken: { token: 'ETH', decimals: 18 },
  estimate: { route: 'Relay', receive: 99n * 10n ** 16n } as RowInput['estimate'],
  arrivesOn: undefined, destPrice: 2000, unknownRoute: false, minimum: undefined, fixedFee: undefined,
  nameOf: (id) => `chain ${id}`, usual: null, senderOnly: false,
};

// The row hides only an ordinary bridge: anything that costs or changes something stays on it
describe('row info', () => {
  it('an ordinary route is quiet: only what arrives is on the row', () => {
    expect(rowInfo(base)).toMatchObject({ quiet: true, flagged: false, receive: '0.99 ETH' });
  });
  it.each<[string, Partial<RowInput>, string]>([
    ['a bridge that keeps most of the value', { estimate: { route: 'Relay', receive: 3n * 10n ** 17n } as RowInput['estimate'] }, 'Bridge takes 70%'],
    ['another arrival chain', { arrivesOn: 'Arbitrum' }, 'To Arbitrum, not Base'],
    ['a fixed fee', { estimate: { route: 'Meson', receive: 99n * 10n ** 16n, bridgeFee: 10n ** 16n } as RowInput['estimate'] }, 'Meson · fixed fee 0.01 ETH'],
    ['below the minimum', { minimum: 2n * 10n ** 18n }, 'Below the minimum'],
    ['no answer', { estimate: undefined, unknownRoute: true }, 'Bridges not answering'],
  ])('%s stays on the row, and is counted when folded away', (_name, over, text) => {
    const info = rowInfo({ ...base, ...over });
    expect(info.route.text).toBe(text);
    expect(info).toMatchObject({ quiet: false, flagged: true });
  });
});
