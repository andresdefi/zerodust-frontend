import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { IDLE_FLAG } from '../components/KeyEntry';
import { isAddressEqual, type Address } from 'viem';
import { deliversOnlyToSender } from '@zerodust/sdk';
import { ChainIcon } from '../components/ChainIcon';
import { DestinationPicker } from '../components/DestinationPicker';
import { formatAmount, formatUsd, listNames, shortAddress } from '../lib/format';
import { groupChains, groupOf, groupText, tokenRouteOf, type GroupKey } from './groups';
import { rowInfo, type RowInfo } from './row-info';
import { nativeExitOf, parentOf, pendingClaimsOf } from '../sweep/native';
import { PendingClaims } from './PendingClaims';
import { announcementHref, closesLong, closesShort, cutoffLong, stillSwept } from './closing';
import { isListedScam, resolveName, useAddressData, useEstimates, useResolved, type AddressRow, type ChainOption } from './useAddress';
import { SweepSession, SweepWithDialog, type SessionStep, type SweepPlan } from './SweepSession';
import type { RowState, Wallet } from '../sweep/sweep-types';
import { FAILURE_LABEL, failureKind, minimumOf, tooSmallText } from '../sweep/outcome';
import { reportText } from '../sweep/report';
import { expectedTime, fetchTimings, NO_TIMINGS, type BridgeTimings } from '../sweep/timing';
import type { MetaMaskSession } from '../sweep/metamask';
import { OFFLINE } from '../lib/env';

// One address: every chain holding gas, in groups by how it is swept and what arrives.
// Reading needs nothing; sweeping a group asks how to sign (MetaMask or the key of this
// address), checks every chain, confirms, and shows each chain's progress in its row.

/** A loaded key left alone this long is forgotten (never during a sweep) */
const IDLE_FORGET_MS = 15 * 60 * 1000;

/** Forgetting the key: a reload clears this tab's memory (the account object lives nowhere else) */
function forgetKey(idle: boolean) {
  if (idle) {
    try { sessionStorage.setItem(IDLE_FLAG, '1'); } catch { /* the reload still forgets the key */ }
  }
  window.location.reload();
}

/** A long group shows its largest balances first, and the rest on request (owner, 2026-12-23) */
const ROWS_SHOWN = 8;
/** Folding away one or two rows would save nothing */
const ROWS_UNFOLDED = 10;

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="ap-copy" aria-label="Copy address" onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1200); }); }}>
      {done ? '✓' : '⧉'}
    </button>
  );
}

export function AddressPage({ query, session, onSession }: { query: string; session: MetaMaskSession | null; onSession: (s: MetaMaskSession) => void }) {
  const resolved = useResolved(query);
  if (resolved.state === 'loading') return <main className="ap"><div className="ap-state">Looking up {query}…</div></main>;
  if (resolved.state === 'error') return <main className="ap"><div className="ap-state" role="alert">{resolved.message}</div></main>;
  return <Loaded address={resolved.address} name={resolved.name} session={session} onSession={onSession} />;
}

