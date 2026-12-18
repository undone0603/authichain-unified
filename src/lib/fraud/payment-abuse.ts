/**
 * Explainable payment-abuse scoring.
 *
 * This is a pure policy core. It does not read Stripe, persist identifiers,
 * create charges, or enforce checkout decisions. A caller must supply
 * privacy-safe, server-derived rolling-window aggregates.
 *
 * Thresholds are conservative starting points for offline evaluation only.
 * They must be backtested against the merchant's own legitimate traffic
 * before any automated enforcement is enabled.
 */

export type PaymentAbuseAction =
  | "allow"
  | "challenge"
  | "cooldown"
  | "manual_review"
  | "block_attempt";

export interface PaymentAbuseSignals {
  /** Counts over the previous 10 minutes unless otherwise stated. */
  attemptsPerIp1m?: number;
  attemptsPerIp10m?: number;
  attemptsPerPaymentIntent10m?: number;
  distinctCardsPerIp10m?: number;
  distinctCardsPerEmail10m?: number;
  distinctCardsPerPaymentIntent10m?: number;
  distinctEmailsPerCard24h?: number;
  attemptsPerCustomer10m?: number;
  distinctCardsPerCustomer10m?: number;
  distinctPaymentIntentsPerCard24h?: number;
  distinctCustomersPerCard24h?: number;
  distinctBuyersPerCard24h?: number;
  highRiskRadarBlocks10m?: number;
  issuerDeclines10m?: number;
  doNotRetryIssuerDeclines10m?: number;
  /** Derived from verified server telemetry, never from client assertions. */
  automatedClientSuspected?: boolean;
  disposableEmailDomain?: boolean;
  cvcCheck?: "pass" | "fail" | "unavailable" | "unchecked";
  postalCodeCheck?: "pass" | "fail" | "unavailable" | "unchecked";
  billingCountryMismatch?: boolean;
}

export interface PaymentAbuseReason {
  code: string;
  points: number;
  evidence: string;
}

export interface PaymentAbuseAssessment {
  score: number;
  action: PaymentAbuseAction;
  hardStop: boolean;
  reasons: PaymentAbuseReason[];
}

function count(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
}

/**
 * Produce a deterministic 0-100 risk score and a proposed action.
 * A single weak signal (e.g. disposable email or country mismatch) cannot
 * block a payment. The explicit hard stops are narrow payment-attempt controls,
 * not permanent customer/account bans.
 */
