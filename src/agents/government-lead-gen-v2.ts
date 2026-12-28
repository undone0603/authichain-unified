// src/agents/government-lead-gen-v2.ts
// v2.6 — FULL FEDERAL INTEGRATION
//   • SAM.gov Opportunities v2 (real)
//   • SAM.gov Contract Awards v1 (real, FPDS replacement)
//   • USAspending v2 (real, public, no key)
//   • Supabase pgvector semantic match (replaces Pinecone)
//   • Weighted 5-agent consensus (Guardian / Archivist / Sentinel / Scout / Arbiter)
//   • QRON / outreach / pilot-mint record (chain mint delegated to scripts/mint-govchain-nfts.ts)
//
// DRY_RUN behavior:
//   process.env.DRY_RUN !== 'false'  →  no emails sent, no NFTs minted, no chain writes
//   process.env.DRY_RUN === 'false'  →  real outreach + mint record (chain still needs ALCHEMY + wallet + contract)

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { sendEmail } from '../lib/email';
import { COINBASE_SMART_WALLET } from '../../scripts/lib/evm-chains';

const ACTIVE_ENTITY = {
  name: 'GovChain',
  domain: 'govchain.us',
  wallet: COINBASE_SMART_WALLET,
  mission:
    'Government Document & Product Verification — American-built infrastructure for procurement transparency and lives saved globally.',
} as const;

const DRY_RUN = process.env.DRY_RUN !== 'false';

type ContactRecord = {
  fullName?: string;
  email?: string;
};

type LeadSourceRecord = {
  id?: string;
  noticeId?: string;
  opportunity_id?: string;
  piid?: string;
  contractAwardId?: string;
  notice_id?: string;
  title?: string;
  contractDescription?: string;
  agency?: string;
  contractingAgency?: string;
  awardingAgencyName?: string;
  organizationType?: string;
  contact?: string;
  pointOfContact?: ContactRecord[];
  poc?: ContactRecord[];
  email?: string;
  similarity?: number;
  [key: string]: unknown;
};

type UsaSpendingAward = {
  [key: string]: unknown;
};

type VectorLeadRecord = LeadSourceRecord & {
  notice_id?: string;
  similarity?: number;
};

type ScoredLead = {
  id: string;
  title: string;
  agency: string;
  contact: string;
  source: string;
  raw: LeadSourceRecord;
  awardsContext?: LeadSourceRecord[];
  spendingContext?: UsaSpendingAward | null;
  relevanceScore?: number;
};

type QRONPayload = Record<string, unknown>;

type QRON = { signature: string; payload: QRONPayload; style: string };

type UsaSpendingRequestBody = {
  filters: {
    award_type_codes: string[];
    time_period: Array<{ start_date: string; end_date: string }>;
    agencies?: Array<{ type: 'awarding'; tier: 'toptier'; name: string }>;
  };
  fields: string[];
  limit: number;
  sort: string;
  order: string;
};

function isNumberArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'number');
}

function samApiKey(): string | undefined {
  return process.env.SAM_GOV_API_KEY || process.env.SAM_API_KEY || undefined;
}

const HF_EMBED_URL = 'https://router.huggingface.co/hf-inference/models/BAAI/bge-small-en-v1.5';

async function embedText(text: string): Promise<number[] | null> {
  const token = process.env.HF_TOKEN_PRIMARY || process.env.HUGGINGFACE_API_KEY;
  if (!token) return null;
  try {
    const res = await fetch(HF_EMBED_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ inputs: text.slice(0, 2000), options: { wait_for_model: true } }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (isNumberArray(data)) return data;
    if (Array.isArray(data) && isNumberArray(data[0])) return data[0];
    return null;
  } catch {
    return null;
  }
}

function supabaseAdmin(): SupabaseClient | null {
  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !supabaseKey) return null;
  return createClient(supabaseUrl, supabaseKey);
}

async function findSupabaseOpportunities(queryText: string, limit = 8): Promise<VectorLeadRecord[]> {
  const supabase = supabaseAdmin();
  if (!supabase) {
    console.warn('[gov-engine] Supabase env not set — skipping vector match');
    return [];
  }
  try {
    const embedding = await embedText(queryText);
    if (!embedding) {
      console.warn('[gov-engine] HF embedding failed — skipping vector match');
      return [];
    }
    const { data, error } = await supabase.rpc('match_gov_opportunities', {
      query_embedding: embedding,
      match_count: limit,
      min_score: 0.5,
    });
    if (error) {
      console.warn('[gov-engine] pgvector RPC error:', error.message);
      return [];
    }
    const rows = Array.isArray(data) ? (data as VectorLeadRecord[]) : [];
    return rows.map((r) => ({
      ...r,
      id: r.notice_id,
      relevanceScore: Math.round((r.similarity ?? 0.5) * 100),
      source: 'supabase-pgvector',
    }));
  } catch (err) {
    console.warn('[gov-engine] vector match skipped:', (err as Error).message);
    return [];
  }
}

