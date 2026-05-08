import { describe, expect, it } from "vitest";
import { runReviewerAgent } from "./reviewerAgent";

describe("runReviewerAgent", () => {
  it("flags missing legal references as medium grounding issue (still approves if no high-severity issues)", () => {
    const result = runReviewerAgent({
      investigator: {
        finalVerdictText: "إلزام المدعى عليه بدفع 5000 شيكل",
        judgmentDate: "2025-01-01",
        court: "محكمة البداية",
        caseNumber: "1/2025",
        partyNames: ["أ", "ب"],
        moneyItems: [{ value: "5000", currency: "شيكل", role: "awarded", evidenceQuote: "5000 شيكل", verified: true }],
        disputeIssues: [],
        confidenceScore: 0.9,
        trace: [],
        warnings: [],
      },
      draft: {
        strategySummary: "summary",
        defenses: [{
          title: "دفع",
          fact: "ثبت دفع 5000 شيكل",
          legalRule: "القانون يوجب ذلك",
          precedent: "",
          application: "ينطبق",
          requestedRelief: "قبول",
          citations: [],
        }],
        openRisks: [],
      },
      retrievedSources: [{ filename: "src", category: "laws", score: 0.8, text: "المادة 100 ..." }],
      clientRole: "worker_agent",
    });
    expect(result.groundingViolations).toBeGreaterThan(0);
    expect(result.issues.some((i) => i.code === "NO_LEGAL_REF")).toBe(true);
    expect(result.approved).toBe(true);
  });

  it("approves draft with matching citations", () => {
    const result = runReviewerAgent({
      investigator: {
        finalVerdictText: "إلزام المدعى عليه بدفع 5000 شيكل",
        judgmentDate: "2025-01-01",
        court: "محكمة البداية",
        caseNumber: "1/2025",
        partyNames: ["أ", "ب"],
        moneyItems: [{ value: "5000", currency: "شيكل", role: "awarded", evidenceQuote: "5000 شيكل", verified: true }],
        disputeIssues: [],
        confidenceScore: 0.9,
        trace: [],
        warnings: [],
      },
      draft: {
        strategySummary: "summary",
        defenses: [{
          title: "دفع",
          fact: "ثبت دفع 5000 شيكل",
          legalRule: "وفق المادة 7 من قانون البينات",
          precedent: "سابقة تطبيقية من النقض",
          application: "ينطبق",
          requestedRelief: "قبول",
          citations: [{
            type: "article",
            reference: "المادة 7",
            quoteSnippet: "المادة 7...",
            sourceName: "قانون البينات",
          }],
        }],
        openRisks: [],
      },
      retrievedSources: [{ filename: "law", category: "laws", score: 0.9, text: "المادة 7 من قانون البينات ..." }],
      clientRole: "worker_agent",
    });
    expect(result.approved).toBe(true);
  });
});
