import { useState, useRef, useEffect, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Scale, Upload, Trash2, FileText, BookOpen, Gavel, FileCheck, Loader2, RefreshCw, ArrowRight, Search, CheckSquare, Square, X, Users, MessageSquare, BarChart3, Database } from "lucide-react";
import { toast } from "sonner";
import { Link } from "wouter";

interface LegalDocument {
  id: number;
  filename: string;
  originalName: string;
  category: string;
  chunksCount: number;
  createdAt: string;
  caseType?: string;
}

const categoryConfig = {
  laws: { label: "قوانين", icon: Scale, color: "bg-blue-100 text-blue-700" },
  templates: { label: "نماذج", icon: FileCheck, color: "bg-green-100 text-green-700" },
  rulings: { label: "اجتهادات", icon: Gavel, color: "bg-purple-100 text-purple-700" },
  books: { label: "كتب", icon: BookOpen, color: "bg-orange-100 text-orange-700" },
};

function normalizeCategory(cat: string): string {
  const map: Record<string, string> = {
    law: "laws", laws: "laws",
    template: "templates", templates: "templates",
    ruling: "rulings", rulings: "rulings",
    book: "books", books: "books",
  };
  return map[cat] || cat;
}

function chatRouteLabel(route: string): string {
  const m: Record<string, string> = {
    "chat-send": "دردشة (إرسال)",
    "chat-stream": "دردشة (بث)",
    "chat-stream-error": "بث — خطأ",
    "chat-analyze-case": "تحليل قضية",
    "chat-draft-petition": "صياغة عريضة",
    "file-analysis": "تحليل ملفات",
  };
  return m[route] || route;
}

const caseTypeLabels: Record<string, string> = {
  criminal: "جزائي",
  civil: "مدني",
  administrative: "إداري",
};