function Loaded({ address, name, session, onSession }: { address: Address; name: string | null; session: MetaMaskSession | null; onSession: (s: MetaMaskSession) => void }) {
  const [chosenDest, setChosenDest] = useState<number | null>(null);
  const [picking, setPicking] = useState(false);
  const [recipient, setRecipient] = useState<Address>(address);
  const [defaultDest, setDefaultDest] = useState<number | null>(null);
  const destination = chosenDest ?? defaultDest;
  const isDefault = chosenDest === null && destination !== null;
  const [version, setVersion] = useState(0);
  const data = useAddressData(address, destination, recipient, version);
  // Default destination (owner, 2026-10-08): where most of the wallet's bridgeable gas already is,
  // so the most stays put; shown prominently as changeable. Base when nothing qualifies.
  if (data.state === 'ready' && defaultDest === null) {
    // Never a chain that announced its shutdown
    const top = data.rows.filter((r) => !r.direct && !r.closing && data.routesOf(r.chainId).gas === true).sort((a, b) => (b.usd ?? 0) - (a.usd ?? 0))[0];
    setDefaultDest(top?.chainId ?? 8453);
  }
  const toSelf = isAddressEqual(recipient, address);
  // To this same wallet, the destination chain's own balance is already where everything goes
  const here = toSelf && destination !== null ? data.rows.find((r) => r.chainId === destination) : undefined;
  const movable = useMemo(() => (here ? data.rows.filter((r) => r !== here) : data.rows), [data.rows, here]);
  // A closing chain ZeroDust can no longer take out (past a sponsored chain's cut-off, or no bridge
  // left: keeping it on its own chain is refused) leaves the groups for the closing notice
  const routesOf = data.routesOf;
  const stopped = useMemo(() => movable.filter((r) => r.closing && (!stillSwept(r) || groupOf(r, routesOf(r.chainId), destination) === 'own-chain')), [movable, routesOf, destination]);
  const leaving = useMemo(() => movable.filter((r) => !stopped.includes(r)), [movable, stopped]);
  const groups = useMemo(() => groupChains(leaving, routesOf, destination), [leaving, routesOf, destination]);
  const closingRows = data.rows.filter((r) => r.closing);
  const destName = destination === null ? null : data.chainOptions.find((c) => c.chainId === destination)?.name ?? `Chain ${destination}`;
  const destToken = destination === null ? null : data.chainOptions.find((c) => c.chainId === destination);

  // One group at a time: picking a chain in another group starts a new selection there
  const [selection, setSelection] = useState<{ group: GroupKey; ids: Set<number> } | null>(null);
  // The gas group first; without one, the first group there is, with nothing ticked
  const activeGroup = selection?.group ?? groups.find((g) => g.key === 'gas')?.key ?? groups[0]?.key ?? null;
  const active = groups.find((g) => g.key === activeGroup);
  const gasGroup = activeGroup === 'gas';
  // Both gas groups share the destination: quote them together
  const gasChains = groups.filter((g) => g.key === 'gas').flatMap((g) => g.chains);
  // A direct chain's estimate is a full plan (several bridge quotes): asked once its route check
  // says a bridge takes it, not while the check runs or after it said no (2026-10-13, Relay's limit)
  const estimated = gasChains.filter((c) => !c.direct || c.chainId === destination || routesOf(c.chainId).gas === true || routesOf(c.chainId).alt !== undefined);
  const estimates = useEstimates(address, estimated, destination, recipient, (id) => routesOf(id).alt);
  /** Where a gas chain arrives when no bridge reaches the destination right now (its estimate, else its route check) */
  const arrivesOn = (chainId: number): number | undefined => estimates[chainId]?.toChainId ?? routesOf(chainId).alt;
  // How long each bridge usually takes (GET /bridges/timing), to set expectations on each row
  const [timings, setTimings] = useState<BridgeTimings>(NO_TIMINGS);
  useEffect(() => { void fetchTimings().then(setTimings, () => undefined); }, []);
  // By default a group's chains are all selected, except those no bridge answered for or that failed to quote
  const [progress, setProgress] = useState<{ states: Record<number, RowState>; bridgeOf: Record<number, string> }>({ states: {}, bridgeOf: {} });
  // A chain swept to 0 is not offered again until the balances are read again
  const finished = useMemo(() => new Set(Object.entries(progress.states).filter(([, st]) => st.phase === 'done').map(([id]) => Number(id))), [progress.states]);
  // A token route whose bridge pays only the sending wallet (Endurance) cannot reach another recipient
  const senderOnly = (c: AddressRow) => { const t = tokenRouteOf(c.chainId, destination); return !toSelf && t !== null && deliversOnlyToSender(c.chainId, t.toChainId); };
  const sweepable = (c: AddressRow) => { const r = data.routesOf(c.chainId); return !r.unknown && r.minimum === undefined && !senderOnly(c) && !estimates[c.chainId]?.error && !finished.has(c.chainId); };
  const selectedIds = selection?.ids ?? new Set(gasGroup ? active?.chains.filter(sweepable).map((c) => c.chainId) ?? [] : []);

  const toggle = (group: GroupKey, chainId: number) => {
    const ids = new Set(group === activeGroup ? selectedIds : []);
    if (ids.has(chainId)) ids.delete(chainId);
    else ids.add(chainId);
    setSelection({ group, ids });
  };
  // The other groups are one line each until opened; long ones show their largest balances first
  const [opened, setOpened] = useState<Partial<Record<GroupKey, boolean>>>({});
  const [unfolded, setUnfolded] = useState<Partial<Record<GroupKey, boolean>>>({});
  const firstGroup = groups.find((g) => g.key === 'gas')?.key ?? groups[0]?.key;

  const toggleGroup = (group: GroupKey, chains: AddressRow[]) => {
    const all = group === activeGroup && chains.every((c) => selectedIds.has(c.chainId));
    setSelection({ group, ids: all ? new Set() : new Set(chains.map((c) => c.chainId)) });
  };

  // Sweeping: the wallet chosen to sign (kept for the next group), the group waiting for one, the run
  // Two tabs: the balances to sweep, and withdrawals into a chain's own bridge waiting to be claimed
  const [tab, setTab] = useState<'balances' | 'claims'>('balances');
  const [claims, setClaims] = useState(() => ({ total: pendingClaimsOf(address).filter((c) => !nativeExitOf(c.chainId)?.relayed).length, ready: 0 }));
  const onClaims = useCallback((c: { total: number; ready: number }) => setClaims(c), []);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [pending, setPending] = useState<SweepPlan | null>(null);
  const [run, setRun] = useState<{ id: number; plan: SweepPlan; wallet: Wallet } | null>(null);
  const [ownAddress, setOwnAddress] = useState<Address | null>(null);
  const [elsewhereChain, setElsewhereChain] = useState<number | null>(null);
  const [pickingElsewhere, setPickingElsewhere] = useState(false);
  const onProgress = useCallback((states: Record<number, RowState>, bridgeOf: Record<number, string>) => {
    setProgress((prev) => ({ states: { ...prev.states, ...states }, bridgeOf: { ...prev.bridgeOf, ...bridgeOf } }));
  }, []);
  const sweepingNow = Object.values(progress.states).some((st) => st.phase === 'sweeping');
  // From picking how to sign until the confirmation opens: the session reloads balances and checks
  // every chain with no dialog open, so the page says so and takes no second sweep meanwhile
  const [runStep, setRunStep] = useState<SessionStep>('route');
  const checkingNow = run !== null && ['route', 'choices', 'check', 'checking'].includes(runStep);
  const busyNow = sweepingNow || checkingNow;
  // The key stays only while it is used: 15 minutes without activity forgets it (never mid-sweep),
  // as on the old page; between groups too, not only while a sweep session is open
  const keyLoaded = wallet?.kind === 'key';
  // MetaMask connected (here or from the header) on this page's address
  const mmHere = session !== null && isAddressEqual(session.address, address) ? session : null;
  useEffect(() => {
    if (!keyLoaded || sweepingNow) return;
    let timer = setTimeout(() => forgetKey(true), IDLE_FORGET_MS);
    const reset = () => { clearTimeout(timer); timer = setTimeout(() => forgetKey(true), IDLE_FORGET_MS); };
    const events = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;
    for (const e of events) window.addEventListener(e, reset, { passive: true });
    return () => { clearTimeout(timer); for (const e of events) window.removeEventListener(e, reset); };
  }, [keyLoaded, sweepingNow]);
  const anyResult = Object.values(progress.states).some((st) => st.phase === 'done' || st.phase === 'failed');
  const refresh = () => { setProgress({ states: {}, bridgeOf: {} }); setRun(null); setSelection(null); setVersion((v) => v + 1); };
  const runs = useRef(0);
  const begin = (plan: SweepPlan, w: Wallet) => {
    setWallet(w);
    setPending(null);
    runs.current += 1;
    setRunStep('route');
    setRun({ id: runs.current, plan, wallet: w });
  };
  const startSweep = (group: GroupKey, chains: AddressRow[]) => {
    if (destination === null || chains.length === 0 || busyNow) return;
    if (group === 'own-chain' && !ownAddress) return;
    if (group === 'elsewhere' && elsewhereChain === null) { setPickingElsewhere(true); return; }
    setSelection({ group, ids: new Set(chains.map((c) => c.chainId)) });
    const alts = group === 'gas' ? Object.fromEntries(chains.flatMap((c) => { const to = arrivesOn(c.chainId); return to !== undefined ? [[c.chainId, to]] : []; })) : {};
    const plan: SweepPlan = { group, chains, destination, recipient, ownChainAddress: ownAddress ?? undefined, elsewhereChain: elsewhereChain ?? undefined, ...(Object.keys(alts).length > 0 ? { alts } : {}) };
    // A loaded key signs for every chain: no need to ask again
    if (wallet?.kind === 'key') begin(plan, wallet);
    else setPending(plan);
  };
  /** Each chain's whole balance to ZeroDust, or burned, on its own chain: no bridge, whatever its group */
  const startGive = (group: GroupKey, chains: AddressRow[], give: 'donate' | 'burn') => {
    if (busyNow || chains.length === 0) return;
    setSelection({ group, ids: new Set(chains.map((c) => c.chainId)) });
    const plan: SweepPlan = { group, chains, destination: destination ?? chains[0]!.chainId, recipient, give };
    if (wallet?.kind === 'key') begin(plan, wallet);
    else setPending(plan);
  };
  const optionOf = (chainId: number): ChainOption | undefined => data.chainOptions.find((o) => o.chainId === chainId);

  // What a sweep moves: the destination chain's own balance (to this same wallet) is already there
  const toSweepUsd = leaving.reduce((s, r) => s + (r.usd ?? 0), 0);
  const selectedRows = active ? active.chains.filter((c) => selectedIds.has(c.chainId) && !finished.has(c.chainId)) : [];
  const quotedRows = selectedRows.filter((r) => estimates[r.chainId]?.receive !== undefined && arrivesOn(r.chainId) === undefined);
  const elsewhereCount = selectedRows.filter((r) => arrivesOn(r.chainId) !== undefined).length;
  const selectedReceive = quotedRows.reduce((s, r) => s + estimates[r.chainId]!.receive!, 0n);
  // The sticky bar's own menu: donate or burn every selected chain in one go
  const [stickyMore, setStickyMore] = useState(false);
  const firstStickyGive = useRef<HTMLButtonElement>(null);
  const stickyMoreBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (stickyMore) firstStickyGive.current?.focus(); }, [stickyMore]);
  const closeStickyMore = () => { setStickyMore(false); stickyMoreBtn.current?.focus(); };

  return (
    <main className="ap">
      <section className="ap-card ap-acct">
        <div className="ap-acct-top">
          <h1>{name ?? shortAddress(address)} <CopyButton text={address} /></h1>
          <p className="ap-badges">
            {name && <span className="tag">{shortAddress(address)}</span>}
            {keyLoaded
              ? <span className="tag acc">Key loaded · <button type="button" className="linkbtn" onClick={() => forgetKey(false)} disabled={sweepingNow}>Forget it</button></span>
              : OFFLINE ? <span className="tag">Offline page</span> : mmHere ? <span className="tag ok">MetaMask connected</span> : null}
          </p>
          <details className="ap-links">
            <summary>Explorers</summary>
            <a href={`https://etherscan.io/address/${address}`} target="_blank" rel="noreferrer">etherscan ↗</a>
            <a href={`https://debank.com/profile/${address}`} target="_blank" rel="noreferrer">debank ↗</a>
            <a href={`https://eth.blockscout.com/address/${address}`} target="_blank" rel="noreferrer">blockscout ↗</a>
          </details>
        </div>
        <p className="ap-total">
          {data.state === 'ready' ? <><b>{formatUsd(toSweepUsd) || '$0.00'}</b> to sweep on {chainCount(leaving.length)}</> : <b>…</b>}
        </p>
        <DestinationBar
          address={address} recipient={recipient} destination={destination} destName={destName} isDefault={isDefault}
          here={here} onPickChain={() => setPicking(true)}
          onRecipient={(r) => { setRecipient(r); setSelection(null); }}
        />
      </section>

      <div className="ap-tabbar">
        <div className="ap-tabs" role="tablist" aria-label="This address" onKeyDown={(e) => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          const next = tab === 'balances' ? 'claims' : 'balances';
          setTab(next);
          document.getElementById(`ap-tab-${next}`)?.focus();
        }}>
          <button type="button" role="tab" id="ap-tab-balances" aria-controls="ap-panel-balances" aria-selected={tab === 'balances'} tabIndex={tab === 'balances' ? 0 : -1} className="ap-tab" onClick={() => setTab('balances')}>
            Balances
          </button>
          <button type="button" role="tab" id="ap-tab-claims" aria-controls="ap-panel-claims" aria-selected={tab === 'claims'} tabIndex={tab === 'claims' ? 0 : -1} className="ap-tab" onClick={() => setTab('claims')}>
            Waiting to be claimed
            {claims.total > 0 && <span className={`ap-tab-n${claims.ready > 0 ? ' ready' : ''}`} title={claims.ready > 0 ? `${claims.ready} ready to prove or claim` : undefined}>{claims.ready > 0 ? `${claims.ready} ready` : claims.total}</span>}
          </button>
        </div>
        {tab === 'balances' && anyResult && !sweepingNow && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={refresh}>Refresh balances</button>
        )}
      </div>

      <div role="tabpanel" id="ap-panel-balances" aria-labelledby="ap-tab-balances" hidden={tab !== 'balances'}>
      {data.state === 'loading' && <div className="ap-state">Reading balances on every chain…</div>}
      {data.state === 'error' && <div className="ap-state" role="alert">{data.error}</div>}
      {data.state === 'ready' && data.unchecked.length > 0 && (
        <div className="ap-unchecked" role="status">
          <p>Couldn't read {listNames(data.unchecked)} just now, so {data.unchecked.length === 1 ? 'it' : 'they'} may hold gas that isn't shown here.</p>
          {!busyNow && <button type="button" className="btn btn-ghost btn-sm" onClick={refresh}>Check again</button>}
        </div>
      )}
      {data.state === 'ready' && closingRows.length > 0 && <ClosingNotice rows={closingRows} stopped={stopped} />}
      {data.state === 'ready' && data.rows.length === 0 && (
        <div className="ap-state">{data.unchecked.length === 0
          ? `Nothing to sweep: this address holds no gas on any of the ${data.chainOptions.length} chains ZeroDust covers.`
          : 'Nothing to sweep on the chains that answered.'}</div>
      )}

      {groups.map((g) => {
        const relayedN = g.key === 'claim' ? g.chains.filter((c) => nativeExitOf(c.chainId)?.relayed).length : 0;
        const text = groupText(g.key, destName, { relayed: relayedN === 0 ? undefined : relayedN === g.chains.length ? 'all' : 'some',
          tokens: g.key === 'claim' ? g.chains.flatMap((c) => { const t = nativeExitOf(c.chainId)?.token; return t ? [{ chain: c.name, symbol: t.symbol }] : []; }) : undefined,
          parents: g.key === 'claim' ? g.chains.flatMap((c) => { const e = nativeExitOf(c.chainId); return e ? [{ chain: c.name, parent: parentOf(e).name, symbol: e.token?.symbol ?? parentOf(e).symbol }] : []; }) : undefined,
          claimHours: g.key === 'claim' ? g.chains.flatMap((c) => { const e = nativeExitOf(c.chainId); return e && !e.relayed ? [e.claimAfterHours] : []; }) : undefined });
        const isActive = g.key === activeGroup;
        const isOpen = opened[g.key] ?? (g.key === firstGroup || g.chains.some((c) => progressShown(progress.states[c.chainId], run !== null)));
        const subtotal = g.chains.reduce((s, c) => s + (c.usd ?? 0), 0);
        // Rows MetaMask cannot sweep say so where both kinds share a group (never offline: all key there)
        const keyOnlyRow = (c: AddressRow) => !OFFLINE && (!c.metamask || c.direct) && g.chains.some((o) => o.metamask && !o.direct);
        const infoOf = (c: AddressRow): RowInfo => {
          const to = arrivesOn(c.chainId);
          const token = (to !== undefined ? optionOf(to) : destToken) ?? null;
          const routes = data.routesOf(c.chainId);
          const estimate = estimates[c.chainId];
          return rowInfo({
            row: c, group: g.key, destination, destName, destToken: token, estimate,
            arrivesOn: to !== undefined ? optionOf(to)?.name ?? `chain ${to}` : undefined,
            destPrice: token ? data.priceOf(token.token) : undefined,
            unknownRoute: routes.unknown === true, minimum: routes.minimum, fixedFee: routes.fixedFee,
            nameOf: (id) => optionOf(id)?.name ?? `chain ${id}`,
            usual: estimate?.route ? expectedTime(timings, estimate.route, c.chainId) : null,
            senderOnly: senderOnly(c),
          });
        };
        // A chain being swept, or that was, is never folded away
        const all = unfolded[g.key] || g.chains.length <= ROWS_UNFOLDED;
        const shown = all ? g.chains : g.chains.filter((c, i) => i < ROWS_SHOWN || progressShown(progress.states[c.chainId], run !== null));
        const folded = all ? [] : g.chains.filter((c) => !shown.includes(c));
        const flagged = folded.filter((c) => infoOf(c).flagged).length;
        return (
          <section key={g.key} className={`ap-card ap-grp${isActive ? ' active' : ''}${isOpen ? '' : ' closed'}`} aria-label={text.title}>
            <header className="ap-grp-h">
              {isOpen && <input type="checkbox" className="ap-cb" aria-label={`Select all in ${text.title}`} checked={isActive && g.chains.every((c) => selectedIds.has(c.chainId) && !finished.has(c.chainId))} onChange={() => toggleGroup(g.key, g.chains)} />}
              <div className="ap-grp-t">
                <h2>
                  <button type="button" aria-expanded={isOpen} aria-controls={`ap-grp-${g.key}`} onClick={() => setOpened((o) => ({ ...o, [g.key]: !isOpen }))}>
                    {text.title}{text.tag && <> <span className="tag">{text.tag}</span></>}
                  </button>
                </h2>
                {isOpen && <p className={g.key === 'gas' ? 'ap-wide' : undefined}>{text.detail}</p>}
              </div>
              {isOpen && g.key === 'elsewhere' && (
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPickingElsewhere(true)}>
                  {elsewhereChain === null ? 'Choose a chain' : `To ${optionOf(elsewhereChain)?.name ?? 'chain'} · change`}
                </button>
              )}
              <span className="ap-grp-sub">{chainCount(g.chains.length)}{formatUsd(subtotal) && ` · ${formatUsd(subtotal)}`}</span>
              <Chevron />
            </header>
            {isOpen && (
              <div id={`ap-grp-${g.key}`}>
                {g.key === 'own-chain' && (
                  <OwnChainAddress value={ownAddress} onChange={(a) => {
                    setOwnAddress(a);
                    // Giving the address is choosing this group: its chains are ticked, the bar below sweeps them
                    if (a && !(isActive && selectedIds.size > 0)) setSelection({ group: g.key, ids: new Set(g.chains.filter(sweepable).map((c) => c.chainId)) });
                  }} />
                )}
                <ul className="ap-rows">
                  {shown.map((c) => {
                    const st = progress.states[c.chainId];
                    const arrival = st?.toChainId !== undefined ? optionOf(st.toChainId) : undefined;
                    return (
                      <ChainRow
                        key={c.chainId} row={c} info={infoOf(c)} selected={isActive && selectedIds.has(c.chainId)} keyOnly={keyOnlyRow(c)}
                        onToggle={() => toggle(g.key, c.chainId)}
                        onSweep={sweepable(c) && !busyNow && destination !== null && !(g.key === 'own-chain' && !ownAddress) ? () => startSweep(g.key, [c]) : undefined}
                        onGive={!busyNow && !finished.has(c.chainId) ? (give) => startGive(g.key, [c], give) : undefined}
                        state={st} bridge={progress.bridgeOf[c.chainId]}
                        arrivalExplorer={arrival?.explorerUrl} arrivalName={arrival?.name}
                        running={run !== null}
                      />
                    );
                  })}
                </ul>
                {folded.length > 0 && (
                  <button type="button" className="ap-unfold" onClick={() => setUnfolded((u) => ({ ...u, [g.key]: true }))}>
                    Show {folded.length} more{flagged > 0 && <span className="tag warn">{flagged} to check</span>}
                  </button>
                )}
              </div>
            )}
          </section>
        );
      })}

      {active && data.rows.length > 0 && (
        <div className="ap-sticky">
          {stickyMore && selectedRows.length > 0 && (
            <div className="ap-sticky-more">
              <div className="ap-row-more" id="ap-more-selected" role="group" aria-label="Other ways out for the selected chains" onKeyDown={(e) => { if (e.key === 'Escape') closeStickyMore(); }}>
                <p>Instead of bridging {selectedRows.length === 1 ? 'it' : 'them'}, on each chain itself:</p>
                <button type="button" className="btn btn-ghost btn-xs" ref={firstStickyGive} onClick={() => { setStickyMore(false); startGive(active.key, selectedRows, 'donate'); }}>Donate {chainCount(selectedRows.length)} to ZeroDust</button>
                <button type="button" className="btn btn-ghost btn-xs" onClick={() => { setStickyMore(false); startGive(active.key, selectedRows, 'burn'); }}>Burn {chainCount(selectedRows.length)}</button>
                <button type="button" className="linkbtn" onClick={closeStickyMore}>Cancel</button>
              </div>
            </div>
          )}
          <div className="ap-sticky-in">
            <p>
              {selectedRows.length === 0
                ? <span className="ap-dim">{finished.size > 0 ? 'Swept. Tick more chains to go on.' : 'Tick the chains to sweep.'}</span>
                : <b>{gasGroup ? '' : `${groupText(active.key, destName).title} · `}{chainCount(selectedRows.length)}</b>}
              {gasGroup && destination !== null && (quotedRows.length > 0 || elsewhereCount > 0) && destToken
                ? <span>
                  {quotedRows.length > 0 && <> · you receive at least {formatAmount(selectedReceive, destToken.decimals)} {destToken.token} on {destName}{quotedRows.length + elsewhereCount < selectedRows.length ? ` (${quotedRows.length} of ${selectedRows.length - elsewhereCount} quoted)` : ''}</>}
                  {elsewhereCount > 0 && <> · {elsewhereCount} {elsewhereCount === 1 ? 'goes' : 'go'} to another chain</>}
                </span>
                : null}
            </p>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busyNow || destination === null || selectedRows.length === 0 || (active.key === 'own-chain' && !ownAddress)}
              onClick={() => startSweep(active.key, selectedRows)}
            >
              {sweepingNow ? 'Sweeping…' : checkingNow ? 'Checking…' : `Sweep ${selectedRows.length} ${selectedRows.length === 1 ? 'chain' : 'chains'}`}
            </button>
            <span className="visually-hidden" role="status">{checkingNow ? `Checking ${chainCount(selectedRows.length)} before you confirm` : ''}</span>
            <button type="button" className="btn btn-ghost ap-more-btn" ref={stickyMoreBtn} aria-label="More for the selected chains" aria-expanded={stickyMore && selectedRows.length > 0} aria-controls="ap-more-selected" disabled={busyNow || selectedRows.length === 0} onClick={() => setStickyMore((o) => !o)}>⋯</button>
          </div>
        </div>
      )}

      </div>

      <div role="tabpanel" id="ap-panel-claims" aria-labelledby="ap-tab-claims" hidden={tab !== 'claims'}>
        <PendingClaims address={address} version={finished.size} onSummary={onClaims} />
      </div>

      <DestinationPicker
        open={pickingElsewhere}
        dests={data.chainOptions.filter((c) => c.chainId !== destination).map((c) => ({ ...c, reachableFrom: 0 }))}
        sourceCount={0}
        current={elsewhereChain}
        onPick={(id) => { setElsewhereChain(id); setPickingElsewhere(false); }}
        onClose={() => setPickingElsewhere(false)}
      />
      <SweepWithDialog
        open={pending !== null}
        plan={pending}
        address={address}
        session={mmHere}
        onWallet={(w) => {
          if (w.kind === 'metamask') onSession(w.session);
          if (pending) begin(pending, w);
        }}
        onClose={() => setPending(null)}
      />
      {run && <SweepSession key={run.id} wallet={run.wallet} plan={run.plan} onProgress={onProgress} onStep={setRunStep} onEnd={() => setRun(null)} />}

      <DestinationPicker
        open={picking}
        dests={data.chainOptions.map((c) => ({ ...c, reachableFrom: 0 }))}
        sourceCount={0}
        current={destination}
        onPick={(id) => { setChosenDest(id); setPicking(false); setSelection(null); }}
        onClose={() => setPicking(false)}
      />
    </main>
  );
}