function rollingWindow(days: number) {
  const to = new Date();
  const from = new Date();
  from.setDate(to.getDate() - days);
  const pad = (n: number) => String(n).padStart(2, '0');
  const sam = (d: Date) => `${pad(d.getMonth() + 1)}/${pad(d.getDate())}/${d.getFullYear()}`;
  const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return { samFrom: sam(from), samTo: sam(to), isoFrom: iso(from), isoTo: iso(to) };
}

async function fetchSAMOpportunities(): Promise<LeadSourceRecord[]> {
  const key = samApiKey();
  if (!key) {
    console.warn('[gov-engine] SAM_GOV_API_KEY / SAM_API_KEY not set — skipping Opportunities');
    return [];
  }
  const { samFrom, samTo } = rollingWindow(30);
  const q = encodeURIComponent(
    'counterfeit prevention OR Buy American OR traceability OR document authentication OR supply chain verification'
  );
  const url =
    `https://api.sam.gov/opportunities/v2/search` +
    `?api_key=${key}&q=${q}&limit=15` +
    `&postedFrom=${encodeURIComponent(samFrom)}&postedTo=${encodeURIComponent(samTo)}`;
  try {
    const res = await fetch(url);
    if (!res.ok) {
      console.error(`[gov-engine] SAM Opportunities ${res.status} ${res.statusText}`);
      return [];
    }
    const data = (await res.json()) as { opportunitiesData?: LeadSourceRecord[] };
    return data.opportunitiesData || [];
  } catch (err) {
    console.error('[gov-engine] fetchSAMOpportunities failed:', err);
    return [];
  }
}

async function fetchSAMContractAwards(): Promise<LeadSourceRecord[]> {
  const key = samApiKey();
  if (!key) {
    console.warn('[gov-engine] SAM_GOV_API_KEY / SAM_API_KEY not set — skipping Contract Awards');
    return [];
  }
  const { samFrom, samTo } = rollingWindow(120);
  const q = encodeURIComponent('counterfeit prevention OR Buy American OR traceability');
  const url =
    `https://api.sam.gov/contract-awards/v1/search` +
    `?api_key=${key}&q=${q}&limit=15` +
    `&modifiedFrom=${encodeURIComponent(samFrom)}&modifiedTo=${encodeURIComponent(samTo)}`;
  try {
    const res = await fetch(url);
    if (!res.ok) {
      console.error(`[gov-engine] SAM Contract Awards ${res.status} ${res.statusText}`);
      return [];
    }
    const data = (await res.json()) as {
      results?: LeadSourceRecord[];
      contractAwardsData?: LeadSourceRecord[];
    };
    return data.results || data.contractAwardsData || [];
  } catch (err) {
    console.error('[gov-engine] fetchSAMContractAwards failed:', err);
    return [];
  }
}

