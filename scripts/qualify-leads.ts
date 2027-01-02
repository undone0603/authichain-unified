// Converts event-level pursue candidates into private-company buyer leads.
// SAM.gov points of contact are agency contacts, not private subcontract buyers;
// they are intentionally excluded from the CRM lead funnel.
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { normalizeContactEmail } from './lib/contact-email.ts';
import {
  classifyBuyingContact,
  isVerifiedPrivateBuyerContact,
} from './lib/gov-buying-event.mjs';

// Fail closed: unset / empty DRY_RUN is dry-run. Live writes only when false.
const isDryRun = process.env.DRY_RUN !== 'false';
const FIT_THRESHOLD = 80;

export async function qualifyLeads(): Promise<{
  qualified: number;
  failed: number;
  skippedUnverifiedBuyerContact: number;
  total: number;
}> {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required');
  }

  const supabase = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY
  );

  const { data: opportunities, error } = await supabase
    .from('gov_opportunities')
    .select('*')
    .in('status', ['scored', 'proposal_drafted'])
    .eq('recommended_action', 'pursue')
    .is('qualified_at', null)
    .gte('fit_score', FIT_THRESHOLD)
    .order('fit_score', { ascending: false })
    .limit(20);

  if (error) throw error;
  if (!opportunities?.length) {
    console.log('No event-qualified opportunities to convert into private-buyer leads.');
    return { qualified: 0, failed: 0, skippedUnverifiedBuyerContact: 0, total: 0 };
  }

  let qualified = 0;
  let failed = 0;
  let skippedUnverifiedBuyerContact = 0;

  for (const opportunity of opportunities) {
    try {
      const contact = classifyBuyingContact(opportunity);
      if (!isVerifiedPrivateBuyerContact(contact)) {
        skippedUnverifiedBuyerContact++;
        console.log(
          `Not creating lead for ${opportunity.notice_id}: contact=${contact.type}; SAM.gov agency POCs and unverified addresses are not private buyers.`
        );
        continue;
      }

      const contactEmail = normalizeContactEmail(contact.email);
      if (!contactEmail) {
        skippedUnverifiedBuyerContact++;
        console.log(`Not creating lead for ${opportunity.notice_id}: verified contact email failed normalization.`);
        continue;
      }

      const requirements = Array.isArray(opportunity.key_requirements)
        ? opportunity.key_requirements.filter((item: unknown): item is string => typeof item === 'string')
        : [];
      const subcontractEvidence = requirements.filter((item: string) => /subcontract|teaming partner/i.test(item));
      const leadScoreDetail = {
        event_fit: {
          score: opportunity.fit_score,
          rationale: opportunity.ai_reasoning || 'Event-specific ITAD documentary fit score; verify against the primary notice.',
        },
        private_buyer_contact: {
          verified: true,
          company: contact.company,
          role: contact.role,
          source_url: contact.sourceUrl,
        },
        subcontract_route: {
          evidenced: subcontractEvidence.length > 0,
          references: subcontractEvidence,
        },
        budget_alignment: {
          status: 'unconfirmed',
          rationale: 'Public notice / contact evidence does not establish a buyer-approved subcontract budget; confirm directly.',
        },
      };

      if (!isDryRun) {
        const { error: insertError } = await supabase.from('leads').upsert(
          {
            email: contactEmail,
            name: contact.company,
            company: contact.company,
            source: 'gov_engine',
            score: opportunity.fit_score,
            leadScore: opportunity.fit_score,
            status: 'qualified',
            industry: opportunity.naics_code || 'ITAD / government subcontract',
            metadata: {
              opportunity_id: opportunity.notice_id,
              fit_score: opportunity.fit_score,
              key_requirements: requirements,
              ai_reasoning: opportunity.ai_reasoning,
              lead_score_detail: leadScoreDetail,
              govchain_url: opportunity.govchain_detail_url,
              sam_url: opportunity.sam_url,
              deadline: opportunity.deadline,
              contact_type: 'private_company_buyer',
              contact_role: contact.role,
              contact_company: contact.company,
              contact_source_url: contact.sourceUrl,
              verification_source: 'official_company_source',
              provenance: 'official_company_source',
              provenanceNote: 'qualify-leads: separately verified public company contact; not SAM.gov POC',
            },
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
          { onConflict: 'email' }
        );

        if (insertError) throw insertError;

        const { error: updateError } = await supabase
          .from('gov_opportunities')
          .update({ qualified_at: new Date().toISOString() })
          .eq('notice_id', opportunity.notice_id);

        if (updateError) throw updateError;
      }

      qualified++;
      console.log(
        `${isDryRun ? '[DRY RUN] ' : ''}Qualified private buyer: ${contact.company} (${contact.role}) for ${opportunity.notice_id}.`
      );
    } catch (error) {
      failed++;
      const message = error instanceof Error ? error.message : String(error);
      console.error(`Failed ${opportunity.notice_id}: ${message.slice(0, 300)}`);
    }
  }

  return { qualified, failed, skippedUnverifiedBuyerContact, total: opportunities.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await qualifyLeads();
  console.log(
    `Private buyer qualification complete: ${result.qualified} qualified, ${result.skippedUnverifiedBuyerContact} unverified / agency contacts skipped, ${result.failed} errors, ${result.total} reviewed${isDryRun ? ' (dry run; no database writes)' : ''}.`
  );
  if (result.total > 0 && result.failed === result.total) process.exitCode = 1;
}