/**
 * Where swept gas goes: the recipient (this wallet, or another address) and the chain. A default
 * chain says why it was picked, next to a plain way to change it.
 */
function DestinationBar({ address, recipient, destination, destName, isDefault, here, onPickChain, onRecipient }: {
  address: Address;
  recipient: Address;
  destination: number | null;
  destName: string | null;
  isDefault: boolean;
  here: AddressRow | undefined;
  onPickChain: () => void;
  onRecipient: (recipient: Address) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const toSelf = isAddressEqual(recipient, address);
  const [flagged, setFlagged] = useState<Address | null>(null);
  const applyRecipient = (a: Address) => {
    onRecipient(a);
    setFlagged(null);
    setEditing(false);
    setInput('');
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await resolveName(input.trim());
    if ('error' in res) { setBusy(false); setError(res.error); return; }
    const listed = await isListedScam(res.address);
    setBusy(false);
    // A known scam address takes an explicit second step
    if (listed) { setFlagged(res.address); return; }
    applyRecipient(res.address);
  };
  return (
    <section className="ap-dest" aria-label="Where swept gas goes">
      <div className="ap-dest-line">
        <span className="ap-dim">Goes to</span>
        {destination === null
          ? <span className="ap-val ap-dim">…</span>
          : <span className="ap-val"><ChainIcon chainId={destination} name={destName!} size={22} />{destName}</span>}
        <span className={`ap-dim${toSelf ? ' ap-wide' : ''}`}>{toSelf ? '(this wallet)' : <>at <b>{shortAddress(recipient)}</b> (another address)</>}</span>
        <span className="ap-dest-btns">
          <button type="button" className="btn btn-ghost btn-sm" onClick={onPickChain}>Change chain</button>
          {toSelf
            ? <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing((v) => !v)}>Send to another address</button>
            : <button type="button" className="btn btn-ghost btn-sm" onClick={() => onRecipient(address)}>Back to this wallet</button>}
        </span>
      </div>
      {here && destName && (
        <p className="ap-dest-note">{isDefault && <span className="ap-wide">Picked because it holds the most gas: </span>}{formatAmount(here.balance, here.decimals)} {here.token}{here.usd !== null ? ` (${formatUsd(here.usd)})` : ''} is already there and stays.</p>
      )}
      {editing && (
        <form className="ap-dest-edit" onSubmit={(e) => void submit(e)}>
          <input value={input} onChange={(e) => { setInput(e.target.value); setFlagged(null); }} placeholder="0x… or name.eth" aria-label="Send to address" autoComplete="off" spellCheck={false} autoFocus />
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !input.trim()}>Use this address</button>
          {error && <span className="ap-dest-err" role="alert">{error}</span>}
        </form>
      )}
      {flagged && <ScamWarning address={flagged} onUse={() => applyRecipient(flagged)} onCancel={() => setFlagged(null)} />}
    </section>
  );
}

