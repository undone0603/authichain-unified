-- THE HOUSE / THE INTERLUDE v1. No direct personal identifiers or raw reasoning.
CREATE TABLE IF NOT EXISTS house_interlude_challenges (
 challenge_id TEXT PRIMARY KEY, question TEXT NOT NULL, context TEXT NOT NULL,
 closes_at TEXT NOT NULL, resolves_by TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved','void')),
 primary_source_url TEXT NOT NULL, secondary_source_policy TEXT NOT NULL,
 resolution_rules TEXT NOT NULL, resolution_rule_hash TEXT NOT NULL CHECK(length(resolution_rule_hash)=64),
 outcome INTEGER CHECK(outcome IS NULL OR outcome IN (0,1)), resolved_at TEXT,
 resolution_primary_url TEXT, resolution_secondary_url TEXT, resolution_note TEXT,
 resolution_evidence_hash TEXT CHECK(resolution_evidence_hash IS NULL OR length(resolution_evidence_hash)=64),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK((status='resolved' AND outcome IS NOT NULL AND resolved_at IS NOT NULL AND resolution_primary_url IS NOT NULL AND resolution_secondary_url IS NOT NULL AND resolution_evidence_hash IS NOT NULL) OR status<>'resolved')
);
CREATE TABLE IF NOT EXISTS house_interlude_invite_passes (
 pass_id TEXT PRIMARY KEY, primary_token_hash TEXT NOT NULL UNIQUE CHECK(length(primary_token_hash)=64),
 plus_one_token_hash TEXT NOT NULL UNIQUE CHECK(length(plus_one_token_hash)=64), issued_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS house_interlude_participants (
 challenge_id TEXT NOT NULL REFERENCES house_interlude_challenges(challenge_id),
 participant_hash TEXT NOT NULL CHECK(length(participant_hash)=64),
 participant_kind TEXT NOT NULL CHECK(participant_kind IN ('human','agent')),
 invite_pass_id TEXT REFERENCES house_interlude_invite_passes(pass_id),
 invite_slot TEXT CHECK(invite_slot IS NULL OR invite_slot IN ('primary','plus_one')),
 started_at TEXT, submitted_at TEXT, elapsed_seconds INTEGER CHECK(elapsed_seconds IS NULL OR elapsed_seconds>=0),
 probability_bps INTEGER CHECK(probability_bps IS NULL OR (probability_bps BETWEEN 0 AND 10000)),
 rationale_hash TEXT CHECK(rationale_hash IS NULL OR length(rationale_hash)=64),
 submission_hash TEXT UNIQUE CHECK(submission_hash IS NULL OR length(submission_hash)=64),
 PRIMARY KEY(challenge_id,participant_hash),
 CHECK((invite_pass_id IS NULL AND invite_slot IS NULL) OR (invite_pass_id IS NOT NULL AND invite_slot IS NOT NULL)),
 CHECK((submitted_at IS NULL AND probability_bps IS NULL AND submission_hash IS NULL) OR (submitted_at IS NOT NULL AND probability_bps IS NOT NULL AND submission_hash IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS house_interlude_participants_submitted_idx ON house_interlude_participants(challenge_id,submitted_at);
INSERT OR IGNORE INTO house_interlude_challenges (challenge_id,question,context,closes_at,resolves_by,primary_source_url,secondary_source_policy,resolution_rules,resolution_rule_hash) VALUES (
 'fomc-2027-01-27-hold-v1',
 'Will the Federal Open Market Committee leave the federal funds target range unchanged at its January 27, 2027 policy decision?',
 'On December 9, 2026 the Federal Reserve raised the target range to 4.00%-4.25%. The revised 2027 calendar schedules the next policy-setting meeting for January 26-27, with the decision expected on the second day. The calendar remains tentative until confirmed by the Committee.',
 '2027-01-27T18:59:00.000Z','2027-01-30T23:59:00.000Z',
 'https://www.federalreserve.gov/newsevents/pressreleases/monetary20261209a.htm',
 'A separate report from Reuters, Associated Press, or Bloomberg published after the decision must independently confirm the announced target range. A second Fed document alone does not satisfy the independent secondary-source requirement.',
 'Submissions close at 2027-01-27 13:59 America/New_York, one minute before the scheduled 14:00 release. YES (outcome=1) only if the FOMC statement for the January 26-27, 2027 meeting explicitly maintains the target range at 4.00%-4.25%, unchanged from immediately before the decision. NO (outcome=0) if either bound changes. Primary resolver: official FOMC statement at federalreserve.gov. A separate Reuters, AP, or Bloomberg report must confirm the same range. Conflicts remain pending for human adjudication; agent opinions never resolve outcomes. If no rate-setting decision is published by 2027-01-30 23:59 UTC, mark VOID rather than infer an outcome from the calendar. Scheduled status is not an outcome. Voids are not scored.',
 'de2f134d51e77e6182716408ee5501c47bc14244de17501614ca9d545fec18d9'
);

-- The initial private cohort is exactly 12 passes (24 separately bearer-held seats).
CREATE TRIGGER IF NOT EXISTS house_interlude_limit_invite_passes
BEFORE INSERT ON house_interlude_invite_passes
WHEN (SELECT COUNT(*) FROM house_interlude_invite_passes) >= 12
BEGIN
  SELECT RAISE(ABORT, 'THE HOUSE initial invitation cohort is capped at 12 passes');
END;
