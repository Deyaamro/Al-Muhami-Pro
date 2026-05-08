import fetch from "node-fetch";
import { runInvestigatorAgent } from "./agents/investigatorAgent";
import { runAdvocateAgent } from "./agents/advocateAgent";
import { runReviewerAgent } from "./agents/reviewerAgent";
import { runJudgeAgent } from "./agents/judgeAgent";
import { AgentProgressEvent, AdvocateDraft, InvestigatorResult, RetrievalSource, ReviewerResult } from "./agents/agentContracts";

const DEEPSEEK_API_URL = "https://api.deepseek.com/v1/chat/completions";

type Role = "worker_agent" | "employer_agent" | "neutral";

type PipelineInput = {
  fullText: string;
  eofTail: string;
  userRequest: string;
  clientRole: Role;
  retrieveLegalSources: (query: string) => Promise<RetrievalSource[]>;
  onProgress?: (event: AgentProgressEvent) => void;
};

export type PipelineOutput = {
  response: string;
  retrievalSources: RetrievalSource[];
  reviewRounds: number;
  rejectionCount: number;
  groundingViolations: number;
  finalRiskFlags: string[];
};

async function invokeJson(prompt: string, apiKey: string): Promise<unknown> {
  const res = await fetch(DEEPSEEK_API_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model: "deepseek-chat",
      messages: [{ role: "user", content: prompt }],
      temperature: 0,
      max_tokens: 2600,
      stream: false,
    }),
  });
  if (!res.ok) throw new Error(`deepseek-json-failed:${res.status}`);
  const data: any = await res.json();
  const raw = data?.choices?.[0]?.message?.content || "{}";
  const m = raw.match(/\{[\s\S]*\}/);
  return m ? JSON.parse(m[0]) : {};
}

async function invokeText(prompt: string, apiKey: string): Promise<string> {
  const res = await fetch(DEEPSEEK_API_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model: "deepseek-chat",
      messages: [{ role: "user", content: prompt }],
      temperature: 0.2,
      max_tokens: 5000,
      stream: false,
    }),
  });
  if (!res.ok) throw new Error(`deepseek-text-failed:${res.status}`);
  const data: any = await res.json();
  return data?.choices?.[0]?.message?.content || "";
}

export async function runMultiAgentPipeline(input: PipelineInput): Promise<PipelineOutput> {
  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) throw new Error("DEEPSEEK_API_KEY is not configured");

  input.onProgress?.({ type: "investigator_started" });
  const investigator: InvestigatorResult = await runInvestigatorAgent({
    fullText: input.fullText,
    eofTail: input.eofTail,
    invokeJson: (p) => invokeJson(p, apiKey),
  });
  input.onProgress?.({
    type: "investigator_done",
    confidence: investigator.confidenceScore,
    warnings: investigator.warnings.length,
  });

  const retrievalQuery = [
    input.userRequest,
    investigator.finalVerdictText,
    investigator.disputeIssues.join(" "),
    investigator.moneyItems.map(m => m.value).join(" "),
  ].filter(Boolean).join("\n");
  const retrievalSources = await input.retrieveLegalSources(retrievalQuery);

  let bestDraft: AdvocateDraft = { strategySummary: "", defenses: [], openRisks: [] };
  let bestReview: ReviewerResult = {
    approved: false,
    issues: [],
    rewriteInstructions: [],
    groundingViolations: 0,
    numericMismatches: 0,
    citationMismatches: 0,
  };
  let rejectionCount = 0;
  const maxRounds = 3;
  const allRisks = new Set<string>();

  for (let round = 1; round <= maxRounds; round++) {
    input.onProgress?.({ type: "advocate_round_started", round });
    const draft = await runAdvocateAgent({
      investigator,
      clientRole: input.clientRole,
      retrievedSources: retrievalSources,
      reviewerFeedback: bestReview.rewriteInstructions,
      invokeJson: (p) => invokeJson(p, apiKey),
    });
    input.onProgress?.({ type: "advocate_round_done", round, defenses: draft.defenses.length });

    const review = runReviewerAgent({
      draft,
      investigator,
      retrievedSources: retrievalSources,
      clientRole: input.clientRole,
    });
    bestDraft = draft;
    bestReview = review;
    review.issues.forEach(i => allRisks.add(i.message));
    if (review.approved) {
      input.onProgress?.({ type: "reviewer_approve", round, issues: review.issues.length });
      break;
    }
    rejectionCount += 1;
    input.onProgress?.({ type: "reviewer_reject", round, issues: review.issues.length });
  }

  input.onProgress?.({ type: "judge_started" });
  const judged = await runJudgeAgent({
    investigator,
    approvedDraft: bestDraft,
    reviewer: bestReview,
    userRequest: input.userRequest,
    invokeText: (p) => invokeText(p, apiKey),
  });
  input.onProgress?.({ type: "judge_done", chars: judged.finalDraft.length });

  return {
    response: judged.finalDraft,
    retrievalSources,
    reviewRounds: maxRounds,
    rejectionCount,
    groundingViolations: bestReview.groundingViolations,
    finalRiskFlags: Array.from(allRisks).slice(0, 8).concat(judged.finalRiskFlags || []),
  };
}
