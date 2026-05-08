import { describe, expect, it } from "vitest";
import {
  applyLibrarySourceGroundingNotice,
  computeLibraryCitationMetrics,
  responseMentionsAnyLibrarySource,
  stripLibraryGroundingNotice,
} from "./deepseek";

function longBody(core: string): string {
  return `${"نص تمهيدي للوصول إلى عتبة الطول المطلوبة للقياس. ".repeat(4)}${core}`;
}

const lawSrc = {
  text: "مقتطف",
  filename: "قانون_العمل_الفلسطيني_رقم_7.pdf",
  category: "laws" as const,
  score: 0.85,
};

describe("library citation metrics", () => {
  it("returns null metrics when there are no sources", () => {
    expect(computeLibraryCitationMetrics(longBody("نص."), [])).toEqual({
      libraryFilenameCited: null,
      libraryNoticeAppended: null,
    });
  });

  it("returns null metrics when stripped body is shorter than 100 chars", () => {
    expect(
      computeLibraryCitationMetrics("قصير", [lawSrc]),
    ).toEqual({
      libraryFilenameCited: null,
      libraryNoticeAppended: null,
    });
  });

  it("detects full Arabic filename stem in response (normalized)", () => {
    const body = longBody(
      "والمرجع هنا قانون العمل الفلسطيني رقم 7 بخصوص التزامات صاحب العمل.",
    );
    expect(responseMentionsAnyLibrarySource(body, [lawSrc])).toBe(true);
    const m = computeLibraryCitationMetrics(body, [lawSrc]);
    expect(m.libraryFilenameCited).toBe(true);
    expect(m.libraryNoticeAppended).toBe(false);
  });

  it("matches two distinctive filename tokens when full stem is absent", () => {
    const tpl = {
      text: "",
      filename: "نموذج_لائحة_دعوى_عمالية.docx",
      category: "templates" as const,
      score: 0.8,
    };
    const body = longBody("بناءً على نموذج لائحة دعوى عمالية نورد الطلبات التالية.");
    expect(responseMentionsAnyLibrarySource(body, [tpl])).toBe(true);
    expect(computeLibraryCitationMetrics(body, [tpl]).libraryFilenameCited).toBe(true);
  });

  it("stripLibraryGroundingNotice removes appended block so citation is measured on main text only", () => {
    const main = longBody("رد عام بدون ذكر اسم ملف المكتبة.");
    const withNotice = applyLibrarySourceGroundingNotice(main, [lawSrc]);
    expect(withNotice.length).toBeGreaterThan(main.length);
    expect(stripLibraryGroundingNotice(withNotice)).toBe(main.trimEnd());

    const m = computeLibraryCitationMetrics(withNotice, [lawSrc]);
    expect(m.libraryFilenameCited).toBe(false);
    expect(m.libraryNoticeAppended).toBe(true);
  });
});