export function assessPaymentAbuse(
  signals: PaymentAbuseSignals
): PaymentAbuseAssessment {
  const reasons: PaymentAbuseReason[] = [];
  let rawScore = 0;

  const add = (code: string, points: number, evidence: string) => {
    if (points <= 0) return;
    rawScore += points;
    reasons.push({ code, points, evidence });
  };

  const cardsPerIntent = count(
    signals.distinctCardsPerPaymentIntent10m
  );
  const cardsPerIp = count(signals.distinctCardsPerIp10m);
  const cardsPerEmail = count(signals.distinctCardsPerEmail10m);
  const emailsPerCard = count(signals.distinctEmailsPerCard24h);
  const attemptsPerCustomer = count(signals.attemptsPerCustomer10m);
  const cardsPerCustomer = count(signals.distinctCardsPerCustomer10m);
  const intentsPerCard = count(signals.distinctPaymentIntentsPerCard24h);
  const customersPerCard = count(signals.distinctCustomersPerCard24h);
  const buyersPerCard = count(signals.distinctBuyersPerCard24h);
  const attemptsPerIp1m = count(signals.attemptsPerIp1m);
  const attemptsPerIp10m = count(signals.attemptsPerIp10m);
  const attemptsPerIntent = count(
    signals.attemptsPerPaymentIntent10m
  );
  const radarBlocks = count(signals.highRiskRadarBlocks10m);
  const issuerDeclines = count(signals.issuerDeclines10m);
  const doNotRetry = count(signals.doNotRetryIssuerDeclines10m);

  if (cardsPerIntent >= 5) {
    add(
      "payment_intent_card_churn",
      45,
      `${cardsPerIntent} distinct card fingerprints on one PaymentIntent in 10m`
    );
  } else if (cardsPerIntent >= 3) {
    add(
      "payment_intent_card_churn",
      24,
      `${cardsPerIntent} distinct card fingerprints on one PaymentIntent in 10m`
    );
  }

  if (cardsPerIp >= 5) {
    add(
      "ip_card_churn",
      28,
      `${cardsPerIp} distinct card fingerprints from one IP in 10m`
    );
  } else if (cardsPerIp >= 3) {
    add(
      "ip_card_churn",
      15,
      `${cardsPerIp} distinct card fingerprints from one IP in 10m`
    );
  }

  if (cardsPerEmail >= 5) {
    add(
      "email_card_churn",
      20,
      `${cardsPerEmail} distinct card fingerprints for one email in 10m`
    );
  } else if (cardsPerEmail >= 3) {
    add(
      "email_card_churn",
      12,
      `${cardsPerEmail} distinct card fingerprints for one email in 10m`
    );
  }

  if (emailsPerCard >= 3) {
    add(
      "card_identity_spread",
      25,
      `One card fingerprint appeared with ${emailsPerCard} emails in 24h`
    );
  }

  if (cardsPerCustomer >= 5) {
    add(
      "customer_card_churn",
      24,
      `${cardsPerCustomer} distinct card fingerprints used by one customer in 10m`
    );
  } else if (cardsPerCustomer >= 3) {
    add(
      "customer_card_churn",
      14,
      `${cardsPerCustomer} distinct card fingerprints used by one customer in 10m`
    );
  }

  if (intentsPerCard >= 5) {
    add(
      "card_payment_intent_spread",
      26,
      `One card fingerprint appeared on ${intentsPerCard} PaymentIntents in 24h`
    );
  } else if (intentsPerCard >= 3) {
    add(
      "card_payment_intent_spread",
      16,
      `One card fingerprint appeared on ${intentsPerCard} PaymentIntents in 24h`
    );
  }

  if (customersPerCard >= 5) {
    add(
      "card_customer_spread",
      28,
      `One card fingerprint appeared with ${customersPerCard} Stripe customers in 24h`
    );
  } else if (customersPerCard >= 3) {
    add(
      "card_customer_spread",
      18,
      `One card fingerprint appeared with ${customersPerCard} Stripe customers in 24h`
    );
  }

  if (buyersPerCard >= 5) {
    add(
      "card_buyer_spread",
      24,
      `One card fingerprint appeared with ${buyersPerCard} buyer identities in 24h`
    );
  } else if (buyersPerCard >= 3) {
    add(
      "card_buyer_spread",
      15,
      `One card fingerprint appeared with ${buyersPerCard} buyer identities in 24h`
    );
  }

  if (attemptsPerCustomer >= 12) {
    add(
      "customer_attempt_velocity",
      18,
      `${attemptsPerCustomer} payment attempts for one customer in 10m`
    );
  } else if (attemptsPerCustomer >= 8) {
    add(
      "customer_attempt_velocity",
      10,
      `${attemptsPerCustomer} payment attempts for one customer in 10m`
    );
  }

  if (attemptsPerIp1m >= 12) {
    add(
      "ip_velocity_1m",
      20,
      `${attemptsPerIp1m} payment attempts from one IP in 1m`
    );
  } else if (attemptsPerIp1m >= 8) {
    add(
      "ip_velocity_1m",
      10,
      `${attemptsPerIp1m} payment attempts from one IP in 1m`
    );
  } else if (attemptsPerIp10m >= 20) {
    add(
      "ip_velocity_10m",
      12,
      `${attemptsPerIp10m} payment attempts from one IP in 10m`
    );
  }

  if (attemptsPerIntent >= 8) {
    add(
      "payment_intent_retry_velocity",
      20,
      `${attemptsPerIntent} confirmations against one PaymentIntent in 10m`
    );
  } else if (attemptsPerIntent >= 5) {
    add(
      "payment_intent_retry_velocity",
      10,
      `${attemptsPerIntent} confirmations against one PaymentIntent in 10m`
    );
  }

  if (radarBlocks >= 3) {
    add(
      "radar_high_risk_burst",
      25,
      `${radarBlocks} Stripe high-risk blocks in 10m`
    );
  } else if (radarBlocks >= 1) {
    add(
      "radar_high_risk_burst",
      12,
      `${radarBlocks} Stripe high-risk block(s) in 10m`
    );
  }

  if (doNotRetry >= 1) {
    add(
      "issuer_do_not_retry",
      35,
      `${doNotRetry} issuer decline(s) explicitly advising not to retry`
    );
  } else if (issuerDeclines >= 4) {
    add(
      "issuer_decline_burst",
      16,
      `${issuerDeclines} issuer declines in 10m`
    );
  } else if (issuerDeclines >= 2) {
    add(
      "issuer_decline_burst",
      8,
      `${issuerDeclines} issuer declines in 10m`
    );
  }

  if (signals.cvcCheck === "fail") {
    add("cvc_check_failed", 18, "Card CVC verification failed");
  }
  if (signals.postalCodeCheck === "fail") {
    add("postal_check_failed", 8, "Postal-code verification failed");
  }
  if (signals.automatedClientSuspected) {
    add(
      "automated_client_suspected",
      10,
      "Server-side telemetry indicates automated checkout behavior"
    );
  }
  if (signals.disposableEmailDomain) {
    add(
      "disposable_email_domain",
      4,
      "Email domain is on a maintained disposable-domain list"
    );
  }
  if (signals.billingCountryMismatch) {
    add(
      "billing_country_mismatch",
      4,
      "Billing country differs from the trusted request-country signal"
    );
  }

  const hardStop =
    cardsPerIntent >= 5 ||
    radarBlocks >= 3 ||
    doNotRetry >= 1;

  const score = Math.min(100, rawScore);
  let action: PaymentAbuseAction = "allow";

  if (hardStop) {
    action = "block_attempt";
  } else if (score >= 65) {
    action = "manual_review";
  } else if (score >= 45) {
    action = "cooldown";
  } else if (score >= 25) {
    action = "challenge";
  }

  return { score, action, hardStop, reasons };
}
