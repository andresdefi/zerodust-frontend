import { useEffect, useRef, useState } from 'react';
import { isAddressEqual, type Address } from 'viem';
import { KeyEntry } from '../components/KeyEntry';
import { ChainIcon } from '../components/ChainIcon';
import { BURN_ADDRESS, TOKEN_EXITS, ZERODUST_ADDRESS } from '../direct/plan';
import { formatAmount, formatUsd, listNames, shortAddress, usdValue } from '../lib/format';
import { connectMetaMask, findMetaMask, walletErrorText, type MetaMaskSession } from '../sweep/metamask';
import { isPaused, useServiceStatus } from '../sweep/status';
import { useSweep, type SweepModel } from '../sweep/useSweep';
import type { Row, RowState, Wallet } from '../sweep/sweep-types';
import { minimumOf, tooSmallText } from '../sweep/outcome';
import { tokenRouteOf, type GroupKey } from './groups';
import type { AddressRow } from './useAddress';
import { OFFLINE } from '../lib/env';
import { rpcCall } from '../lib/rpc';
import { claimCostWei, nativeExitOf, nativeSummary, parentOf, startByMs } from '../sweep/native';
import { track } from '../lib/events';

// Sweeping one group from the address page (redesign phase 3): pick how to sign, then
// the proven sweep machinery (sweep/useSweep.ts) checks every chain with real quotes,
// the confirm dialog shows what happens, and the rows show progress until each chain
// reads exactly 0 and its bridge delivers.

/** Per route in the confirm dialog: rows shown before "+N more" */
const ROUTE_ROWS = 8;
/** A bridge keeping more than this share of a chain's value is called out before signing */
const BRIDGE_TAKES_FLAG = 0.5;

export interface SweepPlan {
  group: GroupKey;
  chains: AddressRow[];
  destination: number;
  recipient: Address;
  /** 'own-chain' group: where on each chain the gas goes */
  ownChainAddress?: Address;
  /** 'elsewhere' group: the chain these go to instead */
  elsewhereChain?: number;
  /** Gas group chains no bridge takes to the destination right now: the chain each goes to instead */
  alts?: Record<number, number>;
  /** Instead of the group's way out: give it all to ZeroDust, or burn it, on its own chain */
  give?: 'donate' | 'burn';
}

function useDialog(open: boolean) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return ref;
}

