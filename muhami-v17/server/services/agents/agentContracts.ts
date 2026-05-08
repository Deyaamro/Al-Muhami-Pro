import { z } from "zod";

export const FactTraceSchema = z.object({
  field: z.string(),
  value: z.string(),
  evidenceQuote: z.string(),
  sourceHint: z.string().optional(),
  verified: z.boolean().default(true),
});

export const MoneyItemSchema = z.object({
  value: z.string(),
  currency: z.string().default("شيكل"),
  role: z.enum(["claimed", "awarded", "rejected", "other"]).default("other"),
  evidenceQuote: z.string(),
  verified: z.boolean().default(true),
});

export const InvestigatorResultSchema = z.object({
  finalVerdictText: z.string().default(""),
  judgmentDate: z.string().default(""),
  court: z.string().default(""),
  caseNumber: z.string().default(""),
  partyNames: z.array(z.string()).default([]),
  moneyItems: z.array(MoneyItemSchema).default([]),
  disputeIssues: z.array(z.string()).default([]),
  confidenceScore: z.number().min(0).max(1).default(0),
  trace: z.array(FactTraceSchema).default([]),
  warnings: z.array(z.string()).default([]),
});

export const CitationSchema = z.object({
  type: z.enum(["article", "ruling", "book", "other"]).default("other"),
  reference: z.string(),
  quoteSnippet: z.string(),
  sourceName: z.string().default(""),
});

export const DefenseItemSchema = z.object({
  title: z.string(),
  fact: z.string(),
  legalRule: z.string(),
  precedent: z.string().default(""),
  application: z.string(),
  requestedRelief: z.string(),
  citations: z.array(CitationSchema).default([]),
});

export const AdvocateDraftSchema = z.object({
  strategySummary: z.string().default(""),
  defenses: z.array(DefenseItemSchema).default([]),
  openRisks: z.array(z.string()).default([]),
});

export const ReviewerIssueSchema = z.object({
  severity: z.enum(["high", "medium", "low"]).default("medium"),
  code: z.string(),
  message: z.string(),
  relatedDefenseTitle: z.string().default(""),
});

export const ReviewerResultSchema = z.object({
  approved: z.boolean().default(false),
  issues: z.array(ReviewerIssueSchema).default([]),
  rewriteInstructions: z.array(z.string()).default([]),
  groundingViolations: z.number().int().min(0).default(0),
  numericMismatches: z.number().int().min(0).default(0),
  citationMismatches: z.number().int().min(0).default(0),
});

export const JudgeResultSchema = z.object({
  finalDraft: z.string().default(""),
  finalRiskFlags: z.array(z.string()).default([]),
});

export type InvestigatorResult = z.infer<typeof InvestigatorResultSchema>;
export type AdvocateDraft = z.infer<typeof AdvocateDraftSchema>;
export type ReviewerResult = z.infer<typeof ReviewerResultSchema>;
export type JudgeResult = z.infer<typeof JudgeResultSchema>;

export type RetrievalSource = {
  text: string;
  filename: string;
  category: string;
  articleNumber?: string;
  caseType?: string;
  score: number;
};

export type AgentProgressEvent =
  | { type: "investigator_started" }
  | { type: "investigator_done"; confidence: number; warnings: number }
  | { type: "advocate_round_started"; round: number }
  | { type: "advocate_round_done"; round: number; defenses: number }
  | { type: "reviewer_reject"; round: number; issues: number }
  | { type: "reviewer_approve"; round: number; issues: number }
  | { type: "judge_started" }
  | { type: "judge_done"; chars: number };