export default function Admin() {
  const [adminKey, setAdminKey] = useState("");
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [uploadCategory, setUploadCategory] = useState<"laws" | "templates" | "rulings" | "books">("laws");
  const [uploadCaseType, setUploadCaseType] = useState<"criminal" | "civil" | "administrative">("criminal");
  const [documents, setDocuments] = useState<LegalDocument[]>([]);
  const [filteredCategory, setFilteredCategory] = useState<string>("all");
  const [filteredCaseType, setFilteredCaseType] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState({ current: 0, total: 0 });
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [isDeletingMultiple, setIsDeletingMultiple] = useState(false);
  const [stats, setStats] = useState<{ totalUsers: number; totalConversations: number; totalMessages: number; totalDocuments: number; newUsersToday: number; conversationsThisWeek: number } | null>(null);
  const [chatMetrics, setChatMetrics] = useState<{
    samples: number;
    avgTtftMs: number;
    avgTotalMs: number;
    fallbackRate: number;
    sourceRate: number;
    officialSourceRate: number;
    readingGateBlockedRate: number;
    defenseGateBlockedRate: number;
    topFailureReasons: Array<{ reason: string; count: number }>;
    draftingRate: number;
    libraryFilenameCitationRate?: number;
    libraryNoticeAppendedRate?: number;
    libraryComplianceByRoute?: Array<{
      route: string;
      withSources: number;
      libMetricSamples: number;
      noticeMetricSamples: number;
      citationRate: number;
      noticeRate: number;
    }>;
  } | null>(null);
  const [officialSummary, setOfficialSummary] = useState<{ runs: number; totalIndexed: number; totalMaqam: number; totalMjr: number; successRate: number; lastRunAt: string | null; lastError: string | null } | null>(null);
  const [isSyncingOfficial, setIsSyncingOfficial] = useState(false);
  const [ourAnalysisText, setOurAnalysisText] = useState("");
  const [referenceAnalysisText, setReferenceAnalysisText] = useState("");
  const [trainingTaskType, setTrainingTaskType] = useState("appeal");
  const [trainingNotes, setTrainingNotes] = useState("");
  const [isComparing, setIsComparing] = useState(false);
  const [isTrainingFromReference, setIsTrainingFromReference] = useState(false);
  const [compareResult, setCompareResult] = useState<any>(null);
  const [comparisonCaseFile, setComparisonCaseFile] = useState<File | null>(null);
  const [comparisonReferenceFile, setComparisonReferenceFile] = useState<File | null>(null);
  const [comparisonOurFile, setComparisonOurFile] = useState<File | null>(null);
  const [blueprintCompareMode, setBlueprintCompareMode] = useState(true);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const compareCaseFileRef = useRef<HTMLInputElement>(null);
  const compareReferenceFileRef = useRef<HTMLInputElement>(null);
  const compareOurFileRef = useRef<HTMLInputElement>(null);

  const fetchStats = useCallback(async () => {
    if (!adminKey) return;
    try {
      const r = await fetch("/api/admin/stats", { headers: { "X-Admin-Key": adminKey } });
      if (r.ok) setStats(await r.json());
      const m = await fetch("/api/admin/chat-metrics", { headers: { "X-Admin-Key": adminKey } });
      if (m.ok) setChatMetrics(await m.json());
      const o = await fetch("/api/admin/official-sources-summary", { headers: { "X-Admin-Key": adminKey } });
      if (o.ok) setOfficialSummary(await o.json());
    } catch {}
  }, [adminKey]);

  const handleOfficialSync = async () => {
    setIsSyncingOfficial(true);
    try {
      const r = await fetch("/api/admin/sync-official-sources?maxItems=120", {
        method: "POST",
        headers: { "X-Admin-Key": adminKey, "Content-Type": "application/json" },
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data?.error || "فشل المزامنة");
      toast.success(`تمت المزامنة الرسمية: ${data.indexed} عنصر`);
      fetchStats();
    } catch (e: any) {
      toast.error(e.message || "فشل مزامنة المصادر الرسمية");
    } finally {
      setIsSyncingOfficial(false);
    }
  };

  const fetchDocuments = useCallback(async () => {
    setIsLoading(true);
    try {
      const response = await fetch("/api/documents");
      const data = await response.json();
      setDocuments(Array.isArray(data) ? data : []);
    } catch {
      toast.error("فشل جلب الملفات");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isAuthenticated) { fetchDocuments(); fetchStats(); }
  }, [isAuthenticated, fetchDocuments, fetchStats]);

  const handleLogin = () => {
    if (adminKey.trim()) setIsAuthenticated(true);
    else toast.error("يرجى إدخال مفتاح الإدارة");
  };

  // Upload multiple files
  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    if (!files.length) return;

    setIsUploading(true);
    setUploadProgress({ current: 0, total: files.length });

    let succeeded = 0;
    let failed = 0;

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      setUploadProgress({ current: i + 1, total: files.length });

      const formData = new FormData();
      formData.append("file", file);
      formData.append("category", uploadCategory);
      if (uploadCategory === "rulings") formData.append("caseType", uploadCaseType);

      try {
        const response = await fetch("/api/upload", {
          method: "POST",
          headers: { "X-Admin-Key": adminKey },
          body: formData,
        });
        const data = await response.json();
        if (response.ok) {
          succeeded++;
        } else {
          failed++;
          console.error(`فشل: ${file.name} - ${data.error}`);
        }
      } catch {
        failed++;
      }
    }

    setIsUploading(false);
    setUploadProgress({ current: 0, total: 0 });
    if (fileInputRef.current) fileInputRef.current.value = "";

    if (succeeded > 0) toast.success(`تم رفع ${succeeded} ملف بنجاح${failed > 0 ? ` (فشل ${failed})` : ""}`);
    else toast.error(`فشل رفع جميع الملفات`);

    fetchDocuments();
  };

  // Delete single
  const handleDelete = async (id: number, filename: string) => {
    if (!confirm(`هل أنت متأكد من حذف "${filename}"؟`)) return;
    try {
      const response = await fetch(`/api/documents/${id}`, {
        method: "DELETE",
        headers: { "X-Admin-Key": adminKey },
      });
      const data = await response.json();
      if (response.ok) {
        toast.success("تم الحذف");
        fetchDocuments();
        setSelectedIds(prev => { const n = new Set(prev); n.delete(id); return n; });
      } else toast.error(data.error || "فشل الحذف");
    } catch { toast.error("حدث خطأ"); }
  };

  // Delete multiple selected
  const handleDeleteSelected = async () => {
    if (selectedIds.size === 0) return;
    if (!confirm(`هل أنت متأكد من حذف ${selectedIds.size} ملف؟`)) return;

    setIsDeletingMultiple(true);
    let succeeded = 0;

    for (const id of selectedIds) {
      try {
        const response = await fetch(`/api/documents/${id}`, {
          method: "DELETE",
          headers: { "X-Admin-Key": adminKey },
        });
        if (response.ok) succeeded++;
      } catch {}
    }

    setIsDeletingMultiple(false);
    setSelectedIds(new Set());
    toast.success(`تم حذف ${succeeded} ملف`);
    fetchDocuments();
  };

  // Toggle selection
  const toggleSelect = (id: number) => {
    setSelectedIds(prev => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id); else n.add(id);
      return n;
    });
  };

  const toggleSelectAll = () => {
    if (selectedIds.size === displayedDocs.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(displayedDocs.map(d => d.id)));
    }
  };

  const countByCategory = (cat: string) =>
    documents.filter(d => normalizeCategory(d.category) === cat).length;

  const displayedDocs = documents.filter(doc => {
    const normCat = normalizeCategory(doc.category);
    const matchCat = filteredCategory === "all" || normCat === filteredCategory;
    const matchCaseType = filteredCaseType === "all" || doc.caseType === filteredCaseType;
    const matchSearch = !searchQuery ||
      doc.filename.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (doc.originalName || "").toLowerCase().includes(searchQuery.toLowerCase());
    return matchCat && matchCaseType && matchSearch;
  });

  const getOperationalAlerts = () => {
    if (!chatMetrics) return [] as Array<{ level: "danger" | "warn"; title: string; recommendation: string; action?: "sync_official" | "refresh_metrics" | "quick_guide"; actionLabel?: string }>;
    const alerts: Array<{ level: "danger" | "warn"; title: string; recommendation: string; action?: "sync_official" | "refresh_metrics" | "quick_guide"; actionLabel?: string }> = [];
    if ((chatMetrics.readingGateBlockedRate ?? 0) >= 20) {
      alerts.push({
        level: "danger",
        title: `معدل حظر القراءة مرتفع (${chatMetrics.readingGateBlockedRate}%)`,
        recommendation: "راجع OCR وجودة PDF (خصوصاً الصفحة الأخيرة)، وفعّل إعادة الرفع للملفات غير النصية.",
        action: "refresh_metrics",
        actionLabel: "تحديث المؤشرات",
      });
    }
    if ((chatMetrics.defenseGateBlockedRate ?? 0) >= 25) {
      alerts.push({
        level: "danger",
        title: `معدل حظر الدفوع مرتفع (${chatMetrics.defenseGateBlockedRate}%)`,
        recommendation: "قوِّ سياق المواد القانونية وقرارات النقض قبل التحليل، وراجع معايير Defense Gate.",
        action: "quick_guide",
        actionLabel: "دليل إصلاح سريع",
      });
    }
    if ((chatMetrics.officialSourceRate ?? 0) < 35) {
      alerts.push({
        level: "warn",
        title: `نسبة الاقتباس الرسمي منخفضة (${chatMetrics.officialSourceRate}%)`,
        recommendation: "شغّل مزامنة المصادر الرسمية الآن وارفع maxItems تدريجياً ضمن حدود الخطة المجانية.",
        action: "sync_official",
        actionLabel: "مزامنة رسمية الآن",
      });
    }
    const cite = chatMetrics.libraryFilenameCitationRate ?? 0;
    const src = chatMetrics.sourceRate ?? 0;
    if (src >= 40 && cite < 35 && (chatMetrics.samples ?? 0) >= 15) {
      alerts.push({
        level: "warn",
        title: `ذكر ملفات المكتبة في الرد ضعيف (${cite}% من الجلسات ذات المصادر)`,
        recommendation: "راجع بروتوكول الالتزام بالمكتبة والبرومبت؛ تأكد أن الاسترجاع يعيد نماذج/قوانين ملائمة.",
        action: "refresh_metrics",
        actionLabel: "تحديث المؤشرات",
      });
    }
    const top = chatMetrics.topFailureReasons?.[0];
    if (top && top.count >= 3) {
      alerts.push({
        level: "warn",
        title: `أعلى سبب فشل متكرر: ${top.reason} (${top.count})`,
        recommendation: top.reason.includes("missing_verdict")
          ? "زد صرامة التحقق من المنطوق في EOF واطلب صورة الصفحة الأخيرة عند الحاجة."
          : top.reason.includes("low_reading_confidence")
            ? "ارفع وضوح الإدخال (OCR/scan) قبل السماح بالتحليل."
            : "راجع هذا السبب في pipeline وحدث القواعد ذات الصلة.",
        action: "quick_guide",
        actionLabel: "دليل إصلاح سريع",
      });
    }
    return alerts.slice(0, 4);
  };
  const operationalAlerts = getOperationalAlerts();

  const handleAlertAction = async (action?: "sync_official" | "refresh_metrics" | "quick_guide") => {
    if (!action) return;
    if (action === "sync_official") {
      await handleOfficialSync();
      return;
    }
    if (action === "refresh_metrics") {
      await fetchStats();
      toast.success("تم تحديث المؤشرات");
      return;
    }
    if (action === "quick_guide") {
      toast.info("دليل سريع: 1) تأكد من وضوح الصفحات الأخيرة 2) اطلب تحليل فقط 3) راقب أسباب الحظر الأعلى تكراراً.");
    }
  };

  const handleCompareAnalyses = async () => {
    const hasOur = ourAnalysisText.trim().length > 0 || Boolean(comparisonOurFile);
    const hasRef = referenceAnalysisText.trim().length > 0 || Boolean(comparisonReferenceFile);
    if (!hasOur || !hasRef) {
      toast.error("يلزم مخرجات الموقع (نص أو ملف) ونموذجك المرجعي (نص أو ملف)");
      return;
    }
    setIsComparing(true);
    try {
      const formData = new FormData();
      formData.append("ourAnalysis", ourAnalysisText);
      formData.append("referenceAnalysis", referenceAnalysisText);
      if (blueprintCompareMode) formData.append("blueprintMode", "1");
      if (comparisonCaseFile) formData.append("caseFile", comparisonCaseFile);
      if (comparisonReferenceFile) formData.append("referenceFile", comparisonReferenceFile);
      if (comparisonOurFile) formData.append("ourFile", comparisonOurFile);
      const r = await fetch("/api/admin/compare-analyses", {
        method: "POST",
        headers: { "X-Admin-Key": adminKey },
        body: formData,
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data?.error || "فشل المقارنة");
      setCompareResult(data);
      toast.success("تمت المقارنة بنجاح");
    } catch (e: any) {
      toast.error(e.message || "فشل المقارنة");
    } finally {
      setIsComparing(false);
    }
  };

  const handleTrainFromReference = async () => {
    const hasOur = ourAnalysisText.trim().length > 0 || Boolean(comparisonOurFile);
    const hasRef = referenceAnalysisText.trim().length > 0 || Boolean(comparisonReferenceFile);
    if (!hasOur || !hasRef) {
      toast.error("يلزم مخرجات الموقع ونموذجك (نص أو ملف لكل منهما)");
      return;
    }
    setIsTrainingFromReference(true);
    try {
      const fd = new FormData();
      fd.append("taskType", trainingTaskType);
      fd.append("generatedText", ourAnalysisText);
      fd.append("referenceText", referenceAnalysisText);
      fd.append("notes", trainingNotes);
      if (comparisonOurFile) fd.append("generatedFile", comparisonOurFile);
      if (comparisonReferenceFile) fd.append("referenceFile", comparisonReferenceFile);
      const r = await fetch("/api/admin/train-from-reference", {
        method: "POST",
        headers: { "X-Admin-Key": adminKey },
        body: fd,
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data?.error || "فشل التدريب");
      toast.success("تم تدريب النظام من المثال المرجعي");
    } catch (e: any) {
      toast.error(e.message || "فشل التدريب");
    } finally {
      setIsTrainingFromReference(false);
    }
  };

  if (!isAuthenticated) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center p-4" dir="rtl">
        <div className="w-full max-w-sm bg-card border rounded-2xl p-8 shadow-lg">
          <div className="text-center mb-6">
            <Scale className="w-12 h-12 text-primary mx-auto mb-2" />
            <h1 className="text-2xl font-bold">لوحة الإدارة</h1>
          </div>
          <div className="space-y-3">
            <Input type="password" value={adminKey} onChange={e => setAdminKey(e.target.value)}
              onKeyDown={e => e.key === "Enter" && handleLogin()} placeholder="مفتاح الإدارة" className="text-center" />
            <Button onClick={handleLogin} className="w-full">دخول</Button>
            <Link href="/"><Button variant="ghost" className="w-full">العودة للصفحة الرئيسية</Button></Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background" dir="rtl">
      <header className="border-b bg-card sticky top-0 z-10">
        <div className="container py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Scale className="w-8 h-8 text-primary" />
            <h1 className="text-xl font-bold">لوحة إدارة المكتبة القانونية</h1>
          </div>
          <Link href="/"><Button variant="outline" className="gap-2"><ArrowRight className="w-4 h-4" />العودة</Button></Link>
        </div>
      </header>

      <div className="container py-6">

        {/* Stats Cards */}
        {stats && (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3 mb-3">
            {[
              { label: "المستخدمون", value: stats.totalUsers, icon: Users, color: "text-blue-600 bg-blue-50" },
              { label: "جديد اليوم", value: stats.newUsersToday, icon: Users, color: "text-green-600 bg-green-50" },
              { label: "المحادثات", value: stats.totalConversations, icon: MessageSquare, color: "text-purple-600 bg-purple-50" },
              { label: "هذا الأسبوع", value: stats.conversationsThisWeek, icon: BarChart3, color: "text-orange-600 bg-orange-50" },
              { label: "الرسائل", value: stats.totalMessages, icon: MessageSquare, color: "text-pink-600 bg-pink-50" },
              { label: "الملفات", value: stats.totalDocuments, icon: Database, color: "text-primary bg-primary/10" },
            ].map((s, i) => {
              const Icon = s.icon;
              return (
                <div key={i} className="bg-card border rounded-xl p-4 flex items-center gap-3">
                  <div className={`w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0 ${s.color}`}>
                    <Icon className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="text-xl font-bold">{s.value}</div>
                    <div className="text-xs text-muted-foreground">{s.label}</div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {chatMetrics && (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-10 gap-3 mb-6">
            {[
              { label: "عينات الدردشة", value: chatMetrics.samples, color: "text-slate-700 bg-slate-50" },
              { label: "متوسط أول توكن", value: `${chatMetrics.avgTtftMs}ms`, color: "text-indigo-700 bg-indigo-50" },
              { label: "متوسط زمن الرد", value: `${chatMetrics.avgTotalMs}ms`, color: "text-blue-700 bg-blue-50" },
              { label: "معدل fallback", value: `${chatMetrics.fallbackRate}%`, color: "text-orange-700 bg-orange-50" },
              { label: "معدل المصادر", value: `${chatMetrics.sourceRate}%`, color: "text-green-700 bg-green-50" },
              { label: "ذكر ملف مكتبة", value: `${chatMetrics.libraryFilenameCitationRate ?? 0}%`, color: "text-teal-800 bg-teal-50" },
              { label: "تنبيه مكتبة مُلحق", value: `${chatMetrics.libraryNoticeAppendedRate ?? 0}%`, color: "text-amber-900 bg-amber-50" },
              { label: "اقتباس رسمي", value: `${chatMetrics.officialSourceRate ?? 0}%`, color: "text-emerald-700 bg-emerald-50" },
              { label: "حظر القراءة", value: `${chatMetrics.readingGateBlockedRate ?? 0}%`, color: "text-rose-700 bg-rose-50" },
              { label: "حظر الدفوع", value: `${chatMetrics.defenseGateBlockedRate ?? 0}%`, color: "text-red-700 bg-red-50" },
              { label: "طلبات الصياغة", value: `${chatMetrics.draftingRate}%`, color: "text-purple-700 bg-purple-50" },
            ].map((s, i) => (
              <div key={i} className={`rounded-xl border p-4 ${s.color}`}>
                <div className="text-lg font-bold">{s.value}</div>
                <div className="text-xs">{s.label}</div>
              </div>
            ))}
          </div>
        )}
        {chatMetrics?.libraryComplianceByRoute?.length ? (
          <div className="bg-card border rounded-xl p-4 mb-6">
            <h3 className="font-bold mb-3 text-sm">الالتزام بمكتبة النظام حسب المسار</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-sm border-collapse">
                <thead>
                  <tr className="border-b text-muted-foreground text-xs">
                    <th className="text-right py-2 pe-2">المسار</th>
                    <th className="text-center py-2">طلبات بمصادر</th>
                    <th className="text-center py-2">قياس ذكر ملف</th>
                    <th className="text-center py-2">% ذكر ملف</th>
                    <th className="text-center py-2">قياس تنبيه</th>
                    <th className="text-center py-2 ps-2">% تنبيه مُلحق</th>
                  </tr>
                </thead>
                <tbody>
                  {chatMetrics.libraryComplianceByRoute.map((row) => (
                    <tr key={row.route} className="border-b border-border/60">
                      <td className="py-2 pe-2 font-medium">{chatRouteLabel(row.route)}</td>
                      <td className="text-center tabular-nums">{row.withSources}</td>
                      <td className="text-center tabular-nums">{row.libMetricSamples}</td>
                      <td className="text-center tabular-nums">{row.libMetricSamples ? `${row.citationRate}%` : "—"}</td>
                      <td className="text-center tabular-nums">{row.noticeMetricSamples}</td>
                      <td className="text-center tabular-nums ps-2">{row.noticeMetricSamples ? `${row.noticeRate}%` : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-[11px] text-muted-foreground mt-2">
              من نفس نافذة عيّنات المؤشرات أعلاه؛ الأعمدة «قياس» تعتمد على الصفوف التي خزّنت حقول المكتبة (غير فارغة).
            </p>
          </div>
        ) : null}
        {officialSummary && (
          <div className="bg-card border rounded-xl p-4 mb-6">
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-bold flex items-center gap-2"><Database className="w-4 h-4 text-primary" />المصادر الرسمية (مقام + حكومي)</h3>
              <Button onClick={handleOfficialSync} size="sm" disabled={isSyncingOfficial} className="gap-2">
                {isSyncingOfficial ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
                مزامنة الآن
              </Button>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-6 gap-2">
              {[
                { label: "إجمالي مفهرس", value: officialSummary.totalIndexed },
                { label: "من مقام", value: officialSummary.totalMaqam },
                { label: "من الحكومي", value: officialSummary.totalMjr },
                { label: "عدد التشغيلات", value: officialSummary.runs },
                { label: "نجاح المزامنة", value: `${officialSummary.successRate}%` },
                { label: "آخر تشغيل", value: officialSummary.lastRunAt ? new Date(officialSummary.lastRunAt).toLocaleString("ar") : "-" },
              ].map((s, i) => (
                <div key={i} className="rounded-lg border p-3 bg-muted/30">
                  <div className="text-sm font-bold">{String(s.value)}</div>
                  <div className="text-[11px] text-muted-foreground">{s.label}</div>
                </div>
              ))}
            </div>
            {officialSummary.lastError && (
              <div className="mt-2 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded p-2">
                آخر خطأ مزامنة: {officialSummary.lastError}
              </div>
            )}
          </div>
        )}
        {chatMetrics?.topFailureReasons?.length ? (
          <div className="bg-card border rounded-xl p-4 mb-6">
            <h3 className="font-bold mb-2">أكثر أسباب الفشل تكراراً</h3>
            <div className="space-y-2">
              {chatMetrics.topFailureReasons.map((r, i) => (
                <div key={i} className="flex items-center justify-between rounded border p-2 text-sm">
                  <span className="text-muted-foreground">{r.reason}</span>
                  <span className="font-bold">{r.count}</span>
                </div>
              ))}
            </div>
          </div>
        ) : null}
        {operationalAlerts.length ? (
          <div className="space-y-2 mb-6">
            {operationalAlerts.map((a, i) => (
              <div
                key={i}
                className={`rounded-xl border p-3 ${a.level === "danger" ? "bg-red-50 border-red-200 text-red-800" : "bg-amber-50 border-amber-200 text-amber-800"}`}
              >
                <div className="font-bold text-sm">{a.title}</div>
                <div className="text-xs mt-1">{a.recommendation}</div>
                {a.action ? (
                  <div className="mt-2">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => handleAlertAction(a.action)}
                      disabled={isSyncingOfficial && a.action === "sync_official"}
                      className="h-7 text-xs"
                    >
                      {a.actionLabel || "تنفيذ"}
                    </Button>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
        <div className="bg-card border rounded-xl p-4 mb-6">
          <h3 className="font-bold mb-3">أداة مقارنة النموذج (مرجعك ↔ مخرجات الموقع)</h3>
          <p className="text-xs text-muted-foreground mb-3">
            ارفع الحكم إن أردت، وارفع <span className="font-medium text-foreground">نموذجك</span> (استئناف، لائحة جوابية، طلب…)
            كملف بدل النص إن شئت، والصق أو ارفع <span className="font-medium text-foreground">ما أخرجه الموقع</span> للمقارنة.
            عند تفعيل «مقارنة النموذج» يُقيَّس التشابه في البنية، ترتيب المفردات، والفقرات مقارنة بملفك.
          </p>
          <div className="mb-3 flex items-center gap-2">
            <input
              id="blueprintMode"
              type="checkbox"
              checked={blueprintCompareMode}
              onChange={(e) => setBlueprintCompareMode(e.target.checked)}
              className="rounded border"
            />
            <label htmlFor="blueprintMode" className="text-sm cursor-pointer">
              مقارنة صارمة مع نموذجي (بنية، فقرات، تسلسل صياغة)
            </label>
          </div>
          <div className="mb-3 rounded-md border p-3 bg-muted/30">
            <div className="text-xs text-muted-foreground mb-2">ملف الحكم محل المقارنة (اختياري)</div>
            <input
              ref={compareCaseFileRef}
              type="file"
              accept=".pdf,.doc,.docx"
              className="hidden"
              onChange={(e) => setComparisonCaseFile(e.target.files?.[0] || null)}
            />
            <div className="flex items-center gap-2">
              <Button variant="outline" onClick={() => compareCaseFileRef.current?.click()} className="h-8">
                <Upload className="w-3 h-3 ml-1" />
                رفع الحكم
              </Button>
              {comparisonCaseFile ? (
                <span className="text-xs truncate max-w-[55%]">{comparisonCaseFile.name}</span>
              ) : (
                <span className="text-xs text-muted-foreground">لم يتم اختيار ملف</span>
              )}
              {comparisonCaseFile ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setComparisonCaseFile(null);
                    if (compareCaseFileRef.current) compareCaseFileRef.current.value = "";
                  }}
                >
                  إزالة
                </Button>
              ) : null}
            </div>
          </div>
          <div className="grid md:grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-muted-foreground">مخرجات الموقع (نص)</label>
              <input
                ref={compareOurFileRef}
                type="file"
                accept=".pdf,.doc,.docx"
                className="hidden"
                onChange={(e) => setComparisonOurFile(e.target.files?.[0] || null)}
              />
              <div className="flex items-center gap-2 mb-1">
                <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={() => compareOurFileRef.current?.click()}>
                  <Upload className="w-3 h-3 ml-1" />
                  رفع ملف
                </Button>
                {comparisonOurFile ? (
                  <span className="text-[11px] truncate">{comparisonOurFile.name}</span>
                ) : (
                  <span className="text-[11px] text-muted-foreground">أو الصق النص أدناه</span>
                )}
                {comparisonOurFile ? (
                  <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" onClick={() => { setComparisonOurFile(null); if (compareOurFileRef.current) compareOurFileRef.current.value = ""; }}>
                    إزالة
                  </Button>
                ) : null}
              </div>
              <textarea
                value={ourAnalysisText}
                onChange={(e) => setOurAnalysisText(e.target.value)}
                className="w-full min-h-[150px] p-3 rounded-md border bg-background resize-y text-sm"
                placeholder="الصق هنا ما أخرجه الموقع (استئناف، لائحة، طلب…)"
              />
            </div>
            <div>
              <label className="text-xs text-muted-foreground">نموذجك المرجعي (نص)</label>
              <input
                ref={compareReferenceFileRef}
                type="file"
                accept=".pdf,.doc,.docx"
                className="hidden"
                onChange={(e) => setComparisonReferenceFile(e.target.files?.[0] || null)}
              />
              <div className="flex items-center gap-2 mb-1">
                <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={() => compareReferenceFileRef.current?.click()}>
                  <Upload className="w-3 h-3 ml-1" />
                  رفع ملف
                </Button>
                {comparisonReferenceFile ? (
                  <span className="text-[11px] truncate">{comparisonReferenceFile.name}</span>
                ) : (
                  <span className="text-[11px] text-muted-foreground">أو الصق النص أدناه</span>
                )}
                {comparisonReferenceFile ? (
                  <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" onClick={() => { setComparisonReferenceFile(null); if (compareReferenceFileRef.current) compareReferenceFileRef.current.value = ""; }}>
                    إزالة
                  </Button>
                ) : null}
              </div>
              <textarea
                value={referenceAnalysisText}
                onChange={(e) => setReferenceAnalysisText(e.target.value)}
                className="w-full min-h-[150px] p-3 rounded-md border bg-background resize-y text-sm"
                placeholder="الصق هنا نسختك التي كتبتها، أو ارفعها كملف PDF/Word"
              />
            </div>
          </div>
          <div className="mt-3 flex gap-2">
            <Button onClick={handleCompareAnalyses} disabled={isComparing} className="gap-2">
              {isComparing ? <Loader2 className="w-4 h-4 animate-spin" /> : <BarChart3 className="w-4 h-4" />}
              قيّم المقارنة
            </Button>
            <select
              value={trainingTaskType}
              onChange={(e) => setTrainingTaskType(e.target.value)}
              className="rounded-md border bg-background px-2 py-1 text-sm"
            >
              <option value="appeal">استئناف</option>
              <option value="lawsuit">لائحة دعوى</option>
              <option value="response">لائحة جوابية</option>
              <option value="defenses">دفوع</option>
              <option value="general">عام</option>
            </select>
            <Button variant="outline" onClick={() => {
              setOurAnalysisText("");
              setReferenceAnalysisText("");
              setCompareResult(null);
              setComparisonCaseFile(null);
              setComparisonReferenceFile(null);
              setComparisonOurFile(null);
              if (compareCaseFileRef.current) compareCaseFileRef.current.value = "";
              if (compareReferenceFileRef.current) compareReferenceFileRef.current.value = "";
              if (compareOurFileRef.current) compareOurFileRef.current.value = "";
            }}>
              مسح
            </Button>
          </div>
          <div className="mt-2">
            <Input
              value={trainingNotes}
              onChange={(e) => setTrainingNotes(e.target.value)}
              placeholder="ملاحظة تدريبية اختيارية (مثال: ركز على مهاجمة التسبيب)"
            />
          </div>
          <div className="mt-2">
            <Button onClick={handleTrainFromReference} disabled={isTrainingFromReference} className="gap-2">
              {isTrainingFromReference ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileCheck className="w-4 h-4" />}
              درّب النظام من هذا المثال
            </Button>
          </div>
          {compareResult ? (
            <div className="mt-4 border rounded-lg p-3 bg-muted/30">
              <div className="font-bold text-sm mb-2">{compareResult.verdict}</div>
              {compareResult.caseContextUsed ? (
                <div className="mb-2 text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded p-2">
                  تمت المقارنة بالاستناد إلى الحكم المرفوع: {compareResult.caseFileName || "ملف مرفوع"}.
                </div>
              ) : null}
              {(compareResult.referenceFileName || compareResult.ourFileName) ? (
                <div className="mb-2 text-xs text-blue-800 bg-blue-50 border border-blue-200 rounded p-2">
                  {compareResult.referenceFileName ? <>نموذجك من ملف: {compareResult.referenceFileName}<br /></> : null}
                  {compareResult.ourFileName ? <>مخرجات الموقع من ملف: {compareResult.ourFileName}</> : null}
                </div>
              ) : null}
              {compareResult.ourBlocked ? (
                <div className="mb-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded p-2">
                  تم رصد فشل تشغيلي في تحليل موقعك (إيقاف إخراج/تعذر التحليل) — المقارنة تعتبر فجوة كبيرة تلقائياً.
                </div>
              ) : null}
              <div className="grid md:grid-cols-2 gap-2 text-sm">
                <div className="rounded border p-2 bg-white/70">
                  <div className="font-semibold">نتيجة موقعك: {compareResult.our?.total}/100</div>
                  <div className="text-xs text-muted-foreground">
                    منطوق {compareResult.our?.verdictAccuracy} | أرقام {compareResult.our?.numericAccuracy} | دفوع {compareResult.our?.defenseStrength} | تسبيب قانوني {compareResult.our?.legalGrounding} | أسلوب {compareResult.our?.professionalStyle}
                  </div>
                </div>
                <div className="rounded border p-2 bg-white/70">
                  <div className="font-semibold">المرجعي: {compareResult.reference?.total}/100</div>
                  <div className="text-xs text-muted-foreground">
                    منطوق {compareResult.reference?.verdictAccuracy} | أرقام {compareResult.reference?.numericAccuracy} | دفوع {compareResult.reference?.defenseStrength} | تسبيب قانوني {compareResult.reference?.legalGrounding} | أسلوب {compareResult.reference?.professionalStyle}
                  </div>
                </div>
              </div>
              <div className="mt-2 text-xs"><span className="font-semibold">الفارق:</span> {compareResult.delta}</div>
              {compareResult.blueprintFidelity ? (
                <div className="mt-3 border rounded-lg p-3 bg-amber-50/50 border-amber-200">
                  <div className="font-semibold text-sm mb-1">مطابقة النموذج المرجعي (بنية وصياغة)</div>
                  <div className="text-sm font-bold text-amber-900 mb-2">
                    درجة المطابقة: {compareResult.blueprintFidelity.blueprintScore}/100
                  </div>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-[11px]">
                    <div>تشابه التتابع الحرفي: {compareResult.blueprintFidelity.bigramSimilarityPercent}%</div>
                    <div>تسلسل المفردات: {compareResult.blueprintFidelity.orderedWordFlowPercent}%</div>
                    <div>تغطية مفردات مرجعك: {compareResult.blueprintFidelity.referenceWordCoveragePercent}%</div>
                    <div>فقرات (مرجع / الموقع): {compareResult.blueprintFidelity.paragraphCount.reference} / {compareResult.blueprintFidelity.paragraphCount.ours}</div>
                  </div>
                  {compareResult.blueprintFidelity.missingSectionsInOurs?.length ? (
                    <div className="mt-2 text-xs text-red-800">
                      <span className="font-semibold">أقسام في نموذجك غير ظاهرة بنفس الشكل في مخرجات الموقع:</span>{" "}
                      {compareResult.blueprintFidelity.missingSectionsInOurs.join("، ")}
                    </div>
                  ) : null}
                  {compareResult.blueprintFidelity.notes?.length ? (
                    <ul className="mt-2 text-xs list-disc pr-4 text-muted-foreground">
                      {compareResult.blueprintFidelity.notes.map((n: string, i: number) => <li key={i}>{n}</li>)}
                    </ul>
                  ) : null}
                </div>
              ) : null}
              {compareResult.contextCoverage ? (
                <div className="mt-2 grid md:grid-cols-2 gap-2 text-sm">
                  <div className="rounded border p-2 bg-white/70">
                    <div className="font-semibold">تغطية الحكم - موقعك: {compareResult.contextCoverage.our}/100</div>
                    {!!compareResult.contextCoverage.missingInOur?.length && (
                      <ul className="text-xs list-disc pr-4 mt-1">
                        {compareResult.contextCoverage.missingInOur.map((m: string, i: number) => <li key={i}>{m}</li>)}
                      </ul>
                    )}
                  </div>
                  <div className="rounded border p-2 bg-white/70">
                    <div className="font-semibold">تغطية الحكم - المرجعي: {compareResult.contextCoverage.reference}/100</div>
                    {!!compareResult.contextCoverage.missingInReference?.length && (
                      <ul className="text-xs list-disc pr-4 mt-1">
                        {compareResult.contextCoverage.missingInReference.map((m: string, i: number) => <li key={i}>{m}</li>)}
                      </ul>
                    )}
                  </div>
                </div>
              ) : null}
              {!!compareResult.gaps?.length && (
                <div className="mt-2">
                  <div className="font-semibold text-xs">نقاط الفجوة:</div>
                  <ul className="text-xs list-disc pr-4">
                    {compareResult.gaps.map((g: string, i: number) => <li key={i}>{g}</li>)}
                  </ul>
                </div>
              )}
              {!!compareResult.missingCritical?.length && (
                <div className="mt-2">
                  <div className="font-semibold text-xs text-red-700">عناصر قانونية حرجة مفقودة في تحليل موقعك:</div>
                  <ul className="text-xs list-disc pr-4">
                    {compareResult.missingCritical.map((m: string, i: number) => <li key={i}>{m}</li>)}
                  </ul>
                </div>
              )}
              {!!compareResult.recommendations?.length && (
                <div className="mt-2">
                  <div className="font-semibold text-xs">توصيات تحسين:</div>
                  <ul className="text-xs list-disc pr-4">
                    {compareResult.recommendations.map((r: string, i: number) => <li key={i}>{r}</li>)}
                  </ul>
                </div>
              )}
            </div>
          ) : null}
        </div>

        <div className="grid lg:grid-cols-3 gap-6">

          {/* Upload Section */}
          <div className="lg:col-span-1">
            <div className="bg-card border rounded-xl p-5 sticky top-20">
              <h2 className="font-bold text-lg mb-4 flex items-center gap-2">
                <Upload className="w-5 h-5 text-primary" />رفع ملفات جديدة
              </h2>

              <div className="mb-4">
                <label className="text-sm font-medium mb-2 block">التصنيف</label>
                <div className="grid grid-cols-2 gap-2">
                  {(Object.keys(categoryConfig) as Array<keyof typeof categoryConfig>).map(cat => {
                    const config = categoryConfig[cat];
                    const Icon = config.icon;
                    return (
                      <button key={cat} onClick={() => setUploadCategory(cat)}
                        className={`flex items-center gap-2 p-3 rounded-lg border text-sm transition-colors ${uploadCategory === cat ? "bg-primary text-primary-foreground border-primary" : "hover:bg-muted"}`}>
                        <Icon className="w-4 h-4" />{config.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {uploadCategory === "rulings" && (
                <div className="mb-4">
                  <label className="text-sm font-medium mb-2 block">نوع القضية</label>
                  <div className="grid grid-cols-3 gap-2">
                    {Object.entries(caseTypeLabels).map(([value, label]) => (
                      <button key={value} onClick={() => setUploadCaseType(value as any)}
                        className={`p-2 rounded-lg border text-sm transition-colors ${uploadCaseType === value ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}>
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Multi-file upload */}
              <input ref={fileInputRef} type="file" accept=".pdf,.doc,.docx" multiple onChange={handleFileUpload} className="hidden" />
              <button onClick={() => fileInputRef.current?.click()} disabled={isUploading}
                className="w-full border-2 border-dashed rounded-xl p-6 text-center hover:bg-muted transition-colors disabled:opacity-50">
                {isUploading ? (
                  <div className="flex flex-col items-center gap-2">
                    <Loader2 className="w-8 h-8 animate-spin text-primary" />
                    <span className="text-sm font-medium text-primary">
                      {uploadProgress.current} / {uploadProgress.total}
                    </span>
                    <span className="text-xs text-muted-foreground">جاري الرفع والمعالجة...</span>
                  </div>
                ) : (
                  <div className="flex flex-col items-center gap-2">
                    <Upload className="w-8 h-8 text-muted-foreground" />
                    <span className="text-sm font-medium">اختر ملفاً أو أكثر</span>
                    <span className="text-xs text-muted-foreground">PDF أو Word — يمكن اختيار عدة ملفات</span>
                  </div>
                )}
              </button>

              <div className="mt-4 pt-4 border-t space-y-1">
                <div className="text-sm text-muted-foreground">إجمالي الملفات: <span className="font-bold text-foreground">{documents.length}</span></div>
                {(Object.keys(categoryConfig) as Array<keyof typeof categoryConfig>).map(cat => {
                  const count = countByCategory(cat);
                  return count > 0 ? (
                    <div key={cat} className="flex justify-between text-xs text-muted-foreground">
                      <span>{categoryConfig[cat].label}</span><span>{count}</span>
                    </div>
                  ) : null;
                })}
              </div>
            </div>
          </div>

          {/* Documents List */}
          <div className="lg:col-span-2">
            <div className="bg-card border rounded-xl p-5">
              <div className="flex items-center justify-between mb-4">
                <h2 className="font-bold text-lg flex items-center gap-2">
                  <FileText className="w-5 h-5 text-primary" />
                  الملفات المرفوعة
                  <span className="text-sm font-normal text-muted-foreground">({displayedDocs.length})</span>
                </h2>
                <div className="flex items-center gap-2">
                  {selectedIds.size > 0 && (
                    <>
                      <span className="text-sm text-muted-foreground">{selectedIds.size} محدد</span>
                      <Button variant="destructive" size="sm" onClick={handleDeleteSelected} disabled={isDeletingMultiple} className="gap-1">
                        {isDeletingMultiple ? <Loader2 className="w-3 h-3 animate-spin" /> : <Trash2 className="w-3 h-3" />}
                        حذف المحدد
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setSelectedIds(new Set())}>
                        <X className="w-3 h-3" />
                      </Button>
                    </>
                  )}
                  <Button variant="ghost" size="icon" onClick={fetchDocuments} disabled={isLoading}>
                    <RefreshCw className={`w-4 h-4 ${isLoading ? "animate-spin" : ""}`} />
                  </Button>
                </div>
              </div>

              {/* Search */}
              <div className="relative mb-3">
                <Search className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                <Input placeholder="بحث عن ملف..." value={searchQuery} onChange={e => setSearchQuery(e.target.value)} className="pr-9" />
              </div>

              {/* Category filter */}
              <div className="flex gap-2 mb-3 flex-wrap">
                <button onClick={() => { setFilteredCategory("all"); setFilteredCaseType("all"); setSelectedIds(new Set()); }}
                  className={`px-3 py-1 rounded-full text-sm transition-colors ${filteredCategory === "all" ? "bg-primary text-primary-foreground" : "bg-muted hover:bg-muted/80"}`}>
                  الكل ({documents.length})
                </button>
                {(Object.keys(categoryConfig) as Array<keyof typeof categoryConfig>).map(cat => {
                  const count = countByCategory(cat);
                  return (
                    <button key={cat} onClick={() => { setFilteredCategory(cat); setFilteredCaseType("all"); setSelectedIds(new Set()); }}
                      className={`px-3 py-1 rounded-full text-sm transition-colors ${filteredCategory === cat ? "bg-primary text-primary-foreground" : "bg-muted hover:bg-muted/80"}`}>
                      {categoryConfig[cat].label} ({count})
                    </button>
                  );
                })}
              </div>

              {/* CaseType sub-filter */}
              {filteredCategory === "rulings" && (
                <div className="flex gap-2 mb-3 flex-wrap">
                  <button onClick={() => setFilteredCaseType("all")}
                    className={`px-3 py-1 rounded-full text-xs transition-colors ${filteredCaseType === "all" ? "bg-purple-600 text-white" : "bg-muted hover:bg-muted/80"}`}>
                    كل الاجتهادات
                  </button>
                  {Object.entries(caseTypeLabels).map(([value, label]) => (
                    <button key={value} onClick={() => setFilteredCaseType(value)}
                      className={`px-3 py-1 rounded-full text-xs transition-colors ${filteredCaseType === value ? "bg-purple-600 text-white" : "bg-muted hover:bg-muted/80"}`}>
                      {label}
                    </button>
                  ))}
                </div>
              )}

              {/* Select all bar */}
              {displayedDocs.length > 0 && (
                <div className="flex items-center gap-2 mb-2 px-1">
                  <button onClick={toggleSelectAll} className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors">
                    {selectedIds.size === displayedDocs.length && displayedDocs.length > 0
                      ? <CheckSquare className="w-4 h-4 text-primary" />
                      : <Square className="w-4 h-4" />}
                    تحديد الكل
                  </button>
                </div>
              )}

              {/* Documents */}
              {isLoading ? (
                <div className="flex items-center justify-center py-20">
                  <Loader2 className="w-8 h-8 animate-spin text-primary" />
                </div>
              ) : displayedDocs.length === 0 ? (
                <div className="text-center py-20 text-muted-foreground">
                  <FileText className="w-12 h-12 mx-auto mb-3 opacity-30" />
                  <p>لا توجد ملفات في هذا التصنيف</p>
                </div>
              ) : (
                <ScrollArea className="h-[600px]">
                  <div className="space-y-2 pl-2">
                    {displayedDocs.map(doc => {
                      const normCat = normalizeCategory(doc.category) as keyof typeof categoryConfig;
                      const config = categoryConfig[normCat] || categoryConfig["laws"];
                      const Icon = config.icon;
                      const isSelected = selectedIds.has(doc.id);
                      return (
                        <div key={doc.id}
                          className={`flex items-center gap-3 p-3 rounded-lg border transition-colors cursor-pointer ${isSelected ? "border-primary bg-primary/5" : "hover:bg-muted/50"}`}
                          onClick={() => toggleSelect(doc.id)}>
                          {/* Checkbox */}
                          <div className="flex-shrink-0">
                            {isSelected
                              ? <CheckSquare className="w-5 h-5 text-primary" />
                              : <Square className="w-5 h-5 text-muted-foreground" />}
                          </div>
                          <div className={`w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0 ${config.color}`}>
                            <Icon className="w-4 h-4" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-medium truncate">{doc.originalName || doc.filename}</p>
                            <div className="flex items-center gap-2 mt-0.5">
                              <span className={`text-xs px-2 py-0.5 rounded-full ${config.color}`}>{config.label}</span>
                              {doc.caseType && <span className="text-xs text-muted-foreground">{caseTypeLabels[doc.caseType] || doc.caseType}</span>}
                              <span className="text-xs text-muted-foreground">{doc.chunksCount} مقطع</span>
                            </div>
                          </div>
                          <Button variant="ghost" size="icon"
                            className="text-destructive hover:text-destructive hover:bg-destructive/10 flex-shrink-0"
                            onClick={e => { e.stopPropagation(); handleDelete(doc.id, doc.originalName || doc.filename); }}>
                            <Trash2 className="w-4 h-4" />
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                </ScrollArea>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
