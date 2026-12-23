import { ChainIcon } from '../components/ChainIcon';
import { SearchIcon, useAddressSearch } from '../components/SiteHeader';
import { EyeIcon, ShieldIcon } from '../components/icons';
import { OFFLINE, SITE } from '../lib/env';

// The landing page (approved design, 2026-10-08): a ledger reading exactly zero, the
// search, why a key is safe here, when it helps, before and after one sweep.
// Copy is provisional: the redesign rewrites it.

const LOGOS: Array<[number, string]> = [
  [1, 'Ethereum'], [8453, 'Base'], [42161, 'Arbitrum'], [10, 'OP Mainnet'], [56, 'BNB Chain'], [137, 'Polygon'],
  [43114, 'Avalanche'], [59144, 'Linea'], [534352, 'Scroll'], [130, 'Unichain'], [146, 'Sonic'], [100, 'Gnosis'],
  [5000, 'Mantle'], [80094, 'Berachain'], [999, 'HyperEVM'], [143, 'Monad'], [324, 'zkSync Era'], [42220, 'Celo'],
];

/** Example only: what one sweep does to a wallet (all of it to Base, $30.95 at ~$2,690 per ETH) */
const EXAMPLE_DEST = 8453;
const EXAMPLE_ARRIVED = '0.0115 ETH';
const EXAMPLE: Array<[number, string, string]> = [
  [8453, 'Base', '0.0042 ETH'], [42161, 'Arbitrum', '0.0019 ETH'], [43114, 'Avalanche', '0.41 AVAX'], [137, 'Polygon', '3.21 POL'],
];

/** Live numbers for the page (App reads them from the API) */
export interface SiteCounts {
  /** Chains ZeroDust pays the gas on */
  sponsored: number;
  /** Chains swept by the wallet's own exact transactions */
  direct: number;
}

/** The counts on 2026-12-23: in the prerendered home page, and shown until the API answers */
export const SITE_COUNTS: SiteCounts = { sponsored: 55, direct: 18 };

export function Home({ counts, metaMaskError }: { counts: SiteCounts; metaMaskError: string | null }) {
  const { query, setQuery, submit } = useAddressSearch();
  const chainCount = counts.sponsored + counts.direct;
  return (
    <main className="hm">
      <section className="hm-hero">
        <p className="hm-ledger" aria-label="0 ETH left">
          <span>0.</span><span className="hm-ledger-dim hm-long">000000000000000000</span><span className="hm-ledger-dim hm-short">0000000000</span><span className="hm-ledger-unit">ETH left</span>
        </p>
        <p className="hm-ledger-cap"><span className="hm-dot" />What every chain reads after a sweep. Not "about zero": zero.</p>
        <h1>Leave nothing behind.</h1>
        <p className="hm-lede">Find the gas left on every chain for any address, and move it all to one place. Every chain ends at exactly zero.</p>
        <form className="hm-search" onSubmit={submit} role="search">
          <label className="hm-search-field">
            <SearchIcon />
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Paste any address or name.eth" aria-label="Address or ENS name" autoComplete="off" spellCheck={false} />
          </label>
          <button type="submit" className="btn btn-primary">Look it up</button>
        </form>
        <p className="hm-readonly"><EyeIcon />Read-only. A lookup needs no wallet and signs nothing.</p>
        {OFFLINE
          ? <p className="hm-or">You are running the offline page from your own disk. Check for a newer version at <a href={`${SITE}/offline`}>zerodust.xyz/offline</a>.</p>
          : <p className="hm-or hm-sweepwith"><b>To sweep, you need the wallet's private key.</b> Sweeping with MetaMask fails right now because of a bug in MetaMask.</p>}
        {metaMaskError && <p className="hm-error" role="alert">{metaMaskError}</p>}
        <div className="hm-logos">
          {LOGOS.map(([id, name]) => <ChainIcon key={id} chainId={id} name={name} size={28} />)}
          <span>{chainCount > LOGOS.length ? `+${chainCount - LOGOS.length} more · ${chainCount} chains` : `${chainCount} chains`}</span>
        </div>
      </section>

      <section className="hm-block hm-trust">
        <h2>Built to be trusted with a key</h2>
        <div className="hm-safe">
          {OFFLINE
            ? <p><ShieldIcon /><span><b>The key stays in this file.</b> Never sent, never stored. Only signatures leave it.</span></p>
            : <p><ShieldIcon /><span><b>The key stays on this page.</b> Never sent, never stored. Or download the <a href={`${SITE}/offline`}>offline page</a> and run it yourself.</span></p>}
          <p><ShieldIcon /><span><b>Your signature names the destination.</b> Funds can only go to the address and chain you approved.</span></p>
          <p><ShieldIcon /><span><b>You confirm every sweep.</b> You see each chain and what arrives before anything is sent.</span></p>
          <p><ShieldIcon /><span><b>Open source, every line.</b> Contracts, SDK and this site are public, and the page you load is hash-checked.</span></p>
        </div>
      </section>

      <section className="hm-block">
        <p className="hm-eyebrow">When it helps</p>
        <h2>Gas you can't send by hand</h2>
        <div className="hm-ways hm-uses">
          <div className="hm-way"><b>A chain is closing</b><p>When a chain announces its shutdown, take every wei out before its bridges stop. Your address page marks the chains that are closing.</p></div>
          <div className="hm-way"><b>Moving to a new wallet</b><p>Leave the old wallet at exactly zero on every chain, not a few cents on twenty of them, and get it all on the chain you choose.</p></div>
          <div className="hm-way"><b>Leftovers from airdrops and testing</b><p>Gas you bridged to try a chain or claim an airdrop, too little to be worth a transaction each. One sweep brings it home.</p></div>
        </div>
      </section>

      <section className="hm-block">
        <p className="hm-eyebrow">One sweep</p>
        <h2>From scattered to nothing left</h2>
        <div className="hm-ba">
          <div className="hm-panel">
            <h4>Your wallet today</h4>
            <p className="hm-big">$31.84</p>
            <p className="hm-cap">scattered across 7 chains, too little to move by hand</p>
            {EXAMPLE.map(([id, name, amount]) => (
              <div className="hm-prow" key={id}><ChainIcon chainId={id} name={name} size={22} /><span>{name}</span><span>{amount}</span></div>
            ))}
            <div className="hm-prow hm-more"><span>+3 more chains</span></div>
          </div>
          <div className="hm-arrow" aria-hidden="true">→</div>
          <div className="hm-panel">
            <h4>After the sweep</h4>
            <p className="hm-big">$30.95 <small>on Base</small></p>
            <p className="hm-cap">and every other chain reads exactly 0</p>
            {/* Base is where everything lands: it holds the total; every other chain reads 0 */}
            {EXAMPLE.map(([id, name]) => (
              <div className="hm-prow" key={id}><ChainIcon chainId={id} name={name} size={22} /><span>{name}</span>{id === EXAMPLE_DEST ? <span className="hm-arrived">{EXAMPLE_ARRIVED}</span> : <span className="hm-zero">0</span>}</div>
            ))}
            <div className="hm-prow hm-more"><span>+3 more at 0</span></div>
          </div>
        </div>
      </section>
    </main>
  );
}