/** "Sweep with": MetaMask (the chains it covers, no key) or the key (every chain) */
export function SweepWithDialog({ open, plan, address, session, onWallet, onClose }: {
  open: boolean;
  plan: SweepPlan | null;
  address: Address;
  /** MetaMask already connected on this address: used as is, no second connect */
  session: MetaMaskSession | null;
  onWallet: (wallet: Wallet) => void;
  onClose: () => void;
}) {
  const ref = useDialog(open);
  useEffect(() => { if (open) track('sweep-dialog'); }, [open]);
  // The offline file is key-only: straight to the key
  const start = OFFLINE ? 'key' : 'choose';
  const [mode, setMode] = useState<'choose' | 'key'>(start);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const status = useServiceStatus();
  const paused = isPaused(status);
  const chains = plan?.chains ?? [];
  // A chain's own bridge is signed with the key only (the API refuses it with a MetaMask permission)
  const keyOnlyGroup = plan?.group === 'claim';
  const covered = keyOnlyGroup ? [] : chains.filter((c) => c.metamask && !c.direct);
  const left = keyOnlyGroup ? chains : chains.filter((c) => !c.metamask || c.direct);
  const n = chains.length;

  const close = () => { setMode(start); setError(null); onClose(); };
  const connectWithMetaMask = async () => {
    if (session) {
      onWallet({ kind: 'metamask', session });
      return;
    }
    setBusy(true);
    setError(null);
    track('metamask-connect');
    let connecting = false;
    try {
      const provider = await findMetaMask();
      if (!provider) {
        track('metamask-missing');
        throw new Error('MetaMask was not found in this browser. Use the key, or open this page where MetaMask is installed.');
      }
      connecting = true;
      const session = await connectMetaMask(provider);
      connecting = false;
      track('metamask-connected');
      if (!isAddressEqual(session.address, address)) throw new Error(`MetaMask is on ${shortAddress(session.address)}. Switch MetaMask to ${shortAddress(address)}, the address on this page, and try again.`);
      setMode('choose');
      onWallet({ kind: 'metamask', session });
    } catch (e) {
      if (connecting) track('metamask-refused');
      setError(walletErrorText(e, 'the connection'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog ref={ref} className="modal zd-with" onClose={close} aria-labelledby="with-title">
      <div className="modal-head">
        <h3 id="with-title">Sweep {n} {n === 1 ? 'chain' : 'chains'} with{OFFLINE ? ' the key' : ''}</h3>
        <button type="button" className="iconbtn" onClick={close} aria-label="Close">✕</button>
      </div>
      {paused && <p className="status-notice" role="status">{status?.message ?? 'ZeroDust is paused right now. Sweeps resume automatically; please come back shortly.'}</p>}
      {mode === 'choose' ? (
        <>
          <p className="lead">Pick how to sign. Nothing is sent until you confirm the next step.</p>
          <div className="zd-opts">
            <button type="button" className="zd-opt" onClick={() => { track('sweep-with-key'); setMode('key'); }} disabled={paused}>
              <span className="zd-opt-ic" aria-hidden="true">🔑</span>
              <span className="zd-opt-t"><b>Private key</b><span>Covers {n === 1 ? 'it' : `all ${n}`} · stays on this page, never sent</span></span>
            </button>
            {covered.length > 0 && (
              <button type="button" className="zd-opt" onClick={() => void connectWithMetaMask()} disabled={busy || paused}>
                <span className="zd-opt-ic" aria-hidden="true">🦊</span>
                <span className="zd-opt-t"><b>MetaMask</b><span>Covers {covered.length === n ? (n === 1 ? 'it' : `all ${n}`) : `${covered.length} of ${n}`} · fails right now because of a bug in MetaMask 13.55 and later</span></span>
                {/* Not "Recommended" while MetaMask's permission bug (13.55+, walletErrorText) blocks it */}
                {(busy || session) && <span className="tag ok">{busy ? 'Connecting…' : 'Connected'}</span>}
              </button>
            )}
          </div>
          {covered.length > 0 && left.length > 0 && (
            <p className="zd-note">With MetaMask, {left.map((c) => c.name).join(', ')} {left.length === 1 ? 'is' : 'are'} left for later: {left.length === 1 ? 'it needs' : 'they need'} the key. You can sweep {left.length === 1 ? 'it' : 'them'} afterwards, or use the offline page.</p>
          )}
          {error && <p className="field-error" role="alert">{error}</p>}
        </>
      ) : (
        <>
          <KeyEntry
            title="Use the private key"
            help={`Type or paste the private key of ${shortAddress(address)}, the address on this page.`}
            onAccount={(account) => {
              if (!isAddressEqual(account.address, address)) {
                setError(`That key belongs to ${shortAddress(account.address)}, not ${shortAddress(address)}. Nothing was loaded.`);
                return;
              }
              track('key-entered');
              setMode(start);
              setError(null);
              onWallet({ kind: 'key', account });
            }}
          />
          {error && <p className="field-error" role="alert">{error}</p>}
          {!OFFLINE && <button type="button" className="linkbtn zd-back" onClick={() => { setMode('choose'); setError(null); }}>Back</button>}
        </>
      )}
    </dialog>
  );
}

/**
 * Runs one group's sweep with the chosen wallet: applies the page's destination, recipient and
 * the group's way out, checks every chain, asks for confirmation, sweeps, and reports each
 * chain's state back to the page as it goes.
 */
/** Where a sweep session is: everything before 'confirm' runs with no dialog open */
export type SessionStep = 'route' | 'choices' | 'check' | 'checking' | 'confirm' | 'sweeping' | 'done';

export function SweepSession({ wallet, plan, onProgress, onStep, onEnd }: {
  wallet: Wallet;
  plan: SweepPlan;
  onProgress: (states: Record<number, RowState>, bridgeOf: Record<number, string>) => void;
  /** The page says it is still checking: without it, picking a wallet looked like nothing happened */
  onStep: (step: SessionStep) => void;
  onEnd: () => void;
}) {
  const model = useSweep(wallet);
  const [step, setStep] = useState<SessionStep>('route');
  useEffect(() => { onStep(step); }, [step, onStep]);
  const ids = plan.chains.map((c) => c.chainId);
  const loaded = model.stage !== 'loading';

  // 1. Where everything goes (a new destination resets the hook's routes, so choices come after)
  useEffect(() => {
    if (!loaded || step !== 'route') return;
    model.setDestination(plan.destination);
    model.setRecipient(plan.recipient);
    // A step per render: each step needs the state the previous one committed (useSweep's own setters)
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setStep('choices');
  }, [loaded, step, model, plan]);

  // 2. The group's way out, then exactly its chains
  useEffect(() => {
    if (step !== 'choices') return;
    for (const c of plan.chains) {
      if (plan.give) {
        model.setChoice(c.chainId, plan.give);
      } else if (plan.alts?.[c.chainId] !== undefined) {
        model.setChoice(c.chainId, 'elsewhere', plan.alts[c.chainId]);
      } else if (plan.group === 'token') {
        if (c.direct && TOKEN_EXITS[c.chainId]) model.setChoice(c.chainId, 'exit-donate');
        else model.setChoice(c.chainId, 'elsewhere', tokenRouteOf(c.chainId, plan.destination)?.toChainId);
      } else if (plan.group === 'elsewhere' && plan.elsewhereChain !== undefined) {
        model.setChoice(c.chainId, 'elsewhere', plan.elsewhereChain);
      } else if (plan.group === 'own-chain' && plan.ownChainAddress) {
        model.setChoice(c.chainId, 'address', undefined, plan.ownChainAddress);
      } else if (plan.group === 'claim') {
        model.setChoice(c.chainId, 'native');
      }
    }
    model.select(new Set(ids));
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setStep('check');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  // 3. Real quotes and plans for every chain (nothing signed)
  useEffect(() => {
    if (step !== 'check') return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setStep('checking');
    void model.check().then(() => setStep('confirm'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  useEffect(() => { onProgress(model.states, model.bridgeOf); }, [model.states, model.bridgeOf, onProgress]);

  const confirm = async () => {
    setStep('sweeping');
    await model.sweep();
    setStep('done');
  };

  return (
    <ConfirmSweep
      open={step === 'confirm'}
      model={model}
      plan={plan}
      onCancel={onEnd}
      onConfirm={() => void confirm()}
    />
  );
}

/** Why a chain was left out of the confirmation, in plain words (the exact reason stays on hover) */
function notIncludedReason(c: { name: string; token: string; decimals: number; balance: bigint; metamask: boolean }, detail: string | undefined): string {
  if (!detail) return c.metamask ? 'Not ready' : 'Needs the key';
  const least = minimumOf(detail, c.decimals);
  if (least !== null) return tooSmallText(least, c);
  if (/refus|unsafe|safety/i.test(detail)) return 'Stopped before signing: the plan failed a safety check';
  return detail;
}

/** Before anything is signed: every chain that will move, by route, with what arrives where */
function ConfirmSweep({ open, model: m, plan, onCancel, onConfirm }: {
  open: boolean;
  model: SweepModel;
  plan: SweepPlan;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const ref = useDialog(open);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  // A chain's own bridge: the steps after the sweep must be read and accepted before it is signed
  const [understood, setUnderstood] = useState(false);
  // Gas prices on the parent chains the claims are sent on (Ethereum; BNB Chain for opBNB)
  const [gasPrices, setGasPrices] = useState<Record<number, bigint>>({});
  // When the dialog opened, for "start by" dates (read once, not during render)
  const [openedAt, setOpenedAt] = useState(0);
  const ownBridge = plan.group === 'claim';
  // Focus starts on Back, not the first link in the list: nothing irreversible is one keypress away
  const backRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (open) backRef.current?.focus(); }, [open]);
  // Counted only with something to sweep ("Nothing can be swept right now" is not a confirmation)
  const anyReady = m.readyRows.length > 0;
  useEffect(() => { if (open && anyReady) track('sweep-confirm'); }, [open, anyReady]);
  useEffect(() => {
    if (!open || !ownBridge) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOpenedAt(Date.now());
    const parents = [...new Set(plan.chains.flatMap((c) => { const e = nativeExitOf(c.chainId); return e ? [e.toChainId] : []; }))];
    for (const id of parents) {
      void rpcCall<string>(id, 'eth_gasPrice', []).then((p) => setGasPrices((g) => ({ ...g, [id]: BigInt(p) })), () => {});
    }
  }, [open, ownBridge, plan.chains]);
  // Closing the dialog fires its close event: after a confirm that is not a cancel (cancelling
  // there unmounted the running sweep and froze its rows)
  const confirmed = useRef(false);
  const ready = m.readyRows;
  /** Some chain here needs the user's own claim on its parent chain (a relayed one does not) */
  const needClaim = ready.some((r) => !nativeExitOf(r.chainId)?.relayed);
  /** Where the own bridges here settle: "Ethereum", "BNB Chain", or both */
  const parentNames = [...new Set(ready.flatMap((r) => { const e = nativeExitOf(r.chainId); return e ? [parentOf(e).name] : []; }))].join(' or ') || 'Ethereum';
  const notReady = plan.chains.filter((c) => !ready.some((r) => r.chainId === c.chainId));
  const n = ready.length;
  const st = (r: Row) => m.states[r.chainId];

  // Group by route (the bridge, or same chain / an address on the chain)
  const routeOf = (r: Row) => {
    const choice = m.choices[r.chainId];
    if (choice === 'donate') return 'Donated to ZeroDust';
    if (choice === 'burn') return 'Burned';
    if (choice === 'address') return 'To an address on the same chain';
    if (r.chainId === plan.destination) return 'Same chain';
    return m.bridgeOf[r.chainId] ?? 'Bridge';
  };
  const routes = new Map<string, Row[]>();
  for (const r of ready) routes.set(routeOf(r), [...(routes.get(routeOf(r)) ?? []), r]);

  const amountOut = (r: Row) => {
    const s = st(r);
    if (s?.receive === undefined) return '';
    const to = s.toChainId !== undefined ? m.destOf(s.toChainId) : null;
    const symbol = s.token?.symbol ?? to?.token ?? '';
    // Gas arriving somewhere other than the rest says where
    const where = !s.token && to && to.chainId !== plan.destination ? ` on ${to.name}` : '';
    return `${formatAmount(s.receive, s.token?.decimals ?? to?.decimals ?? 18)} ${symbol}${where}`;
  };
  const takes = (r: Row) => {
    const s = st(r);
    if (s?.receive === undefined || s.token || s.toChainId === undefined) return 0;
    const to = m.destOf(s.toChainId);
    const inUsd = usdValue(r.balance, r.decimals, m.prices[r.token]);
    const outUsd = to ? usdValue(s.receive, to.decimals, m.prices[to.token]) : null;
    return inUsd && outUsd !== null ? 1 - outUsd / inUsd : 0;
  };
  const eaten = ready.filter((r) => takes(r) > BRIDGE_TAKES_FLAG);
  const fixedFees = ready.filter((r) => st(r)?.bridgeFee !== undefined);
  const destName = m.destOf(plan.destination)?.name ?? 'the destination';
  const totals = m.readyTotals;
  // Gas arriving somewhere other than the destination: every amount names its chain, the label none
  const splitGas = plan.group === 'gas' && totals.some((t) => !t.isToken && t.dest.chainId !== plan.destination);
  const totalText = totals.map((t) => `${formatAmount(t.amount, t.decimals)} ${t.symbol}${splitGas || t.dest.chainId !== plan.destination ? ` on ${t.dest.name}` : ''}`).join(' + ');
  const totalUsd = totals.reduce((s, t) => s + (usdValue(t.amount, t.decimals, m.prices[t.isToken ? t.symbol : t.dest.token]) ?? 0), 0);
  const names = listNames(ready.map((r) => r.name));
  // A gas group whose chains partly go elsewhere (no bridge to the destination right now) names every chain they reach
  const gasDestNames = listNames([...new Set(ready.map((r) => { const to = st(r)?.toChainId; return to !== undefined && to !== plan.destination ? m.destOf(to)?.name ?? `chain ${to}` : destName; }))]);
  const title = plan.give === 'donate' ? `Donate everything on ${names} to ZeroDust?`
    : plan.give === 'burn' ? `Burn everything on ${names}?`
    : ownBridge ? `Sweep ${n} ${n === 1 ? 'chain' : 'chains'} through ${n === 1 ? 'its' : 'their'} own bridge to ${parentNames}?`
    : plan.group === 'own-chain' ? `Sweep ${n} ${n === 1 ? 'chain' : 'chains'} to an address on ${n === 1 ? 'its' : 'each'} chain?`
    : plan.group === 'token' ? `Sweep ${n} ${n === 1 ? 'chain' : 'chains'} as tokens?`
    : `Sweep ${n} ${n === 1 ? 'chain' : 'chains'} to ${plan.group === 'elsewhere' ? m.destOf(plan.elsewhereChain!)?.name ?? 'another chain' : gasDestNames}?`;

  return (
    <dialog ref={ref} className="modal zd-confirm" onClose={() => { if (!confirmed.current) onCancel(); }} aria-labelledby="zd-confirm-title">
      <div className="zd-confirm-top">
        <h3 id="zd-confirm-title">{n === 0 ? 'Nothing can be swept right now' : title}</h3>
        <p className="lead">{plan.give === 'donate'
          ? `The whole balance goes to ZeroDust's address on the same chain (${shortAddress(ZERODUST_ADDRESS)}), and your wallet there ends at exactly 0. Thank you. This cannot be undone.`
          : plan.give === 'burn'
            ? `The whole balance goes to ${shortAddress(BURN_ADDRESS)}, an address no one controls, so it is gone for good. Your wallet there ends at exactly 0. This cannot be undone.`
            : 'Every balance below leaves your wallet and each chain ends at exactly 0. This cannot be undone.'}</p>
      </div>
      <div className="zd-confirm-list">
        {[...routes.entries()].map(([route, rows]) => {
          const open = expanded.has(route) || rows.length <= ROUTE_ROWS + 1;
          const shown = open ? rows : rows.slice(0, ROUTE_ROWS);
          return (
            <div key={route} className="zd-route">
              <p className="zd-route-h"><span>{route} · {rows.length}</span></p>
              {shown.map((r) => (
                <p key={r.chainId} className="zd-cl">
                  <ChainIcon chainId={r.chainId} name={r.name} size={22} />
                  <span className="zd-cl-name">{r.name}
                    <small>{formatAmount(r.balance, r.decimals)} {r.token}{st(r)?.bridgeFee !== undefined ? ` · ${route} keeps a fixed ${formatAmount(st(r)!.bridgeFee!, r.decimals)} ${r.token}` : ''}{st(r)?.token ? ` · arrives as ${st(r)!.token!.symbol} on ${m.destOf(st(r)!.toChainId!)?.name ?? ''}` : ''}{m.choices[r.chainId] === 'address' ? ` · to ${shortAddress(m.addressOf[r.chainId]!)}` : ''}</small>
                  </span>
                  <span>{amountOut(r)}</span>
                </p>
              ))}
              {!open && <button type="button" className="linkbtn zd-more" onClick={() => setExpanded((p) => new Set(p).add(route))}>+{rows.length - ROUTE_ROWS} more on {route} · Show</button>}
            </div>
          );
        })}
        {notReady.length > 0 && (
          <div className="zd-route">
            <p className="zd-route-h"><span>Not included · {notReady.length}</span></p>
            {notReady.map((c) => (
              <p key={c.chainId} className="zd-cl zd-cl-out">
                <ChainIcon chainId={c.chainId} name={c.name} size={22} />
                <span className="zd-cl-name">{c.name}<small title={m.states[c.chainId]?.detail}>{notIncludedReason(c, m.states[c.chainId]?.detail)}</small></span>
              </p>
            ))}
          </div>
        )}
        {ownBridge && n > 0 && (
          <div className="zd-native" role="note">
            <p className="zd-native-h">{needClaim ? 'Nothing arrives by itself' : 'After the sweep'}</p>
            <p className="zd-native-lead">
              {needClaim
                ? <>Each chain&apos;s own bridge holds the funds until they are {ready.some((r) => nativeExitOf(r.chainId)?.prove) ? 'proved and ' : ''}claimed on {parentNames}, from the &ldquo;Waiting to be claimed&rdquo; tab on this page. Any wallet can pay that gas; the funds always go to {shortAddress(m.recipient)}. ZeroDust does not claim for you.</>
                : <>Each chain&apos;s own bridge carries the funds to {parentNames}, at {shortAddress(m.recipient)}.</>}
            </p>
            {ready.map((r) => {
              const exit = nativeExitOf(r.chainId);
              if (!exit) return null;
              const row = plan.chains.find((c) => c.chainId === r.chainId);
              const p = parentOf(exit);
              const price = gasPrices[p.chainId];
              const cost = price !== undefined ? claimCostWei(exit, price) : null;
              const costUsd = cost !== null ? usdValue(cost, 18, m.prices[p.symbol]) : null;
              const startBy = row?.closing ? startByMs(exit, Date.parse(row.closing.closesAt)) : null;
              const says = nativeSummary(exit, r.name);
              return (
                <div key={r.chainId} className="zd-native-chain">
                  <ChainIcon chainId={r.chainId} name={r.name} size={22} />
                  <div>
                    <p className="zd-native-name">{r.name}</p>
                    <p>{says.when}.</p>
                    <p className="zd-native-cost">
                      {says.arrives}.{' '}
                      {exit.relayed ? `Nothing to pay on ${p.name}.`
                        : `${exit.prove ? 'Two transactions' : 'One transaction'} on ${p.name}: ${cost !== null ? `about ${formatAmount(cost, 18)} ${p.symbol}${costUsd !== null ? ` (${formatUsd(costUsd)})` : ''} at today's gas` : 'cost unknown right now'}.`}
                      {!exit.relayed && costUsd !== null && row?.usd && costUsd > row.usd / 2 ? ' That is a large share of what you sweep.' : ''}
                      {exit.bridge && <> {exit.relayed ? 'If it is late, claim it' : 'Also possible'} on <a href={exit.bridge.url} target="_blank" rel="noreferrer">{exit.bridge.name} ↗</a>.</>}
                    </p>
                    {startBy !== null && (
                      <p className="zd-native-warn">{r.name} closes on {new Date(Date.parse(row!.closing!.closesAt)).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })}. {startBy > openedAt
                        ? `Start by ${new Date(startBy).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })}: the ${exit.prove ? 'prove' : 'claim'} needs the chain still running.`
                        : `It may be too late: the ${exit.prove ? 'prove' : 'claim'} needs the chain still running.`}</p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      <div className="zd-confirm-bottom">
        {fixedFees.length > 0 && (
          <p className="zd-note">{fixedFees.map((r) => `${routeOf(r)} keeps a fixed ${formatAmount(st(r)!.bridgeFee!, r.decimals)} ${r.token} of the transfer from ${r.name}`).join('; ')}, whatever the amount. The amounts shown are after it.</p>
        )}
        {eaten.length > 0 && (
          <p className="zd-note">{eaten.length === 1 ? '1 chain loses' : `${eaten.length} chains lose`} most of its value to the bridge: {eaten.map((r) => `${r.name} (${Math.round(takes(r) * 100)}%)`).join(', ')}. Untick {eaten.length === 1 ? 'it' : 'them'} on the page to keep {eaten.length === 1 ? 'it' : 'them'}.</p>
        )}
        {n > 0 && totals.length > 0 && (
          <p className="zd-total"><span>{ownBridge ? 'You can claim' : 'You receive at least'}, at {m.toSelf ? 'your wallet' : shortAddress(m.recipient)}{plan.group !== 'token' && !splitGas ? ` on ${ownBridge ? parentNames : plan.group === 'elsewhere' ? m.destOf(plan.elsewhereChain!)?.name : destName}` : ''}</span><b>{totalText}{totalUsd > 0 ? ` (${formatUsd(totalUsd)})` : ''}</b></p>
        )}
        {ownBridge && n > 0 && (
          <label className="zd-native-ok">
            <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
            <span>{needClaim
              ? <>I understand: the funds arrive only after I {ready.some((r) => nativeExitOf(r.chainId)?.prove) ? 'prove and ' : ''}claim on {parentNames}{ready.some((r) => nativeExitOf(r.chainId)?.relayed) ? ' (except where the relayer delivers)' : ''}, and ZeroDust does not do it for me.</>
              : <>I understand: the funds go through the chain&apos;s own bridge and arrive on {parentNames}, not on the chain I picked.</>}</span>
          </label>
        )}
        <div className="btns">
          <button type="button" className="btn btn-ghost" ref={backRef} onClick={onCancel}>{n === 0 ? 'Close' : 'Back'}</button>
          {n > 0 && <button type="button" className="btn btn-primary" disabled={ownBridge && !understood} onClick={() => { confirmed.current = true; track('sweep-started'); onConfirm(); }}>{plan.give === 'donate' ? 'Donate' : plan.give === 'burn' ? 'Burn' : 'Sweep'} {n} {n === 1 ? 'chain' : 'chains'}</button>}
        </div>
      </div>
    </dialog>
  );
}
