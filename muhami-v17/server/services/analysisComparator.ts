type ScoreCard = {
  verdictAccuracy: number;
  numericAccuracy: number;
  defenseStrength: number;
  legalGrounding: number;
  professionalStyle: number;
  total: number;
};

type ExtractedSignals = {
  articles: string[];
  rulings: string[];
  amounts: string[];
  defenseMarkers: string[];
};

type ContextCoverage = {
  our: number;
  reference: number;
  missingInOur: string[];
  missingInReference: string[];
};

export type DraftBlueprintFidelity = {
  /** 0–100: مدى قرب مخرجات الموقع من بنية وصياغة ملفك المرجعي */
  blueprintScore: number;
  bigramSimilarityPercent: number;
  orderedWordFlowPercent: number;
  referenceWordCoveragePercent: number;
  paragraphCount: { reference: number; ours: number };
  avgWordsPerParagraph: { reference: number; ours: number };
  sections: Array<{ label: string; inReference: boolean; inOurs: boolean }>;
  missingSectionsInOurs: string[];
  notes: string[];
};

function hasAny(text: string, patterns: RegExp[]): boolean {
  return patterns.some((p) => p.test(text));
}

function countMatches(text: string, pattern: RegExp): number {
  return (text.match(pattern) || []).length;
}

function uniq(arr: string[]): string[] {
  return Array.from(new Set(arr.filter(Boolean)));
}

function extractSignals(text: string): ExtractedSignals {
  const t = text || "";
  const articles = uniq(Array.from(t.matchAll(/(?:المادة|مادة)\s*\(?\s*(\d+)\s*\)?/gi)).map(m => m[1]));
  const rulings = uniq(Array.from(t.matchAll(/(?:قرار|الحكم)\s*(?:رقم)?\s*[:\-]?\s*(\d{1,6}\/\d{1,6}|\d{1,6})/gi)).map(m => m[1]));
  const amounts = uniq(Array.from(t.matchAll(/(\d[\d,\.]*)\s*(شيكل|دينار|دولار|₪|\$|JD)/gi)).map(m => `${m[1]} ${m[2]}`));
  const defenseMarkers = uniq(Array.from(t.matchAll(/(أخطأت محكمة|قصور التسبيب|فساد الاستدلال|وزن البينة|الدفع|السبب)/gi)).map(m => m[1]));
  return { articles, rulings, amounts, defenseMarkers };
}

function scoreContextCoverage(caseText: string, analysisText: string): { score: number; missing: string[] } {
  const c = extractSignals(caseText);
  const a = extractSignals(analysisText);
  const missing: string[] = [];
  let score = 0;

  if (c.amounts.length > 0) {
    const matched = c.amounts.filter(x => a.amounts.includes(x)).length;
    const ratio = matched / c.amounts.length;
    score += Math.round(ratio * 40);
    if (ratio < 0.6) {
      missing.push(`مبالغ من الحكم غير مغطاة: ${c.amounts.filter(x => !a.amounts.includes(x)).slice(0, 6).join(", ")}`);
    }
  } else {
    score += 20;
  }

  if (c.articles.length > 0) {
    const matched = c.articles.filter(x => a.articles.includes(x)).length;
    const ratio = matched / c.articles.length;
    score += Math.round(ratio * 25);
    if (ratio < 0.5) {
      missing.push(`مواد من الحكم غير مغطاة: ${c.articles.filter(x => !a.articles.includes(x)).slice(0, 6).join(", ")}`);
    }
  } else {
    score += 12;
  }

  if (c.rulings.length > 0) {
    const matched = c.rulings.filter(x => a.rulings.includes(x)).length;
    const ratio = matched / c.rulings.length;
    score += Math.round(ratio * 20);
    if (ratio < 0.5) {
      missing.push(`مراجع قضائية من الحكم غير مغطاة: ${c.rulings.filter(x => !a.rulings.includes(x)).slice(0, 6).join(", ")}`);
    }
  } else {
    score += 10;
  }

  const structureHits = countMatches(analysisText, /(وقائع|البينات|تسبيب|منطوق|حسبة|عبء الإثبات|وزن البينة)/gi);
  score += Math.min(15, structureHits >= 5 ? 15 : structureHits * 3);

  return { score: Math.min(100, score), missing };
}