/** A typed address that ScamSniffer lists: said plainly, used only after a second, explicit step */
function ScamWarning({ address, onUse, onCancel }: { address: Address; onUse: () => void; onCancel: () => void }) {
  return (
    <div className="ap-scam" role="alert">
      <p><b>{shortAddress(address)} is on ScamSniffer's list of scam addresses.</b> Anything sent there is gone for good. If someone asked you to send your gas to this address, it is most likely a scam.</p>
      <p className="ap-scam-btns">
        <button type="button" className="btn btn-primary btn-sm" onClick={onCancel}>Don't use it</button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onUse}>Use it anyway</button>
      </p>
    </div>
  );
}

/** Chains in the wallet that announced their shutdown: sweep them before the date, or use their own bridge */
function ClosingNotice({ rows, stopped }: { rows: AddressRow[]; stopped: AddressRow[] }) {
  const lines = rows.map((r) => {
    const c = r.closing!;
    const amount = `${formatAmount(r.balance, r.decimals)} ${r.token}`;
    if (stopped.includes(r)) {
      const why = stillSwept(r) ? 'nothing bridges it out right now' : `ZeroDust stopped sweeping it on ${cutoffLong(c)}`;
      const href = announcementHref(c);
      return (
        <p key={r.chainId}>
          <b>{r.name} closes on {closesLong(c)}</b> and {why}. Move the {amount} with {r.name}'s own bridge before then{href ? <>: <a href={href} target="_blank" rel="noreferrer">{r.name}'s announcement</a></> : null}.
        </p>
      );
    }
    const lastDays = r.direct && c.stage === 'cutoff' ? ' No ZeroDust fee in its last days.' : '';
    return (
      <p key={r.chainId}>
        <b>{r.name} closes on {closesLong(c)}.</b> Sweep the {amount} before then; ZeroDust won't send anything there.{lastDays}
      </p>
    );
  });
  // Chains ZeroDust can no longer take out are always said in full: nothing else on the page lists them
  if (rows.length === 1 || stopped.length > 0) return <div className="ap-closing" role="status">{lines}</div>;
  const first = rows.map((r) => r.closing!).sort((a, b) => a.closesAt.localeCompare(b.closesAt))[0]!;
  return (
    <details className="ap-closing">
      <summary><b>{rows.length} chains are closing</b>, the first on {closesLong(first)}.<span className="ap-wide"> Sweep them before then.</span></summary>
      {lines}
    </details>
  );
}

