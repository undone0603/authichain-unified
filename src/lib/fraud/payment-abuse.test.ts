import { describe, expect, it } from "vitest";
import { assessPaymentAbuse } from "./payment-abuse";

describe("assessPaymentAbuse", () => {
  it("allows a normal first payment with no adverse signals", () => {
    expect(assessPaymentAbuse({})).toEqual({
      score: 0,
      action: "allow",
      hardStop: false,
      reasons: [],
    });
  });

  it("does not block one issuer decline", () => {
    const result = assessPaymentAbuse({ issuerDeclines10m: 1 });
    expect(result.action).toBe("allow");
    expect(result.hardStop).toBe(false);
  });

  it("does not block a buyer solely for a disposable email domain", () => {
    const result = assessPaymentAbuse({ disposableEmailDomain: true });
    expect(result.score).toBe(4);
    expect(result.action).toBe("allow");
  });

  it("does not block a buyer solely for a billing-country mismatch", () => {
    const result = assessPaymentAbuse({ billingCountryMismatch: true });
    expect(result.score).toBe(4);
    expect(result.action).toBe("allow");
  });

  it("challenges moderate card churn across an IP", () => {
    const result = assessPaymentAbuse({
      distinctCardsPerIp10m: 3,
      attemptsPerIp1m: 8,
    });
    expect(result.score).toBe(25);
    expect(result.action).toBe("challenge");
  });

  it("challenges repeated attempts against one PaymentIntent", () => {
    const result = assessPaymentAbuse({
      attemptsPerPaymentIntent10m: 8,
      issuerDeclines10m: 2,
    });
    expect(result.score).toBe(28);
    expect(result.action).toBe("challenge");
  });

  it("blocks the current incident's card-churn shape at attempt level", () => {
    const result = assessPaymentAbuse({
      attemptsPerPaymentIntent10m: 10,
      distinctCardsPerPaymentIntent10m: 10,
      highRiskRadarBlocks10m: 9,
    });
    expect(result.score).toBe(90);
    expect(result.action).toBe("block_attempt");
    expect(result.hardStop).toBe(true);
    expect(result.reasons.map((reason) => reason.code)).toEqual(
      expect.arrayContaining([
        "payment_intent_card_churn",
        "payment_intent_retry_velocity",
        "radar_high_risk_burst",
      ])
    );
  });

  it("honors an issuer do-not-retry instruction without retrying the card", () => {
    const result = assessPaymentAbuse({
      doNotRetryIssuerDeclines10m: 1,
    });
    expect(result.action).toBe("block_attempt");
    expect(result.hardStop).toBe(true);
    expect(result.reasons[0]?.code).toBe("issuer_do_not_retry");
  });

  it("detects card reuse spread across customers and PaymentIntents without auto-blocking", () => {
    const result = assessPaymentAbuse({
      attemptsPerCustomer10m: 12,
      distinctCardsPerCustomer10m: 5,
      distinctPaymentIntentsPerCard24h: 5,
      distinctCustomersPerCard24h: 5,
    });
    expect(result.score).toBe(96);
    expect(result.action).toBe("manual_review");
    expect(result.hardStop).toBe(false);
    expect(result.reasons.map((reason) => reason.code)).toEqual(
      expect.arrayContaining([
        "customer_card_churn",
        "card_payment_intent_spread",
        "card_customer_spread",
        "customer_attempt_velocity",
      ])
    );
  });

  it("uses manual review for high cumulative risk without a hard stop", () => {
    const result = assessPaymentAbuse({
      distinctCardsPerIp10m: 5,
      distinctCardsPerEmail10m: 5,
      attemptsPerIp1m: 12,
    });
    expect(result.score).toBe(68);
    expect(result.action).toBe("manual_review");
    expect(result.hardStop).toBe(false);
  });

  it("caps the score at 100", () => {
    const result = assessPaymentAbuse({
      distinctCardsPerPaymentIntent10m: 99,
      distinctCardsPerIp10m: 99,
      distinctCardsPerEmail10m: 99,
      distinctEmailsPerCard24h: 99,
      attemptsPerIp1m: 99,
      attemptsPerPaymentIntent10m: 99,
      highRiskRadarBlocks10m: 99,
      doNotRetryIssuerDeclines10m: 99,
      automatedClientSuspected: true,
      disposableEmailDomain: true,
      cvcCheck: "fail",
      postalCodeCheck: "fail",
      billingCountryMismatch: true,
    });
    expect(result.score).toBe(100);
    expect(result.action).toBe("block_attempt");
  });

  it("treats missing, negative, or non-finite counters as zero", () => {
    const result = assessPaymentAbuse({
      attemptsPerIp1m: -10,
      distinctCardsPerIp10m: Number.NaN,
      issuerDeclines10m: Number.POSITIVE_INFINITY,
    });
    expect(result.score).toBe(0);
    expect(result.action).toBe("allow");
  });
});
