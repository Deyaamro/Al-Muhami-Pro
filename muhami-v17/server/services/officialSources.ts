import fetch from "node-fetch";

type OfficialResult = {
  text: string;
  filename: string;
  category: "rulings" | "laws" | "books";
  score: number;
  sourceUrl: string;
};

const OFFICIAL_TIMEOUT_MS = 15000;
const cache = new Map<string, { ts: number; data: OfficialResult[] }>();
const CACHE_TTL_MS = 5 * 60 * 1000;

function scoreByKeywords(text: string, keywords: string[]): number {
  if (!keywords.length) return 0.4;
  const t = (text || "").toLowerCase();
  let hits = 0;
  for (const k of keywords) {
    if (k && t.includes(k.toLowerCase())) hits += 1;
  }
  return Math.min(0.95, 0.35 + hits * 0.12);
}

function extractKeywords(query: string): string[] {
  return (query || "")
    .split(/\s+/)
    .map(s => s.trim())
    .filter(Boolean)
    .filter(s => s.length > 2)
    .slice(0, 8);
}

async function fetchText(url: string): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), OFFICIAL_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; MuhamiProBot/1.0; +https://maqam.najah.edu/)",
        "Accept-Language": "ar,en;q=0.8",
      },
    });
    if (!res.ok) return "";
    return await res.text();
  } catch {
    return "";
  } finally {
    clearTimeout(timeout);
  }
}

function uniq<T>(arr: T[]): T[] {
  return Array.from(new Set(arr));
}

function pickSnippet(html: string, max = 1400): string {
  const noTags = (html || "").replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ");
  return noTags.replace(/\s+/g, " ").trim().slice(0, max);
}

async function searchMaqam(query: string): Promise<OfficialResult[]> {
  const landing = await fetchText("https://maqam.najah.edu/");
  if (!landing) return [];
  const links = uniq([
    ...(landing.match(/https:\/\/maqam\.najah\.edu\/judgments\/\d+\//g) || []),
    ...(landing.match(/https:\/\/maqam\.najah\.edu\/legislation\/\d+\//g) || []),
  ]).slice(0, 20);
  const keywords = extractKeywords(query);
  const detailed = await Promise.all(links.map(async (url) => {
    const html = await fetchText(url);
    if (!html) return null;
    const snippet = pickSnippet(html, 1800);
    const score = scoreByKeywords(snippet, keywords);
    const isJudgment = /\/judgments\//.test(url);
    return {
      text: snippet,
      filename: `${isJudgment ? "حكم قضائي" : "تشريع"} (maqam)`,
      category: (isJudgment ? "rulings" : "laws") as "rulings" | "laws",
      score,
      sourceUrl: url,
    };
  }));
  return detailed.filter((x): x is OfficialResult => Boolean(x)).sort((a, b) => b.score - a.score).slice(0, 6);
}

async function searchMJR(query: string): Promise<OfficialResult[]> {
  const candidates = [
    "https://mjr.ogb.gov.ps/",
    "https://mjr.ogb.gov.ps/search",
  ];
  const pages = await Promise.all(candidates.map(fetchText));
  const merged = pages.join("\n");
  if (!merged.trim()) return [];
  const snippet = pickSnippet(merged, 1800);
  const score = scoreByKeywords(snippet, extractKeywords(query));
  return [{
    text: snippet,
    filename: "الجريدة الرسمية الفلسطينية (mjr)",
    category: "laws",
    score,
    sourceUrl: "https://mjr.ogb.gov.ps/",
  }];
}

export async function searchOfficialLegalSources(query: string): Promise<OfficialResult[]> {
  const q = (query || "").trim();
  if (!q) return [];
  const key = q.toLowerCase();
  const c = cache.get(key);
  if (c && Date.now() - c.ts < CACHE_TTL_MS) return c.data;
  const [maqam, mjr] = await Promise.all([searchMaqam(q), searchMJR(q)]);
  const data = [...maqam, ...mjr].sort((a, b) => b.score - a.score).slice(0, 8);
  cache.set(key, { ts: Date.now(), data });
  return data;
}