const LEGAL_SECTION_PATTERNS: Array<{ label: string; re: RegExp }> = [
  { label: "تمهيد/مقدمة", re: /مقدمة|تمهيد|تمهيداً/ },
  { label: "الوقائع", re: /الوقائع|وقائع الدعوى|وقائع النزاع/ },
  { label: "الأسباب", re: /الأسباب|أسباب الاستئناف|أسباب الطعن/ },
  { label: "الدفوع", re: /الدفوع|الدفاع|ذلك أن/ },
  { label: "الطلبات", re: /الطلبات|نلتمس|نطلب من فضيلتكم|أصدر فضيلتكم/ },
  { label: "الخاتمة", re: /ولذلك|وبناءً على ما تقدم|والله ولي التوفيق/ },
];

function normalizeDraftText(s: string): string {
  return (s || "")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function paragraphsOf(text: string): string[] {
  return normalizeDraftText(text)
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}

function tokenizeAr(s: string): string[] {
  const t = normalizeDraftText(s)
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[^\p{L}\p{N}\u0600-\u06FF]+/gu, " ")
    .trim();
  return t.split(/\s+/).filter((w) => w.length > 1);
}

function diceBigramSimilarityPercent(a: string, b: string): number {
  const norm = (s: string) => normalizeDraftText(s).replace(/\s+/g, " ").slice(0, 14_000);
  const na = norm(a);
  const nb = norm(b);
  if (na.length < 2 || nb.length < 2) return 0;
  const bigramCounts = (s: string) => {
    const m = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) {
      const bg = s.slice(i, i + 2);
      m.set(bg, (m.get(bg) || 0) + 1);
    }
    return m;
  };
  const A = bigramCounts(na);
  const B = bigramCounts(nb);
  let inter = 0;
  let sumA = 0;
  let sumB = 0;
  for (const v of A.values()) sumA += v;
  for (const v of B.values()) sumB += v;
  for (const [k, v] of A) {
    if (B.has(k)) inter += Math.min(v, B.get(k)!);
  }
  const d = sumA + sumB === 0 ? 0 : (200 * inter) / (sumA + sumB);
  return Math.round(Math.min(100, d));
}

function orderedWordFlowPercent(refWords: string[], ourWords: string[]): number {
  if (refWords.length === 0) return 100;
  const posMap = new Map<string, number[]>();
  ourWords.forEach((w, i) => {
    if (!posMap.has(w)) posMap.set(w, []);
    posMap.get(w)!.push(i);
  });
  let lastIdx = -1;
  let matched = 0;
  const cap = Math.min(refWords.length, 2500);
  for (let i = 0; i < cap; i++) {
    const w = refWords[i];
    const positions = posMap.get(w);
    if (!positions?.length) continue;
    const next = positions.find((p) => p > lastIdx);
    if (next !== undefined) {
      lastIdx = next;
      matched++;
    }
  }
  return Math.round((matched / cap) * 100);
}

function referenceWordCoveragePercent(refWords: string[], ourWords: string[]): number {
  if (refWords.length === 0) return 100;
  const ourSet = new Set(ourWords);
  const cap = Math.min(refWords.length, 4000);
  let hit = 0;
  for (let i = 0; i < cap; i++) {
    if (ourSet.has(refWords[i])) hit++;
  }
  return Math.round((hit / cap) * 100);
}

