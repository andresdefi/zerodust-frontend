import { formatAmount } from '../lib/format';
import { nativeExitOf, parentOf, waitText } from '../sweep/native';
import { minimumOf, tooSmallText } from '../sweep/outcome';
import { durationText, type ExpectedTime } from '../sweep/timing';
import { tokenRouteOf, type FixedFee, type GroupKey } from './groups';
import { directRouteName, type AddressRow, type Estimate } from './useAddress';

// What a chain's row says about its way out. The row itself shows the chain, the amount and what
// arrives; the bridge's name waits in the row's details unless it costs or changes something.

/** A bridge keeping more than this share of a chain's value is flagged next to it */
const BRIDGE_TAKES_FLAG = 0.5;

export interface RowInput {
  row: AddressRow;
  group: GroupKey;
  destination: number | null;
  destName: string | null;
  destToken: { token: string; decimals: number } | null;
  estimate: Estimate | undefined;
  /** No bridge reaches the destination right now: the chain it goes to instead */
  arrivesOn: string | undefined;
  destPrice: number | undefined;
  unknownRoute: boolean;
  /** Below every bridge's minimum (direct chains: known before any quote) */
  minimum: bigint | undefined;
  /** Its bridge keeps a fixed fee whatever the amount (Meson), and the chain it reaches */
  fixedFee: FixedFee | undefined;
  nameOf: (chainId: number) => string;
  /** How long its bridge usually takes from this chain, when measured */
  usual: ExpectedTime | null;
  /** Its bridge pays only the sending wallet, and the gas is set to go elsewhere */
  senderOnly: boolean;
}

export interface RowInfo {
  route: { text: string; tone: 'ok' | 'warn' | 'acc' | 'plain'; title?: string };
  /** What arrives, or '' while not known */
  receive: string;
  /** The route is ordinary: named in the row's details, not on the row */
  quiet: boolean;
  /** Something to know before sweeping it: counted when the row is folded away */
  flagged: boolean;
}

