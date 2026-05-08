import "dotenv/config";
import fs from "fs/promises";
import path from "path";
import { extractTextFromUploadedFile } from "../server/services/fileProcessor";

const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent";

type GoldenCase = {
  id: string;
  ready: boolean;
  filePath: string;
  expectedVerdict: string;
  expectedAmounts?: {
    claimed?: number;
    awarded?: number;
    fees?: number;
    breakdown?: Record<string, number>;
    rejected?: Record<string, string | number>;
  };
  expectedParties?: Record<string, string>;
};

type GoldenFile = {
  _meta?: Record<string, unknown>;
  cases: GoldenCase[];
};

function normalizeArabicDigits(input: string): string {
  const map: Record<string, string> = {
    "٠": "0",
    "١": "1",
    "٢": "2",
    "٣": "3",
    "٤": "4",
    "٥": "5",
    "٦": "6",
    "٧": "7",
    "٨": "8",
    "٩": "9",
  };
  return input.replace(/[٠-٩]/g, (d) => map[d] || d);
}

function normalizeText(input: string): string {
  return normalizeArabicDigits(input || "")
    .replace(/\u0640/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function normalizeNameLike(input: string): string {
  return normalizeText(input)
    .replace(/\b(السيد|السيدة|الأستاذ|المحامي|المحامية)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenize(input: string): string[] {
  return normalizeText(input).split(" ").filter(Boolean);
}

function tokenOverlapScore(a: string, b: string): number {
  const ta = new Set(tokenize(a));
  const tb = new Set(tokenize(b));
  if (!ta.size || !tb.size) return 0;
  let common = 0;
  for (const t of ta) {
    if (tb.has(t)) common += 1;
  }
  return Number((common / ta.size).toFixed(2));
}

function getTailText(text: string, fraction: number = 0.45, maxChars: number = 140000): string {
  const t = (text || "").trim();
  if (!t) return "";
  const from = Math.max(0, t.length - Math.max(1500, Math.floor(t.length * fraction)));
  const tail = t.slice(from);
  return tail.length > maxChars ? tail.slice(-maxChars) : tail;
}

function extractVerdictCandidate(text: string): string {
  const full = (text || "").trim();
  if (!full) return "";

  const marker = "===منطوق الحكم===";
  const markerIdx = full.lastIndexOf(marker);
  if (markerIdx >= 0) {
    const fromMarker = full.slice(markerIdx + marker.length).trim();
    const lines = fromMarker.split("\n").map((x) => x.trim()).filter(Boolean);
    const collected: string[] = [];
    for (const line of lines) {
      if (line.startsWith("===") || /^(رئيس الهيئة|القاضي|الكاتب|أمين السر|صدر|تلي)/i.test(line)) break;
      collected.push(line);
      if (collected.join(" ").length > 2200) break;
    }
    const section = collected.join(" ").trim();
    if (section.length > 40) return section;
  }

  const tail = getTailText(full, 0.5, 160000);
  const lines = tail.split("\n").map((x) => x.trim()).filter(Boolean);
  const verdictStart = /(لهذه الأسباب|لذلك|وعليه|تقرر المحكمة|تقرر|حكمت المحكمة|تأسيساً على ما)/i;
  const verdictEnd = /(القاضي|الكاتب|أمين السر|صدر|وتلي|تاريخ|قابل للطعن|حضورياً|وجاهياً|ختم)/i;
  const windows: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (!verdictStart.test(lines[i])) continue;
    const bucket: string[] = [];
    for (let j = i; j < Math.min(lines.length, i + 30); j += 1) {
      const line = lines[j];
      if (j > i && verdictEnd.test(line)) break;
      bucket.push(line);
      if (bucket.join(" ").length > 2600) break;
    }
    const candidate = bucket.join(" ").trim();
    if (candidate.length > 35) windows.push(candidate);
  }

  if (!windows.length) return lines.slice(-20).join(" ").slice(0, 2500);
  return windows
    .map((w) => {
      let score = w.length;
      if (/(إلزام|الزام|رد الدعوى|قبول|المطالبة|أتعاب محاماة|شيكل|دينار)/i.test(w)) score += 1200;
      if (/(لهذه الأسباب|تأسيساً على ما سبق|لذلك|وعليه|تقرر المحكمة)/i.test(w)) score += 1500;
      return { w, score };
    })
    .sort((a, b) => b.score - a.score)[0].w
    .slice(0, 2500);
}

function normalizeNumberToken(raw: string): number | null {
  const cleaned = normalizeArabicDigits(raw || "").replace(/[,\s]/g, "");
  if (!cleaned) return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n <= 0) return null;
  // Exclude extreme values that are usually IDs/noise.
  if (n > 100000000) return null;
  return n;
}


type StructuredExtraction = {
  verdict: string;
  awardedAmounts: number[];
  parties: string[];
};

type AmountLedgerEntry = {
  value: number;
  currency: string;
  sourceSpan: string;
  lineIndex: number;
  sectionType: "verdict" | "claims" | "reasons" | "witness" | "general";
  speakerRole: "court" | "plaintiff" | "defendant" | "witness" | "unknown";
  semanticRole: "awarded" | "claimed" | "fees" | "salary" | "mentioned";
  confidence: number;
};

type PageManifestEntry = {
  pageIndex: number;
  charCount: number;
  verdictMarkers: number;
  claimsMarkers: number;
  witnessMarkers: number;
  reasonsMarkers: number;
  currencyHits: number;
  verdictKeywordHits: number;
  preview: string;
};

type ManifestQuality = {
  units: number;
  totalChars: number;
  weakUnits: number;
  weakRatio: number;
  verdictSignalUnits: number;
  score: number;
};

type VerdictCandidate = {
  text: string;
  score: number;
  reasons: string[];
  paragraphIndex: number;
  positionRatio: number;
};

type VerdictResolution = {
  finalVerdict: string;
  verdictConfidence: number;
  verdictSpan: string;
  source: "structured" | "candidate" | "fallback";
  candidateCount: number;
};

type PartyRoles = {
  plaintiff: string;
  defendant: string;
  plaintiffLawyer: string;
  defendantLawyer: string;
};

function collectCurrencySnippets(text: string, windowSize: number = 120): string[] {
  const src = normalizeArabicDigits(text || "");
  if (!src.trim()) return [];
  const pattern = /(شيكل|دينار(?:\s*أردني)?|دولار|₪|\$|jd|jod)/gi;
  const snippets: string[] = [];
  for (const m of src.matchAll(pattern)) {
    const idx = m.index || 0;
    const from = Math.max(0, idx - windowSize);
    const to = Math.min(src.length, idx + (m[0]?.length || 0) + windowSize);
    const snippet = src.slice(from, to).replace(/\s+/g, " ").trim();
    if (snippet) snippets.push(snippet);
    if (snippets.length >= 18) break;
  }
  return Array.from(new Set(snippets));
}

function countMatches(text: string, pattern: RegExp): number {
  return Array.from((text || "").matchAll(pattern)).length;
}

function buildPageManifest(extractedText: string): PageManifestEntry[] {
  const normalized = normalizeArabicDigits(extractedText || "");
  const chunks = normalized
    .split(/\n\s*═══ متابعة الملف ═══\s*\n/g)
    .map((x) => x.trim())
    .filter(Boolean);

  const units = chunks.length > 0 ? chunks : [normalized];
  return units.map((unit, idx) => ({
    pageIndex: idx + 1,
    charCount: unit.length,
    verdictMarkers: countMatches(unit, /===منطوق الحكم===/g),
    claimsMarkers: countMatches(unit, /===لائحة الدعوى===/g),
    witnessMarkers: countMatches(unit, /===شهادة الشاهد===/g),
    reasonsMarkers: countMatches(unit, /===تسبيب المحكمة===/g),
    currencyHits: countMatches(unit, /(شيكل|دينار(?:\s*أردني)?|دولار|₪|\$|jd|jod)/gi),
    verdictKeywordHits: countMatches(unit, /(تقرر المحكمة|حكمت المحكمة|إلزام|الزام|رد الدعوى|قبول الاستئناف|لذلك|وعليه)/gi),
    preview: unit.replace(/\s+/g, " ").slice(0, 180),
  }));
}

function extractPartyRoles(extractedText: string, structuredParties: string[] = []): PartyRoles {
  const src = normalizeArabicDigits(extractedText || "");
  const lines = src.split("\n").map((l) => l.trim()).filter(Boolean);
  const joined = lines.join("\n");
  const cleanRoleValue = (raw: string): string => {
    const base = (raw || "")
      .split(/[|]/)[0]
      .split(/(?:هوية\s*رقم|رقم\s*هوية|موضوع الدعوى|تاريخ الحكم|الهيئة الحاكمة|الكاتب)/i)[0]
      .split(/[،,:؛]/)[0]
      .trim();
    const compact = base.replace(/\s+/g, " ").trim();
    if (compact.length < 3 || compact.length > 90) return "";
    if (/(تجد|ترى|تقرر|حكمت|شهادة|لائحة|موضوع الدعوى|المطالبة)/i.test(compact)) return "";
    return compact;
  };
  const pick = (patterns: RegExp[]): string => {
    for (const p of patterns) {
      const m = joined.match(p);
      if (m?.[1]) {
        const cleaned = cleanRoleValue(m[1]);
        if (cleaned) return cleaned;
      }
    }
    return "";
  };

  let plaintiff = pick([/(?:المدعي|المستأنف)\s*[:：]?\s*([^\n،]{4,160})/i]);
  let defendant = pick([/(?:المدعى عليه|الجهة المدعى عليها|المستأنف عليه)\s*[:：]?\s*([^\n،]{4,160})/i]);
  let plaintiffLawyer = pick([/(?:وكيلا?\s*المدعي|وكيل\s*المدعي|وكيلاه)\s*[:：]?\s*([^\n]{4,200})/i]);
  let defendantLawyer = pick([/(?:وكيل\s*المدعى عليه|وكيل\s*الجهة المدعى عليها|وكيل\s*المستأنف عليه)\s*[:：]?\s*([^\n]{4,200})/i]);

  if (!plaintiff && structuredParties[0]) plaintiff = structuredParties[0];
  if (!defendant && structuredParties[1]) defendant = structuredParties[1];
  if (structuredParties.length > 2 && !plaintiffLawyer) plaintiffLawyer = cleanRoleValue(structuredParties[2]);
  if (structuredParties.length > 3 && !defendantLawyer) defendantLawyer = cleanRoleValue(structuredParties[3]);

  return {
    plaintiff: plaintiff.trim(),
    defendant: defendant.trim(),
    plaintiffLawyer: plaintiffLawyer.trim(),
    defendantLawyer: defendantLawyer.trim(),
  };
}

function scorePartyRoles(expected: Record<string, string> | undefined, extracted: PartyRoles): {
  score: number;
  matchedRoles: string[];
} {
  if (!expected) return { score: 1, matchedRoles: [] };
  const keys: Array<keyof PartyRoles> = ["plaintiff", "defendant", "plaintiffLawyer", "defendantLawyer"];
  let hits = 0;
  const matchedRoles: string[] = [];
  const expectedCount = keys.filter((k) => normalizeNameLike(String((expected as any)[k] || ""))).length || 1;

  for (const k of keys) {
    const exp = normalizeNameLike(String((expected as any)[k] || ""));
    if (!exp) continue;
    const got = normalizeNameLike(extracted[k] || "");
    if (got && (got.includes(exp) || exp.includes(got))) {
      hits += 1;
      matchedRoles.push(k);
      continue;
    }
    // strict gate fallback: if role extraction missed but full expected is present globally, count as weak hit
    const globalText = normalizeNameLike([
      extracted.plaintiff,
      extracted.defendant,
      extracted.plaintiffLawyer,
      extracted.defendantLawyer,
    ].join(" "));
    if (exp && globalText.includes(exp)) {
      hits += 0.5;
    }
  }

  return { score: Number((hits / expectedCount).toFixed(2)), matchedRoles };
}

function isWeakManifestUnit(unit: PageManifestEntry): boolean {
  const hasAnySignal =
    unit.verdictMarkers > 0 ||
    unit.claimsMarkers > 0 ||
    unit.witnessMarkers > 0 ||
    unit.reasonsMarkers > 0 ||
    unit.currencyHits > 0 ||
    unit.verdictKeywordHits > 0;
  if (unit.charCount < 220) return true;
  return !hasAnySignal && unit.charCount < 520;
}

function evaluateManifestQuality(manifest: PageManifestEntry[]): ManifestQuality {
  const units = manifest.length;
  const totalChars = manifest.reduce((s, u) => s + u.charCount, 0);
  const weakUnits = manifest.filter(isWeakManifestUnit).length;
  const verdictSignalUnits = manifest.filter((u) => u.verdictMarkers > 0 || u.verdictKeywordHits > 0).length;
  const weakRatio = units ? Number((weakUnits / units).toFixed(2)) : 1;
  // Higher is better.
  const score = Number(
    (
      Math.max(0, totalChars / 1000) +
      verdictSignalUnits * 2.2 +
      (units - weakUnits) * 0.8 -
      weakUnits * 1.5
    ).toFixed(2)
  );
  return { units, totalChars, weakUnits, weakRatio, verdictSignalUnits, score };
}

function buildRetryFilename(original: string): string {
  const parsed = path.parse(original);
  const ext = parsed.ext || ".pdf";
  return `${parsed.name}__quality_retry${ext}`;
}

async function extractStructuredWithGemini(ocrText: string): Promise<StructuredExtraction | null> {
  const key = process.env.GEMINI_API_KEY;
  if (!key || !ocrText.trim()) return null;
  const prompt = `استخرج من النص القضائي التالي JSON فقط (بدون أي شرح):
{
  "verdict": "منطوق الحكم النهائي حرفياً",
  "awardedAmounts": [14000, 200],
  "parties": ["المدعي...", "المدعى عليه...", "وكيل المدعي...", "وكيل المدعى عليه..."]
}

قواعد إلزامية:
1) لا تخترع أي معلومة غير موجودة.
2) awardedAmounts = المبالغ المحكوم بها فقط (ليس كل الأرقام).
3) إذا لم تتأكد من معلومة اتركها فارغة.

النص:
${ocrText.slice(0, 120000)}`;

  try {
    const res = await fetch(`${GEMINI_URL}?key=${key}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0, maxOutputTokens: 1800 },
      }),
    });
    if (!res.ok) return null;
    const data = await res.json() as any;
    const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || "";
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    const parsed = JSON.parse(jsonMatch[0]) as StructuredExtraction;
    return {
      verdict: String(parsed?.verdict || "").trim(),
      awardedAmounts: Array.isArray(parsed?.awardedAmounts)
        ? parsed.awardedAmounts.map((v) => Number(v)).filter((n) => Number.isFinite(n) && n > 0)
        : [],
      parties: Array.isArray(parsed?.parties) ? parsed.parties.map((p) => String(p || "").trim()).filter(Boolean) : [],
    };
  } catch {
    return null;
  }
}

function truncateText(input: string, maxLen: number = 120): string {
  const t = (input || "").replace(/\s+/g, " ").trim();
  if (t.length <= maxLen) return t;
  return `${t.slice(0, maxLen)}...`;
}

function flattenExpectedAwardedAmounts(amounts?: GoldenCase["expectedAmounts"]): number[] {
  if (!amounts) return [];
  const nums: number[] = [];
  if (typeof amounts.awarded === "number") nums.push(amounts.awarded);
  if (typeof amounts.fees === "number") nums.push(amounts.fees);
  if (amounts.breakdown) {
    nums.push(...Object.values(amounts.breakdown).filter((v): v is number => typeof v === "number"));
  }
  return Array.from(new Set(nums));
}

function detectSectionType(line: string, verdictText: string): AmountLedgerEntry["sectionType"] {
  if (verdictText && verdictText.includes(line)) return "verdict";
  if (/===لائحة الدعوى===|لائحة الدعوى|طلبات|يلتمس|المطالبة/i.test(line)) return "claims";
  if (/===شهادة الشاهد===|شهادة|الشاهد/i.test(line)) return "witness";
  if (/===تسبيب المحكمة===|حيث|بتدقيق المحكمة|ترى المحكمة|تجد المحكمة/i.test(line)) return "reasons";
  return "general";
}

function detectSpeakerRole(line: string): AmountLedgerEntry["speakerRole"] {
  if (/(تقرر المحكمة|حكمت المحكمة|المحكمة)/i.test(line)) return "court";
  if (/(المدعي|وكيل المدعي)/i.test(line)) return "plaintiff";
  if (/(المدعى عليه|وكيل المدعى عليه)/i.test(line)) return "defendant";
  if (/(الشاهد|شهادة)/i.test(line)) return "witness";
  return "unknown";
}

function detectSemanticRole(line: string, sectionType: AmountLedgerEntry["sectionType"]): AmountLedgerEntry["semanticRole"] {
  if (/(أتعاب|اتعاب|رسوم|مصاريف)/i.test(line)) return "fees";
  if (/(راتب|أجر)/i.test(line)) return "salary";
  if (sectionType === "verdict" && /(إلزام|الزام|تقرر المحكمة|الحكم للمدعي)/i.test(line)) return "awarded";
  if (/(مطالبة|المطالبة|يلتمس|طلبات|بدل)/i.test(line) || sectionType === "claims") return "claimed";
  return "mentioned";
}

function scoreLedgerEntry(
  line: string,
  sectionType: AmountLedgerEntry["sectionType"],
  speakerRole: AmountLedgerEntry["speakerRole"],
  semanticRole: AmountLedgerEntry["semanticRole"],
): number {
  let score = 0.45;
  if (sectionType === "verdict") score += 0.25;
  if (speakerRole === "court") score += 0.18;
  if (semanticRole === "awarded") score += 0.2;
  if (semanticRole === "fees") score += 0.12;
  if (/(تقرر المحكمة|حكمت المحكمة|إلزام|الزام|الحكم للمدعي)/i.test(line)) score += 0.1;
  if (/(شيكل|دينار|دولار|₪|\$)/i.test(line)) score += 0.05;
  if (/(الشاهد|شهادة)/i.test(line)) score -= 0.2;
  if (/(لائحة الدعوى|طلبات|يلتمس|المطالبة)/i.test(line)) score -= 0.12;
  return Math.max(0, Math.min(0.99, Number(score.toFixed(2))));
}

function extractAmountLedger(text: string, verdictText: string): AmountLedgerEntry[] {
  const src = normalizeArabicDigits(text || "");
  const lines = src.split("\n").map((l) => l.trim()).filter(Boolean);
  const out: AmountLedgerEntry[] = [];
  const moneyPattern = /(\d[\d,\.\s]{0,12})\s*(شيكل|دينار(?:\s*أردني)?|دولار|₪|\$|jd|jod)\b/gi;
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    if (!/(\d[\d,\.\s]{0,12}).*(شيكل|دينار|دولار|₪|\$|jd|jod)|(شيكل|دينار|دولار|₪|\$|jd|jod).*(\d[\d,\.\s]{0,12})/i.test(line)) continue;
    const sectionType = detectSectionType(line, verdictText);
    const speakerRole = detectSpeakerRole(line);
    const semanticRole = detectSemanticRole(line, sectionType);
    const confidence = scoreLedgerEntry(line, sectionType, speakerRole, semanticRole);
    for (const m of line.matchAll(moneyPattern)) {
      const n = normalizeNumberToken(m[1] || "");
      if (n === null || n < 50 || n > 50000000) continue;
      if (confidence < 0.52) continue;
      const sourceSpan = line.slice(0, 260);
      if (sourceSpan.length < 20) continue;
      out.push({
        value: n,
        currency: (m[2] || "").trim() || "unknown",
        sourceSpan,
        lineIndex,
        sectionType,
        speakerRole,
        semanticRole,
        confidence,
      });
    }
  }
  const dedup = new Map<string, AmountLedgerEntry>();
  for (const e of out) {
    const key = `${e.value}:${e.currency}:${e.sectionType}:${e.semanticRole}`;
    if (!dedup.has(key)) dedup.set(key, e);
  }
  return Array.from(dedup.values());
}

function buildVerdictCandidates(text: string): VerdictCandidate[] {
  const src = normalizeArabicDigits(text || "");
  if (!src.trim()) return [];
  const paragraphs = src.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const startPattern = /(لهذه الأسباب|لذلك|وعليه|تقرر المحكمة|حكمت المحكمة|تأسيساً على ما سبق|القرار النهائي|منطوق الحكم|الحكم للمدعي|تقرر)/i;
  const endPattern = /(صدر|وتلي|القاضي|الكاتب|أمين السر|قابل للطعن|تاريخ)/i;

  const candidates: VerdictCandidate[] = [];
  for (let i = 0; i < paragraphs.length; i += 1) {
    const p = paragraphs[i];
    if (!startPattern.test(p)) continue;

    const bundle: string[] = [];
    for (let j = i; j < Math.min(paragraphs.length, i + 4); j += 1) {
      const cur = paragraphs[j];
      if (j > i && endPattern.test(cur)) break;
      bundle.push(cur);
      if (bundle.join("\n\n").length > 3200) break;
    }
    const c = bundle.join("\n\n").trim();
    if (c.length < 50) continue;

    let score = c.length;
    const reasons: string[] = [`length=${c.length}`];
    // Core legal verdict language
    if (/(تقرر المحكمة|حكمت المحكمة|الحكم للمدعي|إلزام|الزام|قبول|رد الدعوى|رد الاستئناف|قبول الاستئناف)/i.test(c)) {
      score += 3200;
      reasons.push("core-verdict-language");
    }
    if (/(بدفع مبلغ|وتضمينها الرسوم|أتعاب محاماة|الرسوم والمصاريف)/i.test(c)) {
      score += 2400;
      reasons.push("financial-ruling-language");
    }
    if (/(شيكل|دينار|دولار|₪|\$)/i.test(c)) {
      score += 1800;
      reasons.push("contains-currency");
    }
    // Penalize non-verdict contexts
    if (/(الشاهد|شهادة|لائحة الدعوى|اللائحة الجوابية|المدعي يدعي|المدعى عليه يدعي|التمس|يلتمس)/i.test(c)) {
      score -= 2200;
      reasons.push("penalty-non-verdict-context");
    }

    // Position is secondary signal only
    const ratio = i / Math.max(1, paragraphs.length - 1);
    if (ratio > 0.7) {
      score += 450; // tail often contains verdict
      reasons.push("position-tail-bonus");
    }
    if (ratio < 0.25) {
      score += 200; // some files have verdict early
      reasons.push("position-head-bonus");
    }

    candidates.push({ text: c, score, reasons, paragraphIndex: i, positionRatio: Number(ratio.toFixed(2)) });
  }
  return candidates.sort((a, b) => b.score - a.score);
}

function selectBestVerdictBlock(text: string): string {
  const src = normalizeArabicDigits(text || "");
  const candidates = buildVerdictCandidates(src);
  if (!candidates.length) return extractVerdictCandidate(src);
  return candidates[0].text;
}

function resolveFinalVerdict(extractedText: string, structuredVerdict?: string): VerdictResolution {
  const src = normalizeArabicDigits(extractedText || "");
  const structured = normalizeVerdictText(structuredVerdict || "");
  if (structured && structured.length > 30) {
    const idx = src.indexOf(structured.slice(0, Math.min(40, structured.length)));
    const verdictSpan = idx >= 0
      ? src.slice(Math.max(0, idx - 120), Math.min(src.length, idx + structured.length + 180)).trim()
      : structured.slice(0, 260);
    return {
      finalVerdict: structured,
      verdictConfidence: 0.9,
      verdictSpan,
      source: "structured",
      candidateCount: 0,
    };
  }

  const candidates = buildVerdictCandidates(src);
  if (candidates.length) {
    const best = candidates[0];
    const normalizedBest = normalizeVerdictText(best.text);
    const second = candidates[1];
    const base = best.score > 6500 ? 0.9 : best.score > 4500 ? 0.8 : 0.7;
    const margin = second ? Math.max(0, Math.min(0.08, (best.score - second.score) / 10000)) : 0.06;
    const confidence = Number(Math.min(0.96, base + margin).toFixed(2));
    const verdictSpan = best.text.slice(0, 320);
    return {
      finalVerdict: normalizedBest || best.text,
      verdictConfidence: confidence,
      verdictSpan,
      source: "candidate",
      candidateCount: candidates.length,
    };
  }

  const fallback = normalizeVerdictText(extractVerdictCandidate(src));
  return {
    finalVerdict: fallback,
    verdictConfidence: fallback ? 0.55 : 0.2,
    verdictSpan: fallback.slice(0, 260),
    source: "fallback",
    candidateCount: 0,
  };
}

function resolveAwardedAmountsFromVerdict(verdictBlock: string): number[] {
  const v = normalizeArabicDigits(verdictBlock || "");
  if (!v.trim()) return [];
  const out = new Set<number>();
  const strongAwardContext =
    /(إلزام|الزام|الحكم للمدعي|تقرر المحكمة.*بدفع|بدفع مبلغ|وتضمينها|أتعاب محاماة|الرسوم والمصاريف)/i;
  const negativeContext = /(لائحة الدعوى|يدعي|مطالبة|الشاهد|شهادة|طلبات المدعي)/i;
  const lines = v.split("\n").map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    if (negativeContext.test(line) && !strongAwardContext.test(line)) continue;
    if (!strongAwardContext.test(line)) continue;
    for (const m of line.matchAll(/(\d[\d,\.\s]{0,12})\s*(شيكل|دينار(?:\s*أردني)?|دولار|₪|\$|jd|jod)\b/gi)) {
      const n = normalizeNumberToken(m[1] || "");
      if (n === null || n < 50 || n > 50000000) continue;
      out.add(n);
    }
  }
  return Array.from(out).sort((a, b) => a - b);
}

function resolveAwardedAmounts(
  verdictText: string,
  ledger: AmountLedgerEntry[],
): { amounts: number[]; diagnostics: string[] } {
  const diagnostics: string[] = [];
  const fromVerdict = resolveAwardedAmountsFromVerdict(verdictText);
  if (fromVerdict.length) diagnostics.push(`fromVerdict=${fromVerdict.join(",")}`);

  const fromCourtLedger = ledger
    .filter((e) => e.speakerRole === "court" && (e.semanticRole === "awarded" || e.semanticRole === "fees") && e.confidence >= 0.65)
    .map((e) => e.value);
  if (fromCourtLedger.length) diagnostics.push(`fromCourtLedger=${fromCourtLedger.join(",")}`);

  const amounts = Array.from(new Set([...fromVerdict, ...fromCourtLedger])).sort((a, b) => a - b);
  if (!amounts.length) diagnostics.push("no-awarded-amounts-resolved");
  return { amounts, diagnostics };
}

function resolveAmountBuckets(
  ledger: AmountLedgerEntry[],
  awardedFromResolver: number[],
): {
  claimed: number[];
  awarded: number[];
  mentioned: number[];
} {
  const claimed = new Set<number>();
  const awarded = new Set<number>(awardedFromResolver);
  const mentioned = new Set<number>();

  for (const e of ledger) {
    if (e.semanticRole === "claimed" && e.confidence >= 0.55) claimed.add(e.value);
    if ((e.semanticRole === "awarded" || e.semanticRole === "fees") && e.confidence >= 0.6) awarded.add(e.value);
    if (e.semanticRole === "mentioned" && e.confidence >= 0.55) mentioned.add(e.value);
  }

  // Ensure buckets are non-overlapping for cleaner diagnostics.
  for (const v of awarded) {
    claimed.delete(v);
    mentioned.delete(v);
  }
  for (const v of claimed) {
    mentioned.delete(v);
  }

  return {
    claimed: Array.from(claimed).sort((a, b) => a - b),
    awarded: Array.from(awarded).sort((a, b) => a - b),
    mentioned: Array.from(mentioned).sort((a, b) => a - b),
  };
}

function normalizeVerdictText(rawVerdict: string): string {
  const v = normalizeArabicDigits(rawVerdict || "")
    .replace(/===\s*منطوق الحكم\s*===/gi, " ")
    .replace(/===/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!v) return "";

  // Keep only the strongest ruling segment and cut procedural tail.
  const startMatch = v.match(/(لهذه الأسباب|لذلك|وعليه|تقرر المحكمة|حكمت المحكمة|تأسيسا?\s+على\s+ما\s+سبق|الحكم للمدعي|إلزام|الزام)/i);
  const startIdx = startMatch?.index ?? 0;
  let sliced = v.slice(startIdx).trim();

  const endMatch = sliced.match(/(حكما\s+حضوريا|صدر\s+وتلي|تلي\s+علنا|القاضي|الكاتب|أمين السر|قابل للطعن)/i);
  if (endMatch?.index && endMatch.index > 40) {
    sliced = sliced.slice(0, endMatch.index).trim();
  }

  // Remove clearly non-verdict prefixes if still present.
  sliced = sliced.replace(/^(اللائحة الجوابية|لائحة الدعوى|شهادة الشاهد)\s*/i, "").trim();
  return sliced;
}

async function main() {
  const projectRoot = process.cwd();
  const goldenPath = path.resolve(projectRoot, "scripts/fixtures/golden-cases.json");
  const reportPath = path.resolve(projectRoot, "scripts/reports/reading-engine-report.json");
  const baselinePath = path.resolve(projectRoot, "scripts/reports/baseline-reading-engine.json");
  const deltaPath = path.resolve(projectRoot, "scripts/reports/reading-engine-delta.json");
  const ocrDumpsRoot = path.resolve(projectRoot, "scripts/reports/ocr-dumps");

  const raw = await fs.readFile(goldenPath, "utf8");
  const parsed = JSON.parse(raw) as GoldenFile;
  const cases = (parsed.cases || []).filter((c) => c.ready);

  if (!cases.length) {
    console.log("No ready golden cases found.");
    return;
  }

  const rows: Array<{
    id: string;
    file: string;
    verdictMatch: string;
    amountsMatch: string;
    partiesMatch: string;
    overallMatch: string;
    extractedVerdict: string;
    extractedAmounts: string;
    extractedParties: string;
    amountLedgerSample: string;
    currencySnippets: string;
    status: string;
  }> = [];

  let overallAccumulator = 0;
  let successfulCases = 0;

  for (const c of cases) {
    const absFile = path.resolve(projectRoot, c.filePath);
    try {
      const buf = await fs.readFile(absFile);
      let extractedText = await extractTextFromUploadedFile(buf, path.basename(c.filePath));
      let pageManifest = buildPageManifest(extractedText);
      let quality = evaluateManifestQuality(pageManifest);

      // Step 4: quality gate + controlled OCR retry for weak extraction.
      if (quality.weakRatio >= 0.4 || quality.totalChars < 3200 || quality.verdictSignalUnits === 0) {
        const retriedText = await extractTextFromUploadedFile(buf, buildRetryFilename(path.basename(c.filePath)));
        const retriedManifest = buildPageManifest(retriedText);
        const retriedQuality = evaluateManifestQuality(retriedManifest);
        if (retriedQuality.score > quality.score) {
          extractedText = retriedText;
          pageManifest = retriedManifest;
          quality = retriedQuality;
        }
      }
      const structured = await extractStructuredWithGemini(extractedText);
      const verdictCandidates = buildVerdictCandidates(extractedText);
      const resolvedVerdictObj = resolveFinalVerdict(extractedText, structured?.verdict);

      const caseDumpDir = path.join(ocrDumpsRoot, c.id);
      await fs.mkdir(caseDumpDir, { recursive: true });
      await fs.writeFile(path.join(caseDumpDir, "ocr-raw.txt"), extractedText, "utf8");
      await fs.writeFile(
        path.join(caseDumpDir, "page-manifest.json"),
        JSON.stringify(pageManifest, null, 2),
        "utf8",
      );
      await fs.writeFile(
        path.join(caseDumpDir, "ocr-meta.json"),
        JSON.stringify(
          {
            caseId: c.id,
            file: path.basename(c.filePath),
            extractedChars: extractedText.length,
            extractedUnits: pageManifest.length,
            quality,
            verdictResolution: {
              source: resolvedVerdictObj.source,
              confidence: resolvedVerdictObj.verdictConfidence,
              candidateCount: resolvedVerdictObj.candidateCount,
              verdictSpan: resolvedVerdictObj.verdictSpan,
            },
            extractedAt: new Date().toISOString(),
            hasStructuredExtraction: Boolean(structured),
          },
          null,
          2,
        ),
        "utf8",
      );
      await fs.writeFile(
        path.join(caseDumpDir, "verdict-candidates.json"),
        JSON.stringify(
          verdictCandidates.slice(0, 5).map((cnd, idx) => ({
            rank: idx + 1,
            score: cnd.score,
            paragraphIndex: cnd.paragraphIndex,
            positionRatio: cnd.positionRatio,
            reasons: cnd.reasons,
            textPreview: cnd.text.slice(0, 450),
          })),
          null,
          2,
        ),
        "utf8",
      );

      const verdictCandidate = resolvedVerdictObj.finalVerdict;
      let verdictScore = Math.max(
        tokenOverlapScore(c.expectedVerdict || "", verdictCandidate),
        tokenOverlapScore(c.expectedVerdict || "", extractedText),
      );

      const ledger = extractAmountLedger(extractedText, verdictCandidate);
      const awardedResolution = resolveAwardedAmounts(verdictCandidate, ledger);
      const amountBuckets = resolveAmountBuckets(ledger, awardedResolution.amounts);
      await fs.writeFile(
        path.join(caseDumpDir, "awarded-resolution.json"),
        JSON.stringify(
          {
            resolvedAmounts: amountBuckets.awarded,
            amountBuckets,
            diagnostics: awardedResolution.diagnostics,
            verdictPreview: verdictCandidate.slice(0, 500),
          },
          null,
          2,
        ),
        "utf8",
      );
      const extractedNumbers = new Set<number>([
        ...(structured?.awardedAmounts?.length ? structured.awardedAmounts : []),
        ...amountBuckets.awarded,
      ]);
      const expectedNumbers = flattenExpectedAwardedAmounts(c.expectedAmounts);
      const amountHits = expectedNumbers.filter((n) => extractedNumbers.has(n)).length;
      let amountsScore = expectedNumbers.length ? Number((amountHits / expectedNumbers.length).toFixed(2)) : 1;

      const expectedPartyRoles = (c.expectedParties || {}) as Record<string, string>;
      const extractedRoles = extractPartyRoles(extractedText, structured?.parties || []);
      const partyRoleScore = scorePartyRoles(expectedPartyRoles, extractedRoles);
      let partiesScore = partyRoleScore.score;

      // Step 12: strict verification gate (reject untrusted extracted fields)
      const strictGateReasons: string[] = [];
      if (!resolvedVerdictObj.verdictSpan || resolvedVerdictObj.verdictConfidence < 0.6) {
        strictGateReasons.push("verdict_untrusted");
        verdictScore = 0;
      }
      if (expectedNumbers.length > 0 && amountBuckets.awarded.length === 0) {
        strictGateReasons.push("awarded_amounts_missing_or_untrusted");
        amountsScore = 0;
      }
      if (!partyRoleScore.matchedRoles.length && Object.keys(expectedPartyRoles).length > 0) {
        strictGateReasons.push("party_roles_untrusted");
        partiesScore = 0;
      }
      await fs.writeFile(
        path.join(caseDumpDir, "strict-gate.json"),
        JSON.stringify(
          {
            passed: strictGateReasons.length === 0,
            reasons: strictGateReasons,
            verdictConfidence: resolvedVerdictObj.verdictConfidence,
            verdictSpanPreview: resolvedVerdictObj.verdictSpan.slice(0, 180),
            awardedCount: amountBuckets.awarded.length,
            matchedPartyRoles: partyRoleScore.matchedRoles,
          },
          null,
          2,
        ),
        "utf8",
      );

      const overall = Number((((verdictScore + amountsScore + partiesScore) / 3) * 100).toFixed(1));
      overallAccumulator += overall;
      successfulCases += 1;

      rows.push({
        id: c.id,
        file: path.basename(c.filePath),
        verdictMatch: `${Math.round(verdictScore * 100)}%`,
        amountsMatch: `${Math.round(amountsScore * 100)}%`,
        partiesMatch: `${Math.round(partiesScore * 100)}%`,
        overallMatch: `${overall}%`,
        extractedVerdict: truncateText(verdictCandidate, 160),
        extractedAmounts: Array.from(extractedNumbers).slice(0, 12).join(", "),
        extractedParties: [
          extractedRoles.plaintiff ? `plaintiff=${extractedRoles.plaintiff}` : "",
          extractedRoles.defendant ? `defendant=${extractedRoles.defendant}` : "",
          extractedRoles.plaintiffLawyer ? `plaintiffLawyer=${extractedRoles.plaintiffLawyer}` : "",
          extractedRoles.defendantLawyer ? `defendantLawyer=${extractedRoles.defendantLawyer}` : "",
          partyRoleScore.matchedRoles.length ? `matchedRoles=${partyRoleScore.matchedRoles.join(",")}` : "",
        ].filter(Boolean).join(" | "),
        amountLedgerSample: ledger
          .slice(0, 4)
          .map((e) => `${e.value} ${e.currency} [${e.sectionType}/${e.semanticRole}/${e.speakerRole}] c=${e.confidence}`)
          .join(" | "),
        currencySnippets: collectCurrencySnippets(extractedText).slice(0, 3).join(" || "),
        status: "OK",
      });
    } catch (err: any) {
      const caseDumpDir = path.join(ocrDumpsRoot, c.id);
      await fs.mkdir(caseDumpDir, { recursive: true });
      await fs.writeFile(
        path.join(caseDumpDir, "ocr-error.json"),
        JSON.stringify(
          {
            caseId: c.id,
            file: path.basename(c.filePath),
            error: err?.message || "unknown error",
            extractedAt: new Date().toISOString(),
          },
          null,
          2,
        ),
        "utf8",
      );
      rows.push({
        id: c.id,
        file: path.basename(c.filePath),
        verdictMatch: "N/A",
        amountsMatch: "N/A",
        partiesMatch: "N/A",
        overallMatch: "N/A",
        extractedVerdict: "",
        extractedAmounts: "",
        extractedParties: "",
        amountLedgerSample: "",
        currencySnippets: "",
        status: `ERROR: ${err?.message || "unknown error"}`,
      });
    }
  }

  const totalOverall = successfulCases ? Number((overallAccumulator / successfulCases).toFixed(1)) : 0;
  const perfect = successfulCases > 0 && rows.every((r) => r.overallMatch === "100%");
  const parsePct = (s: string) => Number(String(s || "0").replace("%", "")) || 0;
  const avgVerdict = rows.length
    ? Number((rows.reduce((s, r) => s + parsePct(r.verdictMatch), 0) / rows.length).toFixed(1))
    : 0;
  const avgAmounts = rows.length
    ? Number((rows.reduce((s, r) => s + parsePct(r.amountsMatch), 0) / rows.length).toFixed(1))
    : 0;
  const avgParties = rows.length
    ? Number((rows.reduce((s, r) => s + parsePct(r.partiesMatch), 0) / rows.length).toFixed(1))
    : 0;

  let baseline: any = null;
  try {
    const baselineRaw = await fs.readFile(baselinePath, "utf8");
    baseline = JSON.parse(baselineRaw);
  } catch {
    baseline = null;
  }

  const currentById = new Map(rows.map((r) => [r.id, r]));
  const baselineRows = Array.isArray(baseline?.rows) ? baseline.rows : [];
  const perCaseDelta = baselineRows.map((b: any) => {
    const cur = currentById.get(String(b.id));
    const curOverall = cur ? parsePct(cur.overallMatch) : 0;
    const baseOverall = parsePct(String(b.overallMatch || "0%"));
    return {
      id: String(b.id),
      baselineOverall: baseOverall,
      currentOverall: curOverall,
      deltaOverall: Number((curOverall - baseOverall).toFixed(1)),
    };
  });

  const baselineOverall = Number(baseline?.averageOverallMatch || 0);
  const overallDelta = Number((totalOverall - baselineOverall).toFixed(1));
  const hasRegression =
    baselineRows.length > 0 &&
    (overallDelta < 0 || perCaseDelta.some((d: any) => d.deltaOverall < 0));

  // Step 14: Exit criteria and Go/No-Go.
  const thresholds = {
    overall: 80,
    verdict: 85,
    amounts: 80,
    parties: 70,
    noRegression: true,
  };
  const exitChecks = {
    overallPass: totalOverall >= thresholds.overall,
    verdictPass: avgVerdict >= thresholds.verdict,
    amountsPass: avgAmounts >= thresholds.amounts,
    partiesPass: avgParties >= thresholds.parties,
    noRegressionPass: thresholds.noRegression ? !hasRegression : true,
  };
  const go = Object.values(exitChecks).every(Boolean);
  const decision = go ? "GO" : "NO_GO";

  console.log("\n=== Reading Engine Golden Test ===");
  console.log(`GEMINI_API_KEY loaded: ${process.env.GEMINI_API_KEY ? "YES" : "NO"}`);
  console.table(rows);
  console.log(`Average Overall Match (successful cases only): ${totalOverall}%`);
  console.log(`Average Verdict Match: ${avgVerdict}%`);
  console.log(`Average Amounts Match: ${avgAmounts}%`);
  console.log(`Average Parties Match: ${avgParties}%`);
  console.log(`Engine reached 100% on all golden files: ${perfect ? "YES" : "NO"}`);
  if (baselineRows.length > 0) {
    console.log("\n=== Baseline Delta Check ===");
    console.table(perCaseDelta);
    console.log(`Baseline average: ${baselineOverall}% | Current average: ${totalOverall}% | Delta: ${overallDelta}%`);
    console.log(`Regression detected: ${hasRegression ? "YES" : "NO"}`);
  } else {
    console.log("\nBaseline file not found. Delta check skipped.");
  }

  await fs.mkdir(path.dirname(reportPath), { recursive: true });
  await fs.writeFile(
    reportPath,
    JSON.stringify(
      {
        timestamp: new Date().toISOString(),
        totalCases: rows.length,
        averageOverallMatch: totalOverall,
        allCasesPerfect: perfect,
        rows,
      },
      null,
      2,
    ),
    "utf8",
  );
  console.log(`Report saved: ${path.relative(projectRoot, reportPath)}`);

  await fs.writeFile(
    deltaPath,
    JSON.stringify(
      {
        timestamp: new Date().toISOString(),
        baselinePath: path.relative(projectRoot, baselinePath),
        baselineFound: Boolean(baselineRows.length),
        baselineAverageOverall: baselineOverall,
        currentAverageOverall: totalOverall,
        overallDelta,
        hasRegression,
        perCaseDelta,
      },
      null,
      2,
    ),
    "utf8",
  );
  console.log(`Delta report saved: ${path.relative(projectRoot, deltaPath)}`);

  const decisionPath = path.resolve(projectRoot, "scripts/reports/reading-engine-go-no-go.json");
  await fs.writeFile(
    decisionPath,
    JSON.stringify(
      {
        timestamp: new Date().toISOString(),
        decision,
        go,
        thresholds,
        metrics: {
          averageOverall: totalOverall,
          averageVerdict: avgVerdict,
          averageAmounts: avgAmounts,
          averageParties: avgParties,
          hasRegression,
          overallDeltaVsBaseline: overallDelta,
        },
        exitChecks,
      },
      null,
      2,
    ),
    "utf8",
  );
  console.log(`\n=== Step 14 Decision ===`);
  console.log(`Decision: ${decision}`);
  console.log(`Go/No-Go report saved: ${path.relative(projectRoot, decisionPath)}`);

  // Step 13 guard: fail only when explicitly enforced.
  if (process.env.ENFORCE_NO_REGRESSION === "true" && hasRegression) {
    process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

