import { AdvocateDraft, InvestigatorResult, RetrievalSource, ReviewerResult, ReviewerResultSchema } from "./agentContracts";

const ARTICLE_REF = /(?:المادة|مادة)\s*\(?\s*\d+\s*\)?/i;
const RULING_REF = /(?:قرار|الحكم)\s*(?:رقم)?\s*[:\-]?\s*(\d{1,6}\/\d{1,6}|\d{1,6})/i;

function hasMatchingMoneyEvidence(defenseText: string, investigator: InvestigatorResult): boolean {
  const numbersInDefense = defenseText.match(/\d[\d,\.]*/g) || [];
  if (!numbersInDefense.length) return true;
  const known = new Set(investigator.moneyItems.map(m => m.value).filter(Boolean));
  return numbersInDefense.every(n => known.has(n) || n.length < 3);
}

function hasCitationSourceMatch(ref: string, sources: RetrievalSource[]): boolean {
  if (!ref.trim()) return false;
  return sources.some(s => `${s.filename}\n${s.text}`.includes(ref));
}

export function runReviewerAgent(params: {
  draft: AdvocateDraft;
  investigator: InvestigatorResult;
  retrievedSources: RetrievalSource[];
  clientRole: "worker_agent" | "employer_agent" | "neutral";
}): ReviewerResult {
  const issues: ReviewerResult["issues"] = [];
  let groundingViolations = 0;
  let numericMismatches = 0;
  let citationMismatches = 0;

  if (!params.draft.defenses.length) {
    issues.push({ severity: "high", code: "EMPTY_DRAFT", message: "لا توجد دفوع قانونية في المسودة.", relatedDefenseTitle: "" });
  }

  for (const defense of params.draft.defenses) {
    const joined = `${defense.fact}\n${defense.legalRule}\n${defense.precedent}\n${defense.application}`;
    if (!defense.fact || !defense.legalRule) {
      groundingViolations += 1;
      issues.push({ severity: "high", code: "MISSING_GROUNDING", message: "الدفع يفتقد واقعة أو قاعدة قانونية.", relatedDefenseTitle: defense.title });
    }
    if (!ARTICLE_REF.test(joined) && !RULING_REF.test(joined)) {
      groundingViolations += 1;
      issues.push({ severity: "medium", code: "NO_LEGAL_REF", message: "الدفع بلا مادة أو سابقة واضحة.", relatedDefenseTitle: defense.title });
    }
    if (!hasMatchingMoneyEvidence(joined, params.investigator)) {
      numericMismatches += 1;
      issues.push({ severity: "high", code: "NUMERIC_MISMATCH", message: "يوجد مبلغ لا يتطابق مع حقائق Investigator.", relatedDefenseTitle: defense.title });
    }
    for (const c of defense.citations || []) {
      if (!c.reference || !hasCitationSourceMatch(c.reference, params.retrievedSources)) {
        citationMismatches += 1;
        issues.push({ severity: "medium", code: "CITATION_NOT_FOUND", message: "مرجع قانوني غير موجود في المصادر المسترجعة.", relatedDefenseTitle: defense.title });
      }
    }
  }

  const highCount = issues.filter(i => i.severity === "high").length;
  const approved = highCount === 0;
  const rewriteInstructions = issues.slice(0, 8).map(i => `${i.code}: ${i.message}${i.relatedDefenseTitle ? ` [${i.relatedDefenseTitle}]` : ""}`);

  return ReviewerResultSchema.parse({
    approved,
    issues,
    rewriteInstructions,
    groundingViolations,
    numericMismatches,
    citationMismatches,
  });
}