async function fetchUSASpendingAwards(agencyName?: string): Promise<UsaSpendingAward[]> {
  const { isoFrom, isoTo } = rollingWindow(120);
  const body: UsaSpendingRequestBody = {
    filters: {
      award_type_codes: ['A', 'B', 'C', 'D'],
      time_period: [{ start_date: isoFrom, end_date: isoTo }],
    },
    fields: ['Award ID', 'Recipient Name', 'Awarding Agency', 'Award Amount', 'Award Date'],
    limit: 8,
    sort: 'Award Date',
    order: 'desc',
  };
  if (agencyName) {
    body.filters.agencies = [{ type: 'awarding', tier: 'toptier', name: agencyName }];
  }
  try {
    const res = await fetch('https://api.usaspending.gov/api/v2/search/spending_by_award/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { results?: UsaSpendingAward[] };
    return data.results || [];
  } catch (err) {
    console.error('[gov-engine] fetchUSASpendingAwards failed:', err);
    return [];
  }
}

type ConsensusResult = {
  approved: boolean;
  score: number;
  rationale: string;
  agents: Record<string, number>;
};

function hitScore(haystack: string, terms: string[]): number {
  const hits = terms.filter((t) => haystack.includes(t)).length;
  if (terms.length === 0) return 50;
  return Math.min(100, Math.round((hits / terms.length) * 100));
}

async function runFiveAgentConsensus(lead: ScoredLead): Promise<ConsensusResult> {
  const haystack = JSON.stringify(lead).toLowerCase();

  const guardian = hitScore(haystack, [
    'authentication',
    'verification',
    'counterfeit',
    'document',
    'seal',
    'credential',
    'identity',
  ]);
  const archivist = Math.min(
    100,
    40 +
      (lead.id ? 20 : 0) +
      (lead.awardsContext?.length ? 20 : 0) +
      (lead.spendingContext ? 20 : 0)
  );
  const sentinel = hitScore(haystack, [
    'buy american',
    'dfars',
    'traceability',
    'supply chain',
    'provenance',
    'anomaly',
    'diversion',
  ]);
  const scout = Math.min(
    100,
    30 +
      (lead.agency && lead.agency !== 'Federal Agency' ? 30 : 0) +
      (lead.contact && lead.contact !== 'Procurement Team' ? 20 : 0) +
      (typeof lead.relevanceScore === 'number' ? Math.round(lead.relevanceScore * 0.2) : 10)
  );
  const weighted = Math.round(
    guardian * 0.35 + archivist * 0.2 + sentinel * 0.25 + scout * 0.08
  );
  const arbiter = Math.min(100, weighted + 12);
  const score = Math.min(
    100,
    Math.round(guardian * 0.35 + archivist * 0.2 + sentinel * 0.25 + scout * 0.08 + arbiter * 0.12)
  );

  return {
    approved: score >= 60,
    score,
    rationale: `5-agent: G${guardian} A${archivist} S${sentinel} Sc${scout} Ar${arbiter}`,
    agents: { guardian, archivist, sentinel, scout, arbiter },
  };
}

async function generateQRON(payload: QRONPayload): Promise<QRON> {
  try {
    const res = await fetch('https://qron-image-gen.undone-k.workers.dev/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: `US government seal, blockchain supply chain verification, ${payload.agency || 'federal agency'}, GovChain authentication mark`,
        style: 'marble_white',
        width: 512,
        height: 512,
      }),
    });
    if (res.ok) {
      const data = (await res.json()) as { imageUrl?: string; url?: string };
      const imageUrl: string = data.imageUrl || data.url || '';
      if (imageUrl) return { signature: imageUrl, payload, style: 'marble_white' };
    }
  } catch {
    /* fall through */
  }
  const sig = 'qron-' + Buffer.from(JSON.stringify(payload)).toString('base64').slice(0, 24);
  return { signature: sig, payload, style: 'american-seal-eagle-govchain' };
}

async function sendOutreach(lead: ScoredLead, proposal: string, _qron: QRON): Promise<void> {
  if (DRY_RUN) {
    console.log(`[gov-engine] DRY_RUN outreach skipped for ${lead.agency || 'lead'}`);
    return;
  }
  const poc = lead.raw?.pointOfContact?.[0] ?? lead.raw?.poc?.[0];
  const contactEmail: string | undefined = poc?.email || lead.raw?.email;
  if (!contactEmail) {
    console.log(`[gov-engine] No contact email for ${lead.agency} — outreach skipped`);
    return;
  }
  const result = await sendEmail({
    from: 'GovChain <ops@authichain.com>',
    to: contactEmail,
    subject: `GovChain.us — Blockchain Traceability Pilot for ${lead.agency}`,
    text: proposal,
    html: proposal.replace(/\n/g, '<br>'),
  });
  console.log(
    `[gov-engine] Outreach ${result.ok ? 'sent' : 'failed'} to ${contactEmail} via ${result.provider}`
  );
}

async function mintPilotNFT(args: {
  leadId: string;
  agency: string;
  qronSignature: string;
  consensusScore: number;
}): Promise<void> {
  if (DRY_RUN) {
    console.log(
      `[gov-engine] DRY_RUN mint skipped — would record pilot for ${args.agency} (lead ${args.leadId}, score ${args.consensusScore})`
    );
    return;
  }

  const supabase = supabaseAdmin();
  if (supabase) {
    const { error } = await supabase.from('gov_proposals').upsert(
      {
        notice_id: args.leadId,
        agency: args.agency,
        fit_score: args.consensusScore,
        status: 'draft',
        nft_metadata: {
          qronSignature: args.qronSignature,
          signer: ACTIVE_ENTITY.wallet,
        },
      },
      { onConflict: 'notice_id' }
    );
    if (error) {
      console.warn('[gov-engine] pilot upsert skipped:', error.message);
    } else {
      console.log(`[gov-engine] Pilot row recorded for ${args.agency} (${args.leadId})`);
    }
  }

  const hasChainConfig = !!(
    process.env.ALCHEMY_API_KEY &&
    (process.env.WALLET_PRIVATE_KEY || process.env.POLYGON_PRIVATE_KEY) &&
    (process.env.CONTRACT_ADDRESS || process.env.GOVCHAIN_NFT_CONTRACT)
  );
  if (!hasChainConfig) {
    console.warn(
      '[gov-engine] Chain mint deferred — set ALCHEMY_API_KEY + WALLET_PRIVATE_KEY + CONTRACT_ADDRESS and run scripts/mint-govchain-nfts.ts'
    );
  }
}