/** "A", "A and B", "A, B and C" */
function chainCount(n: number): string {
  return `${n} ${n === 1 ? 'chain' : 'chains'}`;
}

/** The address the 'Stays on its own chain' group sends to, on each of its chains */
function OwnChainAddress({ value, onChange }: { value: Address | null; onChange: (a: Address | null) => void }) {
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [flagged, setFlagged] = useState<Address | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const res = await resolveName(input.trim());
    if ('error' in res) { setError(res.error); return; }
    setError(null);
    // A known scam address takes an explicit second step
    if (await isListedScam(res.address)) { setFlagged(res.address); return; }
    onChange(res.address);
  };
  if (flagged) {
    return <ScamWarning address={flagged} onUse={() => { onChange(flagged); setFlagged(null); }} onCancel={() => setFlagged(null)} />;
  }
  if (value) {
    return (
      <p className="ap-own">Each chain's gas goes to <b>{value}</b> on that same chain. <button type="button" className="linkbtn" onClick={() => onChange(null)}>Change</button></p>
    );
  }
  return (
    <form className="ap-own" onSubmit={(e) => void submit(e)}>
      <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Address to send to on each chain (0x… or name.eth)" aria-label="Address on each chain" autoComplete="off" spellCheck={false} />
      <button type="submit" className="btn btn-ghost btn-sm" disabled={!input.trim()}>Use this address</button>
      {error && <span className="ap-dest-err" role="alert">{error}</span>}
    </form>
  );
}

