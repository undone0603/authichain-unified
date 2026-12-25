export interface BuyingContact {
  type: string;
  role: string;
  company: string | null;
  email: string | null;
  sourceUrl: string | null;
}
export interface VerifiedPrivateBuyerContact extends BuyingContact {
  type: "verified_private_company_contact";
  role: "prime_procurement" | "prime_operations" | "subcontract_manager" | "supplier_manager" | "private_buyer";
  company: string;
  email: string;
  sourceUrl: string;
}
export interface BuyingEventEvaluation {
  fit_score: number;
  recommended_action: "pursue" | "monitor" | "skip";
  event_class: string;
  contact: BuyingContact;
  points: Record<string, number>;
  matched_terms: { itad: string[]; evidence: string[]; subcontract: string[]; records_work: string[] };
  hard_stops: string[];
  source_url: string | null;
  source_age_days: number | null;
  reasoning: string;
  key_requirements: string[];
  human_review_required: boolean;
}
export function classifyBuyingContact(opportunity: Record<string, any>): BuyingContact;
export function evaluateBuyingEvent(opportunity: Record<string, any>, options?: { now?: Date | string | number }): BuyingEventEvaluation;
export function isVerifiedPrivateBuyerContact(contact: BuyingContact): contact is VerifiedPrivateBuyerContact;