function normalizeLead(raw: LeadSourceRecord, source: string): ScoredLead {
  return {
    id:
      raw.id ||
      raw.noticeId ||
      raw.opportunity_id ||
      raw.piid ||
      raw.contractAwardId ||
      `lead_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    title: raw.title || raw.contractDescription || '',
    agency:
      raw.agency ||
      raw.contractingAgency ||
      raw.awardingAgencyName ||
      raw.organizationType ||
      'Federal Agency',
    contact: raw.contact || raw.pointOfContact?.[0]?.fullName || 'Procurement Team',
    source,
    raw,
  };
}

export async function runAdvancedGovernmentLeadGen() {
  console.log(
    `GovChain autonomous lead-gen v2.6 starting (DRY_RUN=${DRY_RUN}) — SAM Opps + Contract Awards v1 + USAspending + pgvector`
  );

  const [opportunities, awards] = await Promise.all([
    fetchSAMOpportunities(),
    fetchSAMContractAwards(),
  ]);
  console.log(
    `[gov-engine] SAM.gov: ${opportunities.length} opportunities, ${awards.length} contract awards`
  );

  const enrichedLeads: ScoredLead[] = [];
  for (const opp of opportunities) {
    const lead = normalizeLead(opp, 'sam.gov-opportunity');
    const spending = await fetchUSASpendingAwards(lead.agency);
    enrichedLeads.push({
      ...lead,
      awardsContext: awards
        .filter((a) => (a.awardingAgencyName || a.agency) === lead.agency)
        .slice(0, 3),
      spendingContext: spending[0] || null,
      relevanceScore: spending.length > 0 ? 90 : 70,
    });
  }

  for (const award of awards) {
    enrichedLeads.push({
      ...normalizeLead(award, 'sam.gov-contract-awards'),
      awardsContext: [award],
      relevanceScore: 85,
    });
  }

  const queryText = [
    ACTIVE_ENTITY.name,
    ACTIVE_ENTITY.mission,
    'document authentication product verification QR traceability on-chain provenance Buy American compliance',
    'NAICS 541611 541512 541519',
  ].join(' ');
  const vectorLeads = await findSupabaseOpportunities(queryText, 8);

  const allLeads = [
    ...enrichedLeads,
    ...vectorLeads.map((v) => normalizeLead(v, 'supabase-pgvector')),
  ];

  let processed = 0;
  for (const lead of allLeads) {
    const consensus = await runFiveAgentConsensus(lead);
    console.log(`[gov-engine] Found: ${lead.title} (${lead.agency}) ${consensus.rationale}`);
    if (!consensus.approved) {
      console.log(`[gov-engine] skipped ${lead.agency} (score ${consensus.score})`);
      continue;
    }

    const qron = await generateQRON({
      leadId: lead.id,
      entity: ACTIVE_ENTITY.name,
      agency: lead.agency,
    });

    const proposal = [
      `Subject: GovChain.us — Instant Verification Pilot for ${lead.agency}`,
      ``,
      `Hi ${lead.contact},`,
      ``,
      `GovChain (powered by AuthiChain) delivers:`,
      `  • Cryptographic verification and provenance APIs (no unverified certs claimed)`,
      `  • Live SAM.gov data (Opportunities + Contract Awards v1 / FPDS replacement)`,
      `  • Sole proprietor DBA Zachary Kietzman (UEI R34XKWRJY9A5 · CAGE 1PUJ6)`,
      `  • Transparent pilot NFT from active signer ${ACTIVE_ENTITY.wallet}`,
      ``,
      `One-click pilot: https://govchain.us/verify?id=GC-PILOT-${Date.now()}`,
      `Saving lives globally. Securing U.S. government supply chains.`,
      `— Zachary Kietzman, Founder (@Undone0603)`,
    ].join('\n');

    await sendOutreach(lead, proposal, qron);

    await mintPilotNFT({
      leadId: lead.id,
      agency: lead.agency,
      qronSignature: qron.signature,
      consensusScore: consensus.score,
    });

    processed++;
    console.log(
      `Processed ${lead.agency} — consensus ${consensus.score}, qron ${qron.signature}`
    );
  }

  console.log(
    `${processed}/${allLeads.length} federal leads processed (DRY_RUN=${DRY_RUN}, signer=${ACTIVE_ENTITY.wallet})`
  );
  return { total: allLeads.length, processed, dryRun: DRY_RUN };
}

export async function startGovernmentEngine() {
  const result = await runAdvancedGovernmentLeadGen();
  console.log(`GovChain engine run complete (DRY_RUN=${DRY_RUN})`);
  return result;
}
