// Deterministic, event-specific GovChain scoring for the records-only ITAD QA offer.
// No model calls, outbound messages, proposals, or chain operations occur here.
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { evaluateBuyingEvent } from './lib/gov-buying-event.mjs';

const isDryRun = process.env.DRY_RUN !== 'false';
const GOVCHAIN = process.env.GOVCHAIN_URL ?? 'https://govchain.us';

export async function scoreOpportunities(): Promise<{
  scored: number;
  skipped: number;
  failed: number;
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
    .eq('status', 'new')
    .order('deadline', { ascending: true, nullsFirst: false })
    .limit(50);

  if (error) throw error;
  if (!opportunities?.length) {
    console.log('No new procurement events to score.');
    return { scored: 0, skipped: 0, failed: 0, total: 0 };
  }

  let scored = 0;
  let skipped = 0;
  let failed = 0;

  for (const opportunity of opportunities) {
    try {
      const evaluation = evaluateBuyingEvent(opportunity);
      const newStatus = evaluation.recommended_action === 'skip' ? 'skipped' : 'scored';

      if (!isDryRun) {
        const { error: updateError } = await supabase
          .from('gov_opportunities')
          .update({
            fit_score: evaluation.fit_score,
            ai_reasoning: evaluation.reasoning,
            key_requirements: evaluation.key_requirements,
            recommended_action: evaluation.recommended_action,
            status: newStatus,
            scored_at: new Date().toISOString(),
            govchain_detail_url: `${GOVCHAIN}/opportunities/${encodeURIComponent(opportunity.notice_id)}`,
          })
          .eq('notice_id', opportunity.notice_id);

        if (updateError) throw updateError;
      }

      if (evaluation.recommended_action === 'skip') skipped++;
      else scored++;

      console.log(
        `[${evaluation.fit_score}/100] ${opportunity.notice_id} ${String(opportunity.title ?? '').slice(0, 72)} → ${evaluation.recommended_action}${isDryRun ? ' (dry run)' : ' (written)'}; contact=${evaluation.contact.type}; hard_stops=${evaluation.hard_stops.join(',') || 'none'}`
      );
    } catch (error) {
      failed++;
      const message = error instanceof Error ? error.message : String(error);
      console.error(`Failed ${opportunity.notice_id}: ${message.slice(0, 500)}`);
    }
  }

  return { scored, skipped, failed, total: opportunities.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await scoreOpportunities();
  console.log(
    `GovChain event scoring complete: ${result.scored} monitor/pursue, ${result.skipped} skip, ${result.failed} errors, ${result.total} reviewed${isDryRun ? ' (dry run; no database writes)' : ''}.`
  );
  if (result.total > 0 && result.failed === result.total) process.exitCode = 1;
}