export function rowInfo({ row, group, destination, destName, destToken, estimate, arrivesOn, destPrice, unknownRoute, minimum, fixedFee, nameOf, usual, senderOnly }: RowInput): RowInfo {
  const token = tokenRouteOf(row.chainId, destination);
  let route: RowInfo['route'];
  let receive = '';
  if (group === 'gas') {
    if (destination === null) route = { text: 'Choose a chain', tone: 'plain' };
    else if (minimum !== undefined) route = { text: 'Below the minimum', tone: 'warn', title: tooSmallText(minimum, row) };
    else if ((unknownRoute || estimate?.timedOut) && !estimate?.receive) route = { text: 'Bridges not answering', tone: 'warn', title: 'No bridge confirmed or refused a route just now. Try again in a few minutes.' };
    else if (estimate?.error) {
      const least = minimumOf(estimate.error, row.decimals);
      route = least !== null || /too (small|low)|minimum/i.test(estimate.error)
        ? { text: 'Below the minimum', tone: 'warn', title: least !== null ? tooSmallText(least, row) : estimate.error }
        : { text: 'No quote right now', tone: 'warn', title: estimate.error };
    }
    else if (estimate?.route) {
      // Flag a bridge that keeps most of the value (owner, 2026-10-08)
      const arrivesUsd = estimate.receive !== undefined && destToken && destPrice ? (Number(estimate.receive) / 10 ** destToken.decimals) * destPrice : null;
      const takes = arrivesUsd !== null && row.usd ? 1 - arrivesUsd / row.usd : 0;
      // A fixed fee whatever the amount (Meson): said on the row, not only in the total (owner, 2026-10-13)
      const fixed = estimate.bridgeFee !== undefined ? `${formatAmount(estimate.bridgeFee, row.decimals)} ${row.token}` : null;
      const fixedTitle = fixed ? `${estimate.route} keeps a fixed ${fixed} of every transfer from ${row.name}, whatever the amount. What you receive is after it.` : undefined;
      route = takes > BRIDGE_TAKES_FLAG ? { text: `Bridge takes ${Math.round(takes * 100)}%`, tone: 'warn', title: fixedTitle }
        : fixed ? { text: `${estimate.route} · fixed fee ${fixed}`, tone: 'acc', title: fixedTitle }
        : usual?.slowLately ? { text: `${estimate.route} · slower lately`, tone: 'warn', title: `Usually ${durationText(usual.seconds)}, but slower than usual lately` }
        : usual ? { text: `${estimate.route} · usually ${durationText(usual.seconds)}`, tone: 'ok' }
        : { text: estimate.route, tone: 'ok' };
      // Said first: it does not arrive where the rest does (owner, 2026-10-19)
      if (arrivesOn) route = { text: fixed ? `To ${arrivesOn} · ${estimate.route} keeps ${fixed}` : `To ${arrivesOn}, not ${destName}`, tone: 'warn', title: `No bridge takes ${row.token} from ${row.name} to ${destName} right now, so it goes to ${arrivesOn} instead (${estimate.route}), to the same address. ${route.title ?? ''}`.trim() };
    }
    else route = { text: row.chainId === destination ? 'Same chain' : 'Checking…', tone: 'plain' };
    if (estimate?.receive !== undefined && destToken && minimum === undefined) receive = `${formatAmount(estimate.receive, destToken.decimals)} ${destToken.token}${arrivesOn ? ` on ${arrivesOn}` : ''}`;
  } else if (group === 'token' && token) {
    route = senderOnly
      ? { text: 'Your wallet only', tone: 'warn', title: `${row.name} can only be swept to your own wallet: its bridge pays only the wallet that sends` }
      : { text: `${token.symbol} on ${token.toChainName}`, tone: 'acc', ...(token.alsoTo ? { title: `${row.name} can also go to ${token.alsoTo.join(' or ')} as ${token.symbol}: choose it as the destination` } : {}) };
      } else if (group === 'elsewhere') {
    route = { text: `Not to ${destName}`, tone: 'warn' };
    receive = 'Pick another chain';
    // Its only bridge keeps a fixed fee (Meson from opBNB): said before the chain is picked
    if (fixedFee) {
      const fee = `${formatAmount(fixedFee.amount, row.decimals)} ${row.token}`;
      route = { text: `Only to ${nameOf(fixedFee.toChainId)}`, tone: 'warn', title: `${directRouteName(fixedFee.bridge)} keeps a fixed ${fee} of every transfer from ${row.name}, whatever the amount` };
      receive = `${directRouteName(fixedFee.bridge)} keeps ${fee}`;
    }
  } else if (group === 'claim' && nativeExitOf(row.chainId)) {
    const exit = nativeExitOf(row.chainId)!;
    route = exit.relayed
      ? { text: `Native bridge · arrives in ${waitText(exit)}`, tone: 'acc', title: `${row.name}'s own bridge to ${parentOf(exit).name}: its relayer delivers it, nothing to claim` }
      : { text: `Native bridge · claim in ${waitText(exit)}`, tone: 'acc', title: `${row.name}'s own bridge to ${parentOf(exit).name}: you claim it there, on this page${exit.bridge ? ` or on ${exit.bridge.name}` : ''}` };
    receive = exit.token ? `as ${exit.token.symbol} on ${parentOf(exit).name}` : exit.relayed ? `on ${parentOf(exit).name}, by itself` : `on ${parentOf(exit).name}, once claimed`;
  } else {
    route = { text: 'Same chain only', tone: 'plain' };
    receive = 'the address you give';
  }
  const quiet = route.tone === 'ok' || route.text === 'Same chain' || group === 'own-chain';
  return { route, receive, quiet, flagged: route.tone === 'warn' || (group === 'gas' && route.tone === 'acc') };
}
