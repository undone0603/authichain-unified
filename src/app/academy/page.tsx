import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = {
  title: 'Authentic Economy Academy',
  description:
    'Practical education in product identity, trust infrastructure, autonomous operations, and agent interoperability.',
  alternates: { canonical: 'https://authichain.com/academy' },
};

const tracks = [
  {
    number: '01',
    title: 'Authentic Economy Foundations',
    level: 'FOUNDATION',
    summary:
      'Understand why autonomous systems need portable identity, explicit authorization, attributable claims, and evidence of execution.',
    lessons: ['Identity vs. resolution vs. verification', 'Attestations, provenance, and policy', 'Trust boundaries and accountable delegation'],
    href: '#foundations',
  },
  {
    number: '02',
    title: 'AuthiChain Developer',
    level: 'ENGINEERING',
    summary:
      'Study the shared trust layer: identifiers, signed claims, issuer keys, status, revocation, and evidence-scoped verification.',
    lessons: ['GS1 Digital Link and identifiers', 'Signed claims and issuer key discovery', 'Verification limits and evidence interpretation'],
    href: '#authichain',
  },
  {
    number: '03',
    title: 'AgentZ Operator',
    level: 'OPERATIONS',
    summary:
      'Learn bounded autonomous operations, workflow modes, scheduling, recovery, least privilege, and operational evidence.',
    lessons: ['Dry-run, confirm, and automatic modes', 'Scheduling, leases, and recovery', 'Credential boundaries and audit evidence'],
    href: '#agentz',
  },
  {
    number: '04',
    title: 'MCP and A2A Interoperability',
    level: 'PROTOCOLS',
    summary:
      'Build a disciplined approach to agent discovery, tool schemas, safe invocation, messaging, and independent reproduction.',
    lessons: ['MCP discovery and tool contracts', 'A2A Agent Cards and JSON-RPC', 'Compatibility, failure analysis, and evidence capture'],
    href: '#interop',
  },
  {
    number: '05',
    title: 'Trust Engineering and Security',
    level: 'ADVANCED',
    summary:
      'Apply least privilege, key custody, revocation, replay protection, supply-chain integrity, and fail-closed design.',
    lessons: ['Authorization and key custody', 'Revocation and replay resistance', 'Integrity, provenance, and release gates'],
    href: '#security',
  },
  {
    number: '06',
    title: 'Autonomous Commerce',
    level: 'APPLICATIONS',
    summary:
      'Explore Gift Concierge as a bounded commerce example where research is separable from owner-authorized purchasing.',
    lessons: ['Research and merchant evidence', 'Exact transaction authorization', 'Settlement and fulfillment are separate claims'],
    href: '#commerce',
  },
];

function TrackCard({ track }: { track: (typeof tracks)[number] }) {
  return (
    <a href={track.href} className="group rounded-2xl border border-white/10 bg-white/[0.03] p-6 transition hover:border-teal-300/50 hover:bg-white/[0.06]">
      <div className="mb-5 flex items-center justify-between">
        <span className="text-xs font-bold tracking-[0.2em] text-teal-300">{track.number}</span>
        <span className="rounded-full border border-white/10 px-3 py-1 text-[10px] font-semibold tracking-widest text-zinc-400">{track.level}</span>
      </div>
      <h2 className="mb-3 text-xl font-bold text-white group-hover:text-teal-200">{track.title}</h2>
      <p className="mb-5 text-sm leading-6 text-zinc-400">{track.summary}</p>
      <ul className="space-y-2 text-sm text-zinc-300">
        {track.lessons.map((lesson) => <li key={lesson}>• {lesson}</li>)}
      </ul>
      <span className="mt-6 inline-block text-sm font-semibold text-teal-300">Explore track ↓</span>
    </a>
  );
}

