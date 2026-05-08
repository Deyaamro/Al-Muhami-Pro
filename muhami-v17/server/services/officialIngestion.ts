import { createHash } from "crypto";
import fetch from "node-fetch";
import { generateEmbeddings, NAMESPACE_GLOBAL_LAWS, upsertVectors } from "./pinecone";
import { searchOfficialLegalSources } from "./officialSources";
import { getOfficialSyncState, upsertOfficialSyncState } from "../db";

type IngestOptions = {
  maxItems?: number;
};

function buildSeedQueries(): string[] {
  return [
    "قرار نقض حقوقي",
    "قرار نقض جزائي",
    "حكم محكمة النقض الفلسطينية",
    "المادة 72 من مجلة الأحكام العدلية",
    "قانون أصول المحاكمات المدنية والتجارية",
    "قانون البينات الفلسطيني",
    "الجريدة الرسمية الفلسطينية تشريعات",
  ];
}

function hashId(input: string): string {
  return createHash("sha1").update(input).digest("hex").slice(0, 24);
}

function normalizeText(text: string): string {
  return (text || "").replace(/\s+/g, " ").trim();
}

async function fetchText(url: string): Promise<string> {
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; MuhamiProBot/1.0)",
        "Accept-Language": "ar,en;q=0.8",
      },
    });
    if (!res.ok) return "";
    return await res.text();
  } catch {
    return "";
  }
}

function pickSnippet(html: string, max = 2000): string {
  return (html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function extractTitle(html: string): string {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m?.[1]?.replace(/\s+/g, " ").trim() || "";
}

async function collectMaqamDirectById(params: {
  kind: "judgments" | "legislation";
  latestIdHint: number;
  cursor: number | null;
  quota: number;
}): Promise<{ items: Array<{ sourceUrl: string; filename: string; category: "rulings" | "laws"; text: string }>; nextCursor: number | null }> {
  const { kind, latestIdHint, quota } = params;
  let cursor = params.cursor;
  if (!cursor || cursor <= 0) cursor = latestIdHint;
  const items: Array<{ sourceUrl: string; filename: string; category: "rulings" | "laws"; text: string }> = [];

  let attempts = 0;
  let current = cursor;
  while (items.length < quota && attempts < quota * 4 && current > 0) {
    const url = `https://maqam.najah.edu/${kind}/${current}/`;
    const html = await fetchText(url);
    attempts += 1;
    if (html && /maqam\.najah\.edu/i.test(url)) {
      const text = pickSnippet(html, 2600);
      if (text.length > 180) {
        const title = extractTitle(html) || `${kind}-${current}`;
        items.push({
          sourceUrl: url,
          filename: `${title} [maqam]`,
          category: kind === "judgments" ? "rulings" : "laws",
          text,
        });
      }
    }
    current -= 1;
  }
  return { items, nextCursor: current > 0 ? current : null };
}

function extractLatestIdsFromMaqamHome(html: string): { latestJudgmentId: number; latestLegislationId: number } {
  const judgmentIds = Array.from(html.matchAll(/\/judgments\/(\d+)\//g)).map(m => Number(m[1])).filter(n => Number.isFinite(n));
  const legislationIds = Array.from(html.matchAll(/\/legislation\/(\d+)\//g)).map(m => Number(m[1])).filter(n => Number.isFinite(n));
  return {
    latestJudgmentId: judgmentIds.length ? Math.max(...judgmentIds) : 11100,
    latestLegislationId: legislationIds.length ? Math.max(...legislationIds) : 2000,
  };
}

export async function ingestOfficialSourcesToPinecone(options: IngestOptions = {}) {
  const maxItems = Math.max(20, Math.min(300, options.maxItems ?? 120));
  const state = await getOfficialSyncState();
  const home = await fetchText("https://maqam.najah.edu/");
  const { latestJudgmentId, latestLegislationId } = extractLatestIdsFromMaqamHome(home || "");
  const perKind = Math.max(8, Math.floor(maxItems * 0.35));
  const byIds = await Promise.all([
    collectMaqamDirectById({
      kind: "judgments",
      latestIdHint: latestJudgmentId,
      cursor: state.maqamJudgmentCursor,
      quota: perKind,
    }),
    collectMaqamDirectById({
      kind: "legislation",
      latestIdHint: latestLegislationId,
      cursor: state.maqamLegislationCursor,
      quota: perKind,
    }),
  ]);

  const seeds = buildSeedQueries();
  const batches = await Promise.all(seeds.map((q) => searchOfficialLegalSources(q).catch(() => [])));
  const flat = [
    ...batches.flat(),
    ...byIds[0].items.map(i => ({ ...i, score: 0.9 })),
    ...byIds[1].items.map(i => ({ ...i, score: 0.88 })),
  ];

  const dedup = new Map<string, typeof flat[number]>();
  for (const item of flat) {
    const key = `${item.sourceUrl}|${normalizeText(item.text).slice(0, 320)}`;
    if (!dedup.has(key)) dedup.set(key, item);
  }
  const selected = Array.from(dedup.values()).slice(0, maxItems);
  if (!selected.length) {
    return { indexed: 0, considered: 0, maqamCount: 0, mjrCount: 0 };
  }

  const texts = selected.map((s) => normalizeText(s.text).slice(0, 3000));
  const embeddings = await generateEmbeddings(texts);

  const vectors = selected.map((s, idx) => {
    const sourceType = /maqam\.najah\.edu/i.test(s.sourceUrl) ? "official-maqam" : /mjr\.ogb\.gov\.ps/i.test(s.sourceUrl) ? "official-mjr" : "official-web";
    const id = `official_${hashId(`${s.sourceUrl}|${texts[idx].slice(0, 220)}`)}`;
    return {
      id,
      values: embeddings[idx],
      metadata: {
        filename: `${s.filename} [official]`,
        category: s.category,
        chunkIndex: 0,
        totalChunks: 1,
        text: texts[idx].slice(0, 1000),
        sourceUrl: s.sourceUrl,
        sourceType,
        ingestedAt: new Date().toISOString(),
      } as any,
    };
  });

  await upsertVectors(vectors, NAMESPACE_GLOBAL_LAWS);
  const maqamCount = selected.filter(s => /maqam\.najah\.edu/i.test(s.sourceUrl)).length;
  const mjrCount = selected.filter(s => /mjr\.ogb\.gov\.ps/i.test(s.sourceUrl)).length;
  await upsertOfficialSyncState({
    maqamJudgmentCursor: byIds[0].nextCursor,
    maqamLegislationCursor: byIds[1].nextCursor,
  });
  return { indexed: vectors.length, considered: selected.length, maqamCount, mjrCount };
}
