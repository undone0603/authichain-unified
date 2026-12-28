import type { Metadata } from 'next';
import Link from 'next/link';
import { Shield, CheckCircle2, XCircle, Clock, ArrowRight, FileText } from 'lucide-react';

export const metadata: Metadata = {
  title: '$250 MCP/A2A Verification Pilot | AuthiChain',
  description:
    'Fixed-price $250 MCP/A2A verification pilot with 48-hour manual delivery, clear exclusions, and honest cryptographic disclosures.',
};

const STRIPE_PILOT_URL = 'https://buy.stripe.com/28E8wP3R71gWaCubDC1NE0m';

export default function PilotPage() {
  return (
    <div className="min-h-screen bg-black text-white selection:bg-gold selection:text-black font-sans">
      <main className="mx-auto max-w-4xl px-6 py-20">
        <div className="mb-6 inline-flex items-center gap-2 rounded-full border border-zinc-800 bg-zinc-900/60 px-4 py-1.5 text-[11px] font-bold uppercase tracking-[0.2em] text-zinc-300">
          <Shield className="h-3.5 w-3.5 text-amber-400" />
          AuthiChain Agent Trust &amp; Verification
        </div>

        <h1 className="text-4xl font-black tracking-tight sm:text-6xl">
          $250 Fixed-Price <span className="text-amber-400">MCP/A2A Verification Pilot</span>
        </h1>

        <p className="mt-5 max-w-2xl text-base leading-relaxed text-zinc-300 sm:text-lg">
          A scoped, manual technical review for teams shipping Model Context Protocol (MCP) or
          Agent-to-Agent (A2A) endpoints. Fixed price, no recurring commitment, delivered within 48
          hours of intake.
        </p>

        <div className="mt-8 flex flex-col gap-4 sm:flex-row sm:items-center">
          <a
            href={STRIPE_PILOT_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-amber-400 px-8 py-4 text-sm font-black uppercase tracking-wider text-black transition hover:bg-amber-300"
          >
            Purchase Pilot — $250 <ArrowRight className="h-4 w-4" />
          </a>
          <div className="inline-flex items-center gap-2 text-xs font-semibold text-zinc-400">
            <Clock className="h-4 w-4 text-amber-400" />
            48-hour manual delivery after intake details are received
          </div>
        </div>

        <section className="mt-14 grid gap-6 md:grid-cols-2">
          <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-6">
            <h2 className="flex items-center gap-2 text-sm font-black uppercase tracking-wider text-emerald-400">
              <CheckCircle2 className="h-4 w-4" /> Included in the $250 Scope
            </h2>
            <ul className="mt-4 space-y-3 text-sm text-zinc-300">
              <li>Verification review of one public MCP or A2A endpoint URL.</li>
              <li>Check of discovery manifests (<code>agent-card.json</code>, <code>llms.txt</code>, or MCP metadata) and HTTP/CORS responses.</li>
              <li>Written findings report with pass/fail checks, concrete remediation items, and honest disclosure recommendations.</li>
              <li>Manual turnaround within 48 hours of confirmed payment and target URL submission.</li>
            </ul>
          </div>

          <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-6">
            <h2 className="flex items-center gap-2 text-sm font-black uppercase tracking-wider text-rose-400">
              <XCircle className="h-4 w-4" /> Explicit Exclusions
            </h2>
            <ul className="mt-4 space-y-3 text-sm text-zinc-300">
              <li>Not a SOC 2, ISO 27001, FIPS 140-2/140-3, FedRAMP, or DHS SVIP audit or certification.</li>
              <li>Does not include penetration testing, source-code custody, or production infrastructure changes.</li>
              <li>Does not include live METRC/BioTrack integration or multi-endpoint enterprise rollouts.</li>
              <li>Does not include ongoing SLA monitoring or retainer support.</li>
            </ul>
          </div>
        </section>

        <section className="mt-8 rounded-2xl border border-zinc-800 bg-zinc-950 p-6">
          <h2 className="flex items-center gap-2 text-sm font-black uppercase tracking-wider text-amber-400">
            <FileText className="h-4 w-4" /> Honest Disclosures &amp; Entity Identifiers
          </h2>
          <dl className="mt-4 grid gap-4 text-sm text-zinc-300 sm:grid-cols-2">
            <div>
              <dt className="text-[11px] font-bold uppercase tracking-wider text-zinc-500">Legal Entity</dt>
              <dd className="mt-1">Zachary Kietzman, Sole Proprietor (DBA AuthiChain) — not AuthiChain, Inc.</dd>
            </div>
            <div>
              <dt className="text-[11px] font-bold uppercase tracking-wider text-zinc-500">Canonical SAM.gov IDs</dt>
              <dd className="mt-1 font-mono text-xs text-zinc-200">UEI: R34XKWRJY9A5 · CAGE: 1PUJ6</dd>
            </div>
            <div>
              <dt className="text-[11px] font-bold uppercase tracking-wider text-zinc-500">Cryptographic Posture</dt>
              <dd className="mt-1">
                Live post-quantum status is <code>quantum_safe: false</code> until a live ML-DSA-87 key is deployed and verified. Unsigned outputs report <code>signature: null</code>.
              </dd>
            </div>
            <div>
              <dt className="text-[11px] font-bold uppercase tracking-wider text-zinc-500">Commercial Licensing</dt>
              <dd className="mt-1">
                Source-available under PolyForm Small Business / Noncommercial 1.0.0. Organizations with ≥100 people or ≥~$1.26M–$1.29M prior-year revenue (inflation-adjusted US$1M in 2019 dollars) require a separate commercial license.
              </dd>
            </div>
          </dl>
          <p className="mt-5 text-xs leading-relaxed text-zinc-400">
            Commercial license and pilot questions: <code>zachary@authichain.com</code> (EIN
            provided privately on procurement/W-9 forms upon request).
          </p>
        </section>

        <section className="mt-8 rounded-2xl border border-zinc-900 bg-zinc-950/60 p-6">
          <h2 className="text-xs font-black uppercase tracking-wider text-zinc-400">
            Secondary Verticals
          </h2>
          <p className="mt-2 text-sm text-zinc-400">
            EU Battery DPP ($299 / $950) ·{' '}
            <a href="https://qron.space" className="text-zinc-200 underline hover:text-amber-400">QRON</a> ·{' '}
            <a href="https://strainchain.io" className="text-zinc-200 underline hover:text-amber-400">StrainChain</a>{' '}
            (METRC/BioTrack on roadmap) ·{' '}
            <a href="https://govchain.us" className="text-zinc-200 underline hover:text-amber-400">GovChain</a>
          </p>
        </section>

        <footer className="mt-12 flex flex-wrap items-center justify-between gap-4 border-t border-zinc-900 pt-6 text-xs text-zinc-500">
          <span>© 2026 Zachary Kietzman (DBA AuthiChain)</span>
          <div className="flex gap-6">
            <Link href="/enterprise" className="hover:text-amber-400">Enterprise</Link>
            <Link href="/supply-chain" className="hover:text-amber-400">Supply Chain</Link>
            <Link href="/grants" className="hover:text-amber-400">GovChain</Link>
          </div>
        </footer>
      </main>
    </div>
  );
}