export function compareDraftBlueprintFidelity(ours: string, reference: string): DraftBlueprintFidelity {
  const refP = paragraphsOf(reference);
  const ourP = paragraphsOf(ours);
  const refWords = tokenizeAr(reference);
  const ourWords = tokenizeAr(ours);
  const bigram = diceBigramSimilarityPercent(reference, ours);
  const flow = orderedWordFlowPercent(refWords, ourWords);
  const cov = referenceWordCoveragePercent(refWords, ourWords);

  const sections = LEGAL_SECTION_PATTERNS.map(({ label, re }) => ({
    label,
    inReference: re.test(reference),
    inOurs: re.test(ours),
  }));
  const missingSectionsInOurs = sections.filter((s) => s.inReference && !s.inOurs).map((s) => s.label);

  const refAvg = refP.length ? Math.round(refWords.length / refP.length) : 0;
  const ourAvg = ourP.length ? Math.round(ourWords.length / ourP.length) : 0;
  const paraRatio =
    refP.length > 0 && ourP.length > 0
      ? Math.min(ourP.length / refP.length, refP.length / ourP.length, 1)
      : 1;
  const lengthBalance =
    refAvg > 0 && ourAvg > 0 ? Math.min(ourAvg / refAvg, refAvg / ourAvg, 1) : 1;

  const sectionScore =
    sections.filter((s) => s.inReference).length === 0
      ? 70
      : Math.round(
          (sections.filter((s) => s.inReference && s.inOurs).length /
            Math.max(1, sections.filter((s) => s.inReference).length)) *
            100,
        );

  const blueprintScore = Math.round(
    bigram * 0.28 +
      flow * 0.22 +
      cov * 0.2 +
      sectionScore * 0.18 +
      paraRatio * 100 * 0.07 +
      lengthBalance * 100 * 0.05,
  );

  const notes: string[] = [];
  if (missingSectionsInOurs.length) {
    notes.push(`أقسام ظهرت في نموذجك ولم تُرصد بنفس البنية في مخرجات الموقع: ${missingSectionsInOurs.join("، ")}.`);
  }
  if (refP.length && ourP.length && Math.abs(refP.length - ourP.length) / refP.length > 0.45) {
    notes.push(`اختلاف واضح بعدد الفقرات (مرجعك: ${refP.length}، الموقع: ${ourP.length}).`);
  }
  if (bigram < 25) notes.push("التشابه الحرفي/الصياغي بين النصين منخفض جداً (مقارنة تتابع الحروف).");
  if (flow < 35) notes.push("ترتيب المفردات والعبارات في مخرجات الموقع لا يتبع تسلسل نموذجك.");

  return {
    blueprintScore: Math.min(100, blueprintScore),
    bigramSimilarityPercent: bigram,
    orderedWordFlowPercent: flow,
    referenceWordCoveragePercent: cov,
    paragraphCount: { reference: refP.length, ours: ourP.length },
    avgWordsPerParagraph: { reference: refAvg, ours: ourAvg },
    sections,
    missingSectionsInOurs,
    notes,
  };
}

function scoreSingleAnalysis(text: string): ScoreCard {
  const t = (text || "").trim();
  if (!t) return { verdictAccuracy: 0, numericAccuracy: 0, defenseStrength: 0, legalGrounding: 0, professionalStyle: 0, total: 0 };

  const verdictAccuracy = hasAny(t, [
    /منطوق الحكم/i, /لهذه الأسباب/i, /وعليه/i, /تقرر المحكمة/i, /القرار النهائي/i,
  ]) ? 25 : 8;

  const numericRefs = countMatches(t, /\d[\d,\.]*/g);
  const currencyRefs = countMatches(t, /(شيكل|دينار|دولار|₪|\$|JD)/gi);
  const numericAccuracy = Math.min(20, (numericRefs >= 4 ? 12 : 6) + (currencyRefs >= 2 ? 8 : 3));

  const defenseMarkers = countMatches(t, /(دفع|السبب|أخطأت محكمة|قصور التسبيب|فساد الاستدلال)/gi);
  const defenseStrength = Math.min(20, defenseMarkers >= 6 ? 20 : defenseMarkers >= 3 ? 14 : 8);

  const legalRefs = countMatches(t, /(?:المادة|مادة)\s*\(?\s*\d+\s*\)?/gi);
  const rulingRefs = countMatches(t, /(?:قرار|الحكم)\s*(?:رقم)?\s*[:\-]?\s*(\d{1,6}\/\d{1,6}|\d{1,6})/gi);
  const legalGrounding = Math.min(20, (legalRefs >= 2 ? 10 : 4) + (rulingRefs >= 1 ? 10 : 4));

  const styleMarkers = countMatches(t, /(وحيث|ولما|لذلك|وبناءً|وبالتالي|وعليه|مع الاحترام)/gi);
  const paragraphs = t.split(/\n\s*\n/).filter(Boolean).length;
  const professionalStyle = Math.min(15, (styleMarkers >= 5 ? 9 : 5) + (paragraphs >= 4 ? 6 : 3));

  const total = verdictAccuracy + numericAccuracy + defenseStrength + legalGrounding + professionalStyle;
  return { verdictAccuracy, numericAccuracy, defenseStrength, legalGrounding, professionalStyle, total };
}