export default function AcademyPage() {
  return (
    <main className="min-h-screen bg-[#080b0d] text-white">
      <section className="mx-auto max-w-6xl px-6 pb-16 pt-20">
        <Link href="/" className="text-xs font-semibold uppercase tracking-[0.22em] text-zinc-500 hover:text-teal-300">← AuthiChain</Link>
        <div className="mt-12 max-w-4xl">
          <p className="mb-5 text-xs font-bold uppercase tracking-[0.28em] text-teal-300">AUTHICHAIN · AGENTZ · AUTHENTIC ECONOMY</p>
          <h1 className="text-5xl font-black leading-[1.02] tracking-tight md:text-7xl">Trust is built.<br /><span className="text-teal-300">Evidence proves it.</span></h1>
          <p className="mt-7 max-w-2xl text-lg leading-8 text-zinc-400">
            Practical learning for developers, operators, and teams building trustworthy autonomous systems—from physical product identity to agent authorization and verifiable execution.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <a href="#tracks" className="rounded-lg bg-teal-300 px-5 py-3 text-sm font-bold text-slate-950 hover:bg-teal-200">Explore learning tracks</a>
            <a href="https://github.com/undone0603/authichain-unified" className="rounded-lg border border-white/15 px-5 py-3 text-sm font-semibold text-white hover:border-teal-300/60">Explore source repository ↗</a>
          </div>
        </div>
      </section>

      <section id="tracks" className="mx-auto max-w-6xl px-6 py-12">
        <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.24em] text-teal-300">Learning paths</p>
            <h2 className="mt-2 text-3xl font-bold">Six practical tracks</h2>
          </div>
          <p className="max-w-md text-sm leading-6 text-zinc-500">Start with the foundations, then follow the engineering or operations path that matches your work.</p>
        </div>
        <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
          {tracks.map((track) => <TrackCard key={track.number} track={track} />)}
        </div>
      </section>

      <section className="mx-auto max-w-6xl space-y-5 px-6 py-12">
        <article id="foundations" className="scroll-mt-8 rounded-2xl border border-white/10 p-7">
          <p className="text-xs font-bold tracking-[0.2em] text-teal-300">MODULE 01 · FOUNDATIONS</p>
          <h2 className="mt-3 text-2xl font-bold">Identity, authorization, evidence</h2>
          <p className="mt-4 max-w-4xl leading-7 text-zinc-400">An identifier tells a system what is being addressed. Resolution locates a representation. Authentication evaluates who or what made a claim. Authorization determines what an actor may do. Verification evaluates claims against available evidence and policy. These are related steps, not interchangeable guarantees.</p>
        </article>
        <article id="authichain" className="scroll-mt-8 rounded-2xl border border-white/10 p-7">
          <p className="text-xs font-bold tracking-[0.2em] text-teal-300">MODULE 02 · AUTHICHAIN</p>
          <h2 className="mt-3 text-2xl font-bold">A shared trust layer</h2>
          <p className="mt-4 max-w-4xl leading-7 text-zinc-400">Study the repository's standards-aware identity and verification flow: identify, resolve, attest, verify, interpret, and act. Learn why a positive verification result is scoped to the claims, issuer material, status information, policy, and evidence actually evaluated. A registered identifier alone does not prove product quality or physical authenticity.</p>
        </article>
        <article id="agentz" className="scroll-mt-8 rounded-2xl border border-white/10 p-7">
          <p className="text-xs font-bold tracking-[0.2em] text-teal-300">MODULE 03 · AGENTZ</p>
          <h2 className="mt-3 text-2xl font-bold">Bounded autonomous operations</h2>
          <p className="mt-4 max-w-4xl leading-7 text-zinc-400">AgentZ is the execution and operations layer. Learn workflow registration, dry-run and confirmation boundaries, scoped credentials, durable scheduling, recovery, and operational evidence. Autonomy does not erase authorization: protected actions remain gated by the applicable owner and system controls.</p>
        </article>
        <article id="interop" className="scroll-mt-8 rounded-2xl border border-white/10 p-7">
          <p className="text-xs font-bold tracking-[0.2em] text-teal-300">MODULE 04 · MCP / A2A</p>
          <h2 className="mt-3 text-2xl font-bold">Interoperability you can reproduce</h2>
          <p className="mt-4 max-w-4xl leading-7 text-zinc-400">Learn discovery, schema inspection, safe tool invocation, Agent Card interpretation, JSON-RPC messaging, and failure analysis. A local self-test is not independent acceptance. Independent reproduction requires preserved request and response artifacts, timestamps, hashes, verifier identity, and a clear statement of test scope.</p>
        </article>
        <article id="security" className="scroll-mt-8 rounded-2xl border border-white/10 p-7">
          <p className="text-xs font-bold tracking-[0.2em] text-teal-300">MODULE 05 · SECURITY</p>
          <h2 className="mt-3 text-2xl font-bold">Trust boundaries and secure operation</h2>
          <p className="mt-4 max-w-4xl leading-7 text-zinc-400">Explore least privilege, key custody, revocation freshness, replay prevention, secret isolation, tamper evidence, and CI release gates. Security claims must be supported by current tests and evidence; historical remediation or a passing build alone is not a certification.</p>
        </article>
        <article id="commerce" className="scroll-mt-8 rounded-2xl border border-white/10 p-7">
          <p className="text-xs font-bold tracking-[0.2em] text-teal-300">MODULE 06 · GIFT CONCIERGE</p>
          <h2 className="mt-3 text-2xl font-bold">Autonomous research, owner-controlled purchase</h2>
          <p className="mt-4 max-w-4xl leading-7 text-zinc-400">Gift Concierge illustrates bounded commerce: product research and merchant comparison can be automated, while a purchase requires explicit authorization for the exact item, merchant, and total. Payment credentials remain isolated. Payment success does not independently prove delivery or fulfillment.</p>
        </article>
      </section>

      <section className="mx-auto max-w-6xl px-6 pb-20">
        <div className="rounded-2xl border border-teal-300/20 bg-teal-300/[0.06] p-7 md:p-10">
          <p className="text-xs font-bold uppercase tracking-[0.22em] text-teal-300">Learning integrity</p>
          <h2 className="mt-3 text-2xl font-bold">Evidence before claims.</h2>
          <p className="mt-4 max-w-3xl leading-7 text-zinc-400">This initial Academy release is a public learning overview. It does not claim interactive course enrollment, learner progress tracking, certification, or independent lab execution. Technical examples and future exercises must preserve source licensing, protect confidential information, and label proposed, implemented, tested, and independently verified capabilities separately.</p>
          <div className="mt-6 flex flex-wrap gap-4 text-sm">
            <Link href="/about" className="font-semibold text-teal-300 hover:text-teal-200">About the ecosystem →</Link>
            <a href="https://github.com/undone0603/authichain-unified/tree/main/docs" className="font-semibold text-teal-300 hover:text-teal-200">Read technical documentation ↗</a>
          </div>
        </div>
      </section>
    </main>
  );
}