const SHOWN_PHASES = new Set(['sweeping', 'done', 'failed']);
/** Whether a chain's row shows its sweep instead of its balance */
const progressShown = (state: RowState | undefined, running: boolean): boolean =>
  state !== undefined && (SHOWN_PHASES.has(state.phase) || (running && state.phase === 'quoting'));

function Chevron() {
  return (
    <svg className="ap-chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

function ChainRow({ row, info, selected, keyOnly, onToggle, onSweep, onGive, state, bridge, arrivalExplorer, arrivalName, running }: {
  row: AddressRow;
  info: RowInfo;
  selected: boolean;
  keyOnly: boolean;
  onToggle: () => void;
  /** Sweep just this chain; absent while it cannot be swept */
  onSweep: (() => void) | undefined;
  /** Give this chain's whole balance to ZeroDust, or burn it, instead; absent while sweeping */
  onGive: ((give: 'donate' | 'burn') => void) | undefined;
  state: RowState | undefined;
  bridge: string | undefined;
  arrivalExplorer: string | undefined;
  arrivalName: string | undefined;
  running: boolean;
}) {
  // The row's details: its bridge, who can sign, and sweeping, donating or burning just this chain
  const [open, setOpen] = useState(false);
  const toggleBtn = useRef<HTMLButtonElement>(null);
  if (progressShown(state, running)) return <ProgressRow row={row} state={state!} bridge={bridge} arrivalExplorer={arrivalExplorer} arrivalName={arrivalName} />;
  const { route, receive, quiet } = info;
  return (
    <li className="ap-row" onKeyDown={(e) => { if (open && e.key === 'Escape') { setOpen(false); toggleBtn.current?.focus(); } }}>
      <input type="checkbox" className="ap-cb" checked={selected} onChange={onToggle} aria-label={`Select ${row.name}`} />
      <span className="ap-name">
        <span className="ap-chain"><ChainIcon chainId={row.chainId} name={row.name} size={28} /><span>{row.name}</span></span>
        {(row.closing || !quiet) && (
          <span className="ap-tags">
            {row.closing && <span className="tag warn" title={row.closing.note}>Closes {closesShort(row.closing)}</span>}
            {!quiet && <span className={`tag ${route.tone}`} title={route.title}>{route.text}</span>}
          </span>
        )}
      </span>
      <span className="ap-bal">{formatAmount(row.balance, row.decimals)} {row.token}<small>{formatUsd(row.usd)}</small></span>
      <span className="ap-recv">{receive}</span>
      <button type="button" className="ap-more-btn" ref={toggleBtn} aria-label={`Details for ${row.name}`} aria-expanded={open} aria-controls={`ap-more-${row.chainId}`} onClick={() => setOpen((o) => !o)}><Chevron /></button>
      {open && (
        <div className="ap-row-more" id={`ap-more-${row.chainId}`} role="group" aria-label={`Details for ${row.name}`}>
          <p>
            {route.tone === 'ok' && 'Goes through '}{route.text}.{route.title ? ` ${route.title.replace(/[.\s]*$/, '.')}` : ''}
            {keyOnly && ' Key only: MetaMask does not cover this chain.'}
          </p>
          <button type="button" className="btn btn-ghost btn-xs" disabled={!onSweep} onClick={onSweep}>Sweep only {row.name}</button>
          <button type="button" className="btn btn-ghost btn-xs" disabled={!onGive} onClick={() => { setOpen(false); onGive?.('donate'); }}>Donate it to ZeroDust</button>
          <button type="button" className="btn btn-ghost btn-xs" disabled={!onGive} onClick={() => { setOpen(false); onGive?.('burn'); }}>Burn it</button>
        </div>
      )}
    </li>
  );
}

/**
 * A chain while and after it is swept: its state, and links to what was sent and what arrived.
 * A failure says what kind it is in plain words; one that was reported carries its reference
 * and the details to copy (they hold no key).
 */
function ProgressRow({ row, state, bridge, arrivalExplorer, arrivalName }: { row: AddressRow; state: RowState; bridge: string | undefined; arrivalExplorer: string | undefined; arrivalName: string | undefined }) {
  const [copied, setCopied] = useState(false);
  const kind = state.phase === 'failed' ? failureKind(state, row.decimals) : null;
  const tone = state.phase === 'done' ? 'ok' : kind === 'check' ? 'danger' : kind ? 'warn' : 'plain';
  const label = state.phase === 'done' ? 'Done · 0 left' : kind ? FAILURE_LABEL[kind] : state.phase === 'quoting' ? 'Checking…' : 'Sweeping…';
  // Only a failure after something was sent needs checking; otherwise say what to do
  const least = kind === 'too-small' ? minimumOf(state.detail, row.decimals) : null;
  const detail = least !== null ? tooSmallText(least, row) : kind && kind !== 'check'
    ? [state.detail && state.detail.replace(/[.\s]*$/, '.'), 'Nothing was sent.'].filter(Boolean).join(' ')
    : state.detail;
  const copy = async () => {
    if (!kind || !state.report) return;
    try {
      await navigator.clipboard.writeText(reportText({
        ...state.report, chainName: row.name, toChainName: arrivalName, label: FAILURE_LABEL[kind], reference: state.reference,
        explorerUrl: row.explorerUrl, at: new Date(),
      }));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard refused (permissions): the reference is still on screen
    }
  };
  const tx = (base: string, hash: string) => `${base.replace(/\/$/, '')}/tx/${hash}`;
  return (
    <li className={`ap-row ap-prog ${state.phase}`}>
      <span className="ap-cb" aria-hidden="true" />
      <span className="ap-chain"><ChainIcon chainId={row.chainId} name={row.name} size={28} /><span>{row.name}</span></span>
      <span className="ap-bal">{formatAmount(row.balance, row.decimals)} {row.token}{bridge && <small>via {bridge}</small>}</span>
      <span className="ap-route"><span className={`tag ${tone}`}>{label}</span></span>
      <span className="ap-prog-detail">
        {detail}
        {kind && state.report && (
          <span className="ap-report">
            {state.reference && <span>Ref {state.reference}</span>}
            <button type="button" className="linkbtn" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy details'}</button>
            <span>Send them to <a href="https://x.com/andresdefi" target="_blank" rel="noreferrer noopener">@andresdefi on X</a>. They hold no key.</span>
          </span>
        )}
      </span>
      <span className="ap-links-tx">
        {state.txHash && row.explorerUrl && <a href={tx(row.explorerUrl, state.txHash)} target="_blank" rel="noreferrer">Sent ↗</a>}
        {state.arrivalTx && arrivalExplorer && <a href={tx(arrivalExplorer, state.arrivalTx)} target="_blank" rel="noreferrer">Arrived ↗</a>}
      </span>
    </li>
  );
}