/** فشل مسار التحليل في الموقع — لا يُستخدم في مقارنة النموذج (استئناف/لائحة) لأن نفس العبارات قد تُقتبس من الحكم. */
function detectPipelineFailureOurOutput(text: string, blueprintMode?: boolean): boolean {
  if (blueprintMode) return false;
  const t = (text || "").trim();
  if (!t) return false;
  const phrase = /تم إيقاف الإخراج|تم ايقاف الاخرج|تم إيقاف الاخرج|تعذر إكمال التحليل/i;
  if (!phrase.test(t)) return false;
  const head = t.slice(0, 2500);
  if (/تقرير القراءة|Read Report/i.test(head)) return true;
  if (t.length < 480) return true;
  return false;
}

export function compareAnalyses(
  ourAnalysis: string,
  referenceAnalysis: string,
  caseDocumentText?: string,
  options?: { blueprintMode?: boolean },
) {
  const ourBlocked = detectPipelineFailureOurOutput(ourAnalysis || "", options?.blueprintMode);
  const our = scoreSingleAnalysis(ourAnalysis);
  const ref = scoreSingleAnalysis(referenceAnalysis);
  const delta = our.total - ref.total;
  const ourSig = extractSignals(ourAnalysis);
  const refSig = extractSignals(referenceAnalysis);

  const strengths: string[] = [];
  const gaps: string[] = [];
  const severeGaps: string[] = [];
  const missingCritical: string[] = [];
  const axisLabels: Record<keyof Omit<ScoreCard, "total">, string> = {
    verdictAccuracy: "دقة المنطوق",
    numericAccuracy: "دقة الأرقام",
    defenseStrength: "قوة الدفوع",
    legalGrounding: "التأصيل القانوني",
    professionalStyle: "الأسلوب المهني",
  };
  const axis: Array<keyof Omit<ScoreCard, "total">> = [
    "verdictAccuracy",
    "numericAccuracy",
    "defenseStrength",
    "legalGrounding",
    "professionalStyle",
  ];
  for (const a of axis) {
    const d = our[a] - ref[a];
    if (d >= 3) strengths.push(`${axisLabels[a]}: أفضل بفارق ${d}`);
    if (d <= -3) gaps.push(`${axisLabels[a]}: أضعف بفارق ${Math.abs(d)}`);
    if (d <= -6 && (a === "verdictAccuracy" || a === "defenseStrength" || a === "legalGrounding")) {
      severeGaps.push(axisLabels[a]);
    }
  }

  const missingArticles = refSig.articles.filter(a => !ourSig.articles.includes(a));
  const missingRulings = refSig.rulings.filter(r => !ourSig.rulings.includes(r));
  const missingAmounts = refSig.amounts.filter(a => !ourSig.amounts.includes(a));
  if (missingArticles.length) missingCritical.push(`مواد قانونية مفقودة: ${missingArticles.slice(0, 6).join(", ")}`);
  if (missingRulings.length) missingCritical.push(`أرقام نقض/أحكام مفقودة: ${missingRulings.slice(0, 6).join(", ")}`);
  if (missingAmounts.length) missingCritical.push(`مبالغ قانونية مفقودة: ${missingAmounts.slice(0, 6).join(", ")}`);
  if (ourSig.defenseMarkers.length + 2 < refSig.defenseMarkers.length) {
    missingCritical.push("تنوع الدفوع القانونية أضعف بكثير من التحليل المرجعي.");
  }

  const ratioGap = ref.total > 0 ? Math.round(((ref.total - our.total) / ref.total) * 100) : 0;

  let blueprintFidelity: DraftBlueprintFidelity | null = null;
  if (options?.blueprintMode && (referenceAnalysis || "").trim().length > 80) {
    blueprintFidelity = compareDraftBlueprintFidelity(ourAnalysis, referenceAnalysis);
    if (blueprintFidelity.blueprintScore < 40) {
      gaps.push(`مطابقة النموذج المرجعي (بنية/صياغة/تسلسل): ضعيفة (${blueprintFidelity.blueprintScore}/100)`);
    }
    if (blueprintFidelity.missingSectionsInOurs.length >= 2) {
      severeGaps.push("مطابقة هيكل المستند المرجعي");
    }
  }

  const verdict =
    ourBlocked
      ? "تحليل موقعك فشل تشغيلياً (تم إيقاف الإخراج) ولا يمكن اعتباره متقارباً."
      : blueprintFidelity && blueprintFidelity.blueprintScore < 35
        ? `مخرجات الموقع بعيدة جداً عن نموذجك المرجعي (مطابقة النموذج: ${blueprintFidelity.blueprintScore}/100).`
      : severeGaps.length > 0 || missingCritical.length >= 2
      ? `المرجع أقوى بوضوح${severeGaps.length ? ` (فجوة حرجة في: ${severeGaps.join("، ")})` : ""}.`
      : delta >= 10
        ? "تحليل موقعك أقوى بوضوح."
        : delta <= -10 || ratioGap >= 12
          ? "التحليل المرجعي أقوى بوضوح."
          : "المستوى متقارب ويحتاج تحسينات دقيقة.";
  const recommendations = [
    gaps.some(g => g.includes("دقة المنطوق")) ? "عزّز استخراج المنطوق الحرفي من آخر صفحات الحكم." : "",
    gaps.some(g => g.includes("دقة الأرقام")) ? "اربط كل مبلغ مقتبس بنص رقمي + عملة من الحكم." : "",
    gaps.some(g => g.includes("قوة الدفوع")) ? "ارفع عدد الدفوع القوية مع هجوم مباشر على التسبيب." : "",
    gaps.some(g => g.includes("التأصيل القانوني")) ? "ألزم كل دفع بمادة مرقمة + قرار نقض مرقم." : "",
    gaps.some(g => g.includes("الأسلوب المهني")) ? "حسّن الصياغة السردية القضائية وربط الفقرات." : "",
    blueprintFidelity && blueprintFidelity.blueprintScore < 50
      ? "للمطابقة الصارمة: اجعل المولد يقتصر على هيكل فقراتك (عناوين، ترتيب، طول الفقرة) ثم يملأ المحتوى القانوني داخل نفس الإطار."
      : "",
    missingCritical.length ? "أغلق الفجوة الجوهرية: ألزم المولد بإدراج نفس العناصر القانونية الحرجة الظاهرة في التحليل المرجعي." : "",
    ourBlocked ? "عالج سبب إيقاف الإخراج أولاً (قراءة/دفوع) ثم أعد المقارنة." : "",
  ].filter(Boolean);

  let contextCoverage: ContextCoverage | null = null;
  if ((caseDocumentText || "").trim().length > 100) {
    const ourCoverage = scoreContextCoverage(caseDocumentText || "", ourAnalysis || "");
    const refCoverage = scoreContextCoverage(caseDocumentText || "", referenceAnalysis || "");
    contextCoverage = {
      our: ourCoverage.score,
      reference: refCoverage.score,
      missingInOur: ourCoverage.missing,
      missingInReference: refCoverage.missing,
    };
    if (contextCoverage.reference - contextCoverage.our >= 20) {
      gaps.push(`فجوة تغطية الحكم المرفوع: تحليل موقعك أضعف بـ ${contextCoverage.reference - contextCoverage.our} نقطة`);
    }
  }

  return {
    our,
    reference: ref,
    delta,
    ratioGap,
    ourBlocked,
    missingCritical,
    verdict,
    strengths,
    gaps,
    recommendations,
    contextCoverage,
    blueprintFidelity,
    blueprintMode: Boolean(options?.blueprintMode),
  };
}
