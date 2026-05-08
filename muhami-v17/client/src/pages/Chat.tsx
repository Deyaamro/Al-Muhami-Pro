import { useState, useRef, useEffect } from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
// ScrollArea removed - using native scroll divs for proper scrollbar display
import { useIsMobile } from "@/hooks/useMobile";
import { Streamdown } from "streamdown";
import {
  Send,
  Plus,
  Trash2,
  MessageSquare,
  Scale,
  FileText,
  Loader2,
  X,
  Menu,
  LogOut,
  User,
  Paperclip,
  Briefcase,
  Upload,
  ChevronDown,
  Copy,
  Check,
  Gavel,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogClose,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "sonner";
import { Link } from "wouter";
import { MessageRating } from "@/components/MessageRating";

interface Message {
  id: number;
  role: "user" | "assistant";
  content: string;
  sources?: string[];
  files?: string[]; // أسماء الملفات المرفوعة
  createdAt: Date;
}

interface Conversation {
  id: number;
  title: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** تحديث شريط «المحامي يفكّر» من أحداث SSE (يتوافق مع chatStreamRoutes) */
function applyStreamProgressToThinking(data: unknown, setThinkingMessage: (s: string) => void): void {
  if (!data || typeof data !== "object") return;
  const d = data as Record<string, unknown>;
  if (d.type === "thinking" && typeof d.message === "string" && d.message.trim()) {
    setThinkingMessage(d.message);
    return;
  }
  if (d.type === "stage") {
    const stage = d.stage;
    if (stage === "context_search_started") {
      setThinkingMessage("🔎 جاري البحث في المكتبة القانونية...");
    } else if (stage === "context_preloaded") {
      const n = typeof d.count === "number" ? d.count : 0;
      const mode = d.mode === "petition" ? "للصياغة" : "للتحليل";
      setThinkingMessage(`📚 جُهّز ${n} مقطعاً من مكتبة النظام ${mode} — جاري تشغيل النموذج...`);
    } else if (stage === "fallback_non_stream") {
      setThinkingMessage("⚠️ إتمام الرد عبر المسار الاحتياطي...");
    } else if (stage === "model_stream_started") {
      setThinkingMessage("✍️ جاري كتابة الرد...");
    }
  }
}

async function consumeSSEStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  onEvent: (data: any) => void
) {
  const decoder = new TextDecoder();
  let pending = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    pending += decoder.decode(value, { stream: true });

    const frames = pending.split("\n\n");
    pending = frames.pop() || "";

    for (const frame of frames) {
      const lines = frame.split("\n");
      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        const payload = line.slice(6).trim();
        if (!payload) continue;
        try {
          onEvent(JSON.parse(payload));
        } catch {
          // Ignore malformed event payload and continue stream.
        }
      }
    }
  }
}

export default function Chat() {
  const { user, logout } = useAuth();
  const [selectedConversation, setSelectedConversation] = useState<number | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [inputMessage, setInputMessage] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [thinkingMessage, setThinkingMessage] = useState("");
  const isMobile = useIsMobile();
  const [sidebarOpen, setSidebarOpen] = useState(!isMobile);
  const [showCaseDialog, setShowCaseDialog] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [reasoningMode, setReasoningMode] = useState<"standard" | "advanced">("standard");
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Conversation search
  const [convSearch, setConvSearch] = useState("");
  // Auto-scroll control
  const [userScrolledUp, setUserScrolledUp] = useState(false);
  const [showScrollDown, setShowScrollDown] = useState(false);
  // Conversation quality tracking
  const [messageCount, setMessageCount] = useState(0);
  const sendLockRef = useRef(false);

  // Case form state
  const [caseForm, setCaseForm] = useState({
    clientName: "",
    caseNumber: "",
    year: new Date().getFullYear().toString(),
    caseType: "",
    description: "",
  });
  const [caseDialogTab, setCaseDialogTab] = useState<"case" | "pleading">("case");
  const [pleadingForm, setPleadingForm] = useState({
    caseType: "",
    role: "",
    court: "",
    includeRulings: true,
    facts: "",
    requests: "",
  });
  const [pleadingFiles, setPleadingFiles] = useState<Array<{ filename: string; base64: string }>>([]);
  const pleadingFileRef = useRef<HTMLInputElement>(null);
  const caseFilesInputRef = useRef<HTMLInputElement>(null);
  const sessionRecordsInputRef = useRef<HTMLInputElement>(null);
  const [caseFiles, setCaseFiles] = useState<File[]>([]);
  const [sessionRecords, setSessionRecords] = useState<File[]>([]);

  // tRPC queries and mutations
  const conversationsQuery = trpc.conversations.list.useQuery();
  const createConversation = trpc.conversations.create.useMutation();
  const deleteConversation = trpc.conversations.delete.useMutation();
  const getConversation = trpc.conversations.get.useQuery(
    { id: selectedConversation! },
    {
      enabled: !!selectedConversation,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      retry: false,
      staleTime: 30_000,
    }
  );
  const analyzeCase = trpc.chat.analyzeCase.useMutation();
  const analyzeFile = trpc.chat.analyzeFile.useMutation();

  // Load messages when conversation changes
  useEffect(() => {
    if (!getConversation.data) return;
    if (isLoading) return;

    const incoming = getConversation.data.messages.map((m: any) => ({
      ...m,
      sources: m.sources as string[] | undefined,
      createdAt: new Date(m.createdAt),
    })) as Message[];

    setMessages(prev => {
      // Guard against destructive empty refresh that can make chat "disappear".
      if (incoming.length === 0 && prev.length > 0) return prev;

      // Merge instead of replace to keep in-flight/local assistant messages.
      const map = new Map<string, Message>();
      for (const p of prev) {
        const key = `${p.role}|${p.content}|${new Date(p.createdAt).getTime()}`;
        map.set(key, p);
      }
      for (const m of incoming) {
        const key = `${m.role}|${m.content}|${new Date(m.createdAt).getTime()}`;
        map.set(key, m);
      }

      const merged = Array.from(map.values()).sort(
        (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
      );
      return merged;
    });
  }, [getConversation.data, isLoading]);

  // Smart auto-scroll - stops when user scrolls up
  useEffect(() => {
    if (userScrolledUp) return;
    const container = document.getElementById("messages-container");
    if (container) container.scrollTop = container.scrollHeight;
  }, [messages, userScrolledUp]);

  // Detect user scroll direction
  useEffect(() => {
    const container = document.getElementById("messages-container");
    if (!container) return;
    const handleScroll = () => {
      const distFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
      setUserScrolledUp(distFromBottom > 120);
      setShowScrollDown(distFromBottom > 120);
    };
    container.addEventListener("scroll", handleScroll, { passive: true });
    return () => container.removeEventListener("scroll", handleScroll);
  }, []);

  // Create new conversation
  const handleNewConversation = async () => {
    try {
      const result = await createConversation.mutateAsync({ title: "محادثة جديدة" });
      setSelectedConversation(result.id);
      setMessages([]);
      conversationsQuery.refetch();
    } catch (error) {
      toast.error("فشل إنشاء محادثة جديدة");
    }
  };

  // Delete conversation
  const handleDeleteConversation = async (id: number) => {
    try {
      await deleteConversation.mutateAsync({ id });
      if (selectedConversation === id) {
        setSelectedConversation(null);
        setMessages([]);
      }
      conversationsQuery.refetch();
      toast.success("تم حذف المحادثة بنجاح");
    } catch (error) {
      toast.error("فشل حذف المحادثة");
    }
  };

  // Send message with streaming
  // Rotate thinking messages during file analysis
  const startThinkingAnimation = () => {
    const messages = [
      "📄 جاري قراءة الملف...",
      "🔍 جاري تحليل المحتوى القانوني...",
      "⚖️ جاري البحث في القوانين والاجتهادات...",
      "✍️ جاري صياغة التحليل القانوني...",
      "📋 جاري مراجعة النتائج...",
    ];
    let i = 0;
    setThinkingMessage(messages[0]);
    const interval = setInterval(() => {
      i = (i + 1) % messages.length;
      setThinkingMessage(messages[i]);
    }, 3000);
    return () => clearInterval(interval);
  };

  const inputMessageRef = useRef(inputMessage);
  useEffect(() => { inputMessageRef.current = inputMessage; }, [inputMessage]);

  const handleSendMessage = async (overrideMessage?: string) => {
    if (sendLockRef.current) return;
    const messageToSend = overrideMessage || inputMessageRef.current;
    if ((!messageToSend.trim() && uploadedFiles.length === 0) || isLoading) return;
    sendLockRef.current = true;

    let conversationId = selectedConversation;

    // Create new conversation if none selected
    if (!conversationId) {
      try {
        const result = await createConversation.mutateAsync({ title: messageToSend.substring(0, 50) });
        conversationId = result.id;
        setSelectedConversation(conversationId);
        conversationsQuery.refetch();
      } catch (error) {
        toast.error("فشل إنشاء المحادثة");
        sendLockRef.current = false;
        return;
      }
    }

    // If files are uploaded, send them with the messag    // Save current input and files before clearing (for error recovery)
    const currentInput = inputMessage;
    const currentFiles = [...uploadedFiles];
    
    // Handle file uploads
    if (uploadedFiles.length > 0) {
      setIsLoading(true);
      try {
        // Create user message with file names
        const fileNames = uploadedFiles.map(f => f.filename).join(", ");
        const userMessageContent = inputMessage || `تحليل الملفات: ${fileNames}`;
        
        const userMessage: Message = {
          id: Date.now(),
          role: "user",
          content: userMessageContent,
          files: uploadedFiles.map(f => f.filename), // حفظ أسماء الملفات
          createdAt: new Date(),
        };
        setMessages(prev => [...prev, userMessage]);
        
        // Clear input and files immediately for better UX
        setInputMessage("");
        setUploadedFiles([]);

        // Analyze all files using endpoint
        toast.info('جاري قراءة الملف...', { duration: 30000, id: 'file-reading' });
        const stopThinking = startThinkingAnimation();
        const result = await analyzeFile.mutateAsync({
          conversationId,
          files: currentFiles.map(f => ({
            fileContent: f.base64,
            filename: f.filename,
          })),
          userMessage: currentInput,
          reasoningMode,
        });

        const assistantMessage: Message = {
          id: Date.now() + 1,
          role: "assistant",
          content: result.response,
          sources: result.sources.map((s: any) => s.filename),
          createdAt: new Date(),
        };

        setMessages(prev => [...prev, assistantMessage]);
        conversationsQuery.refetch();
        toast.success("تم تحليل الملفات ✅");
      } catch (error: any) {
        console.error("[File Analysis Error]", error);
        
        // Check if it's a JSON parse error (HTML response)
        if (error.message && error.message.includes("is not valid JSON")) {
          toast.error("حدث خطأ في الاتصال بالخادم. يرجى إعادة المحاولة.");
        } else if (error.message && error.message.includes("timeout")) {
          toast.error("الطلب استغرق وقتاً طويلاً. يرجى تقليل حجم الملف أو إعادة المحاولة.");
        } else {
          toast.error(error.message || "فشل تحليل الملفات");
        }
        
        // Restore files so user can retry
        setUploadedFiles(currentFiles);
        setInputMessage(currentInput);
      } finally {
        setIsLoading(false);
        sendLockRef.current = false;
      }
      return;
    }

    const userMessage: Message = {
      id: Date.now(),
      role: "user",
      content: messageToSend,
      createdAt: new Date(),
    };

    setMessages(prev => [...prev, userMessage]);
    const currentMessage = messageToSend;
    setInputMessage("");
    setIsLoading(true);
    setThinkingMessage("جاري البحث في المصادر القانونية...");

    // Create assistant message placeholder
    const assistantMessageId = Date.now() + 1;
    const assistantMessage: Message = {
      id: assistantMessageId,
      role: "assistant",
      content: "",
      createdAt: new Date(),
    };
    setMessages(prev => [...prev, assistantMessage]);

    try {
      // Use streaming endpoint
      console.log('[Chat] Sending message:', currentMessage);
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 120000);
      const response = await fetch("/api/chat/stream", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          conversationId,
          message: currentMessage,
          reasoningMode,
        }),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      console.log('[Chat] Response status:', response.status);
      if (!response.ok) {
        const errorText = await response.text();
        console.error('[Chat] Error response:', errorText);
        throw new Error("فشل الاتصال بالخادم");
      }

      const reader = response.body?.getReader();
      let fullContent = "";
      let sources: string[] = [];

      if (reader) {
        let streamError: string | null = null;
        await consumeSSEStream(reader, (data) => {
          applyStreamProgressToThinking(data, setThinkingMessage);
          if (data.type === "chunk") {
            fullContent += data.content || "";
            setMessages(prev => prev.map(msg =>
              msg.id === assistantMessageId
                ? { ...msg, content: fullContent }
                : msg
            ));
          } else if (data.type === "sources") {
            sources = data.sources || [];
            setMessages(prev => prev.map(msg =>
              msg.id === assistantMessageId
                ? { ...msg, sources }
                : msg
            ));
          } else if (data.type === "error") {
            streamError = data.error || "حدث خطأ في البث";
          }
        });
        if (streamError) throw new Error(streamError);
      }

      if (!fullContent.trim()) {
        throw new Error("لم يصل رد من الخادم لهذه الرسالة، يرجى إعادة المحاولة.");
      }

      // Only refetch conversation list (sidebar), NOT the messages
      // to avoid overwriting our local state which already has the response
      conversationsQuery.refetch();
    } catch (error: any) {
      toast.error(error.message || "فشل إرسال الرسالة");
      // Remove failed assistant message
      setMessages(prev => prev.filter(msg => msg.id !== assistantMessageId));
    } finally {
      setIsLoading(false);
      setThinkingMessage("");
      sendLockRef.current = false;
      inputRef.current?.focus();
    }
  };

  // State to store multiple uploaded files (max 6)
  const [uploadedFiles, setUploadedFiles] = useState<Array<{base64: string, filename: string, type: string}>>([]);

  // Handle file upload - ONLY save, NO automatic analysis
  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target?.files;
    if (!files || files.length === 0) return;

    const allowedTypes = ['application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'];
    const filesToProcess = Array.from(files);

    // التحقق من الحد الأقصى
    if (uploadedFiles.length + filesToProcess.length > 6) {
      toast.error(`يمكنك رفع ${6 - uploadedFiles.length} ملف إضافي فقط (الحد الأقصى 6)`);
      return;
    }

    setIsUploading(true);
    let addedCount = 0;

    for (const file of filesToProcess) {
      // التحقق من نوع الملف
      if (!allowedTypes.includes(file.type)) {
        toast.error(`${file.name}: يرجى رفع ملف PDF أو Word فقط`);
        continue;
      }

      // التحقق من الحجم
      if (file.size > 10 * 1024 * 1024) {
        toast.error(`${file.name}: حجم الملف كبير جداً (الحد 10MB)`);
        continue;
      }

      try {
        await new Promise<void>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = async (e) => {
            try {
              const arrayBuffer = e.target?.result as ArrayBuffer;
              const base64 = btoa(
                new Uint8Array(arrayBuffer).reduce(
                  (data, byte) => data + String.fromCharCode(byte),
                  ''
                )
              );
              setUploadedFiles(prev => [...prev, {
                base64,
                filename: file.name,
                type: file.type
              }]);
              addedCount++;
              resolve();
            } catch (err: any) {
              reject(err);
            }
          };
          reader.onerror = () => reject(new Error("فشل قراءة الملف"));
          reader.readAsArrayBuffer(file);
        });
      } catch (error: any) {
        toast.error(`${file.name}: ${error.message || "فشل رفع الملف"}`);
      }
    }

    setIsUploading(false);

    // Reset input so same files can be selected again
    if (event.target) event.target.value = "";

    if (addedCount > 0) {
      toast.success(addedCount === 1
        ? `تم إضافة الملف بنجاح`
        : `تم إضافة ${addedCount} ملفات بنجاح`
      );
    }
  };

  // Handle case submission
  const handleCaseSubmit = async () => {
    if (!caseForm.clientName || !caseForm.caseNumber) {
      toast.error("يرجى ملء الحقول المطلوبة");
      return;
    }

    setShowCaseDialog(false);
    setIsLoading(true);

    try {
      let conversationId = selectedConversation;
      if (!conversationId) {
        const result = await createConversation.mutateAsync({ 
          title: `قضية ${caseForm.caseNumber}/${caseForm.year} - ${caseForm.clientName}` 
        });
        conversationId = result.id;
        setSelectedConversation(conversationId);
        conversationsQuery.refetch();
      }

      const caseDescription = `
📋 ملف قضية جديدة:
👤 اسم الموكل: ${caseForm.clientName}
📁 رقم القضية: ${caseForm.caseNumber}/${caseForm.year}
📌 نوع القضية: ${caseForm.caseType || "غير محدد"}

📝 تفاصيل القضية:
${caseForm.description}

يرجى تحليل هذه القضية وتقديم:
1. الدفوع القانونية الممكنة
2. الثغرات والنقاط الضعيفة
3. المواد القانونية ذات الصلة
4. التوصيات للتعامل مع القضية
      `.trim();

      const userMessage: Message = {
        id: Date.now(),
        role: "user",
        content: caseDescription,
        createdAt: new Date(),
      };
      setMessages(prev => [...prev, userMessage]);

      const result = await analyzeCase.mutateAsync({
        conversationId,
        caseText: caseDescription,
        reasoningMode,
      });

      const assistantMessage: Message = {
        id: Date.now() + 1,
        role: "assistant",
        content: result.response,
        sources: result.sources.map((s: any) => s.filename),
        createdAt: new Date(),
      };

      setMessages(prev => [...prev, assistantMessage]);
      conversationsQuery.refetch();

      // Reset form
      setCaseForm({
        clientName: "",
        caseNumber: "",
        year: new Date().getFullYear().toString(),
        caseType: "",
        description: "",
      });
    } catch (error) {
      toast.error("فشل تحليل القضية");
    } finally {
      setIsLoading(false);
    }
  };

  // Handle pleading mode submission
  const handlePleadingSubmit = async () => {
    if (pleadingFiles.length === 0 && !pleadingForm.facts) {
      toast.error("يرجى رفع ملفات القضية أو كتابة الوقائع");
      return;
    }
    if (!pleadingForm.requests) {
      toast.error("يرجى كتابة طلباتك من المحكمة");
      return;
    }
    setShowCaseDialog(false);
    setIsLoading(true);

    try {
      let conversationId = selectedConversation;
      if (!conversationId) {
        const result = await createConversation.mutateAsync({ title: `مرافعة ${pleadingForm.role || "قانونية"}` });
        conversationId = result.id;
        setSelectedConversation(conversationId);
        conversationsQuery.refetch();
      }

      const prompt = `⚖️ طلب إعداد مرافعة قانونية كاملة
👤 دور الموكل: ${pleadingForm.role || "غير محدد"}
🏛️ المحكمة: ${pleadingForm.court || "غير محددة"}
📋 دمج قرارات النقض: ${pleadingForm.includeRulings ? "نعم" : "لا"}
${pleadingForm.facts ? `\n📝 وقائع إضافية:\n${pleadingForm.facts}` : ""}
\n📋 الطلبات من المحكمة:\n${pleadingForm.requests}

المطلوب: اكتب مرافعة ختامية قانونية كاملة واحترافية وفق النماذج الفلسطينية المعتمدة بأسلوب الفقرة المتصلة.`.trim();

      const userMessage: Message = { id: Date.now(), role: "user", content: prompt, createdAt: new Date() };
      setMessages(prev => [...prev, userMessage]);

      // إذا كانت هناك ملفات مرفوعة — استخدم analyzeFile
      if (pleadingFiles.length > 0) {
        const stopThinking = startThinkingAnimation();
        const result = await analyzeFile.mutateAsync({
          conversationId,
          files: pleadingFiles.map(f => ({ fileContent: f.base64, filename: f.filename })),
          userMessage: prompt,
          reasoningMode,
        });
        stopThinking();
        setMessages(prev => [...prev, { id: Date.now() + 1, role: "assistant", content: result.response, sources: result.sources?.map((s: any) => s.filename), createdAt: new Date() }]);
        conversationsQuery.refetch();
        setPleadingFiles([]);
        setPleadingForm({ caseType: "", role: "", court: "", includeRulings: true, facts: "", requests: "" });
        return;
      }

      // بدون ملفات — استخدم streaming
      setThinkingMessage("جاري البحث في المصادر القانونية...");
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 120000);
      const response = await fetch("/api/chat/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId, message: prompt, reasoningMode }),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      if (!response.ok) throw new Error("فشل الاتصال");

      const reader = response.body?.getReader();
      let fullContent = "";
      const assistantId = Date.now() + 1;
      setMessages(prev => [...prev, { id: assistantId, role: "assistant", content: "", createdAt: new Date() }]);

      if (reader) {
        let streamError: string | null = null;
        await consumeSSEStream(reader, (data) => {
          applyStreamProgressToThinking(data, setThinkingMessage);
          if (data.type === "chunk") {
            fullContent += data.content || "";
            setMessages(prev => prev.map(m => m.id === assistantId ? { ...m, content: fullContent } : m));
          } else if (data.type === "sources") {
            setMessages(prev => prev.map(m => m.id === assistantId ? { ...m, sources: data.sources } : m));
          } else if (data.type === "error") {
            streamError = data.error || "حدث خطأ في البث";
          }
        });
        if (streamError) throw new Error(streamError);
      }

      if (!fullContent.trim()) {
        throw new Error("لم يصل رد من الخادم لهذه الرسالة، يرجى إعادة المحاولة.");
      }
      conversationsQuery.refetch();
      setPleadingForm({ caseType: "", role: "", court: "", includeRulings: true, facts: "", requests: "" });
    } catch (error) {
      toast.error("فشل إعداد المرافعة");
    } finally {
      setIsLoading(false);
      setThinkingMessage("");
    }
  };

  return (
    <div className="flex h-screen bg-background overflow-hidden">
      {/* Hidden file input - multiple files supported */}
      <input
        type="file"
        ref={fileInputRef}
        onChange={handleFileUpload}
        accept=".pdf,.doc,.docx"
        multiple
        className="hidden"
      />

      {/* Sidebar */}
      <div
        className={`${
          sidebarOpen ? "w-72" : "w-0"
        } transition-all duration-300 bg-sidebar text-sidebar-foreground flex flex-col h-screen overflow-hidden`}
      >
        {/* Sidebar Header */}
        <div className="p-4 border-b border-sidebar-border">
          <Link href="/">
            <div className="flex items-center gap-3 mb-4 cursor-pointer hover:opacity-80 transition-opacity">
              <Scale className="w-8 h-8 text-primary" />
              <h1 className="text-xl font-bold text-primary">المحامي</h1>
            </div>
          </Link>
          <Button
            onClick={handleNewConversation}
            className="w-full bg-primary text-primary-foreground hover:bg-primary/90 mb-2"
          >
            <Plus className="w-4 h-4 ml-2" />
            محادثة جديدة
          </Button>
          <Button
            onClick={() => setShowCaseDialog(true)}
            variant="outline"
            className="w-full border-primary text-primary hover:bg-primary/10"
          >
            <Briefcase className="w-4 h-4 ml-2" />
            إضافة قضية
          </Button>
        </div>

        {/* Conversations List */}
        <div className="flex-1 flex flex-col overflow-hidden">
          {/* Search bar */}
          <div className="px-2 pt-2 pb-1">
            <div className="relative">
              <input
                type="text"
                value={convSearch}
                onChange={e => setConvSearch(e.target.value)}
                placeholder="بحث في المحادثات..."
                className="w-full text-xs py-1.5 px-3 pr-8 rounded-lg border bg-background/50 focus:outline-none focus:border-primary"
              />
              <span className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground text-xs">🔍</span>
            </div>
          </div>
          <div className="flex-1 p-2 overflow-y-auto" style={{ scrollbarWidth: 'thin', scrollbarColor: 'oklch(0.78 0.15 85 / 0.4) transparent' }}>
          {(convSearch
            ? conversationsQuery.data?.filter((c: any) => (c.title || "").toLowerCase().includes(convSearch.toLowerCase()))
            : conversationsQuery.data
          )?.map((conv: any) => (
            <div
              key={conv.id}
              className={`group flex items-center gap-2 p-3 rounded-lg cursor-pointer mb-1 transition-colors ${
                selectedConversation === conv.id
                  ? "bg-sidebar-accent text-sidebar-accent-foreground"
                  : "hover:bg-sidebar-accent/50"
              }`}
              onClick={() => { setMessages([]); setSelectedConversation(conv.id); if (isMobile) setSidebarOpen(false); }}
            >
              <MessageSquare className="w-4 h-4 shrink-0" />
              <span className="flex-1 truncate text-sm">{conv.title || "محادثة جديدة"}</span>
              <Button
                variant="ghost"
                size="icon"
                className="opacity-0 group-hover:opacity-100 h-6 w-6 text-destructive hover:text-destructive"
                onClick={(e) => {
                  e.stopPropagation();
                  handleDeleteConversation(conv.id);
                }}
              >
                <Trash2 className="w-3 h-3" />
              </Button>
            </div>
          ))}
          </div>
        </div>

        {/* User Section */}
        {user && (
          <div className="p-4 border-t border-sidebar-border">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" className="w-full justify-start gap-2 text-sidebar-foreground">
                  <User className="w-4 h-4" />
                  <span className="truncate">{user.name || user.email}</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuItem onClick={() => logout()} className="text-destructive">
                  <LogOut className="w-4 h-4 ml-2" />
                  تسجيل الخروج
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </div>

      {/* Main Chat Area */}
      <div className="flex-1 flex flex-col overflow-hidden">
        {/* Chat Header */}
        <div className="h-14 border-b flex items-center px-4 gap-4 bg-card">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setSidebarOpen(!sidebarOpen)}
          >
            <Menu className="w-5 h-5" />
          </Button>
          <h2 className="font-semibold">
            {selectedConversation
              ? conversationsQuery.data?.find((c: any) => c.id === selectedConversation)?.title || "محادثة جديدة"
              : "ابدأ محادثة جديدة"}
          </h2>
        </div>

        {/* Messages Area */}
        <div id="messages-container" className="flex-1 p-4 overflow-y-auto custom-scrollbar" style={{ scrollbarWidth: 'thin', scrollbarColor: 'oklch(0.78 0.15 85 / 0.3) transparent' }}>
          {messages.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center p-8">
              <Scale className="w-16 h-16 text-primary mb-4" />
              <h2 className="text-2xl font-bold mb-2">مرحباً بك في المحامي 👋</h2>
              <p className="text-muted-foreground mb-6 max-w-md">
                أول موقع ذكاء اصطناعي متخصص في القانون الفلسطيني.
                اسألني عن أي موضوع قانوني أو ارفع ملفاً للتحليل.
              </p>

              {/* Suggested Questions */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-2xl w-full mb-6">
                {[
                  { icon: "⚖️", text: "ما هي مدة التقادم في القضايا المدنية وفق القانون الفلسطيني؟" },
                  { icon: "🏛️", text: "أريد قرار نقض عن قضية فصل تعسفي من عمل" },
                  { icon: "📄", text: "اكتب لي لائحة دعوى مدنية لاسترداد دين" },
                  { icon: "🛡️", text: "ما هي الدفوع الشكلية التي يمكن إثارتها في القضايا الجزائية؟" },
                  { icon: "📋", text: "اشرح لي أركان جريمة الاحتيال وعقوبتها" },
                  { icon: "🔍", text: "ما هي إجراءات رفع دعوى استئناف أمام محكمة الاستئناف؟" },
                ].map((q, i) => (
                  <button
                    key={i}
                    onClick={async () => {
                      setInputMessage(q.text);
                      setTimeout(() => handleSendMessage(q.text), 50);
                    }}
                    className="text-right p-3 rounded-xl border border-border bg-card hover:border-primary hover:bg-primary/5 transition-all text-sm text-foreground group"
                  >
                    <span className="ml-2">{q.icon}</span>
                    <span className="group-hover:text-primary transition-colors">{q.text}</span>
                  </button>
                ))}
              </div>

              <div className="flex gap-3 flex-wrap justify-center">
                <Button
                  variant="outline"
                  onClick={() => fileInputRef.current?.click()}
                  className="gap-2"
                >
                  <Upload className="w-4 h-4" />
                  رفع ملف للتحليل
                </Button>
                <Button
                  variant="outline"
                  onClick={() => setShowCaseDialog(true)}
                  className="gap-2"
                >
                  <Briefcase className="w-4 h-4" />
                  إضافة قضية
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-6 max-w-3xl mx-auto py-4">
              {messages.map((message) => (
                <div key={message.id} className={`flex gap-3 ${message.role === "user" ? "flex-row-reverse" : "flex-row"}`}>
                  
                  {/* Avatar */}
                  <div className={`flex-shrink-0 w-8 h-8 rounded-full flex items-center justify-center text-sm font-bold ${
                    message.role === "user"
                      ? "bg-primary text-primary-foreground"
                      : "bg-sidebar text-primary border border-primary/30"
                  }`}>
                    {message.role === "user" ? "أ" : "⚖"}
                  </div>

                  {/* Message Content */}
                  <div className={`flex-1 min-w-0 ${message.role === "user" ? "flex flex-col items-end" : ""}`}>
                    
                    {/* Label */}
                    <div className={`text-xs text-muted-foreground mb-1 ${message.role === "user" ? "text-right" : "text-right"}`}>
                      {message.role === "user" ? "أنت" : "المحامي الذكي"}
                    </div>

                    {/* Bubble */}
                    <div className={`relative group rounded-2xl px-4 py-3 ${
                      message.role === "user"
                        ? "bg-primary text-primary-foreground rounded-tr-none max-w-[85%]"
                        : "bg-card border border-border rounded-tl-none w-full"
                    }`} style={{ direction: "rtl", textAlign: "right" }}>

                      {message.role === "assistant" ? (
                        <div className="prose prose-sm max-w-none text-foreground">
                          <Streamdown>{message.content}</Streamdown>
                        </div>
                      ) : (
                        <div>
                          {/* Show uploaded files preview in message */}
                          {message.files && message.files.length > 0 && (
                            <div className="mb-2 flex flex-wrap gap-1">
                              {message.files.map((f: string, i: number) => (
                                <span key={i} className="inline-flex items-center gap-1 px-2 py-1 bg-white/20 rounded-lg text-xs border border-white/30">
                                  <FileText className="w-3 h-3" />
                                  {f}
                                </span>
                              ))}
                            </div>
                          )}
                          <p className="whitespace-pre-wrap text-sm leading-relaxed">{message.content}</p>
                        </div>
                      )}

                      {/* Sources */}
                      {message.sources && message.sources.length > 0 && (
                        <div className="mt-3 pt-3 border-t border-border/50 text-xs text-muted-foreground">
                          <div className="flex items-center gap-1 mb-2">
                            <Scale className="w-3 h-3 text-primary" />
                            <span className="font-semibold text-primary">المصادر القانونية:</span>
                          </div>
                          <div className="flex flex-wrap gap-1">
                            {message.sources.map((source, idx) => (
                              <span key={idx} className="inline-flex items-center gap-1 px-2 py-1 bg-primary/10 text-primary rounded-lg text-[11px] border border-primary/20">
                                <FileText className="w-3 h-3" />
                                {source}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Copy button + quality indicator for assistant messages */}
                      {message.role === "assistant" && (
                        <div className="flex items-center justify-between mt-3 pt-2 border-t border-border/30">
                          <div className="flex items-center gap-2">
                            <MessageRating messageId={message.id} />
                            {/* Quality indicator */}
                            {message.sources && message.sources.length > 0 ? (
                              <span className="text-[10px] text-green-600 bg-green-50 px-2 py-0.5 rounded-full border border-green-200">
                                ✓ مستند لـ {message.sources.length} مصدر
                              </span>
                            ) : (
                              <span className="text-[10px] text-amber-600 bg-amber-50 px-2 py-0.5 rounded-full border border-amber-200">
                                ⚠ رد عام — تحقق من المصادر
                              </span>
                            )}
                          </div>
                          <button
                            onClick={() => {
                              navigator.clipboard.writeText(message.content);
                              const btn = document.getElementById(`copy-${message.id}`);
                              if (btn) { btn.textContent = "✓ تم النسخ"; setTimeout(() => { if(btn) btn.textContent = "نسخ"; }, 2000); }
                            }}
                            id={`copy-${message.id}`}
                            className="text-xs text-muted-foreground hover:text-primary transition-colors px-2 py-1 rounded hover:bg-primary/10"
                          >
                            نسخ
                          </button>
                        </div>
                      )}

                      {/* Smart next-step suggestion after assistant reply */}
                      {message.role === "assistant" && messages[messages.length - 1]?.id === message.id && !isLoading && (
                        <div className="mt-3 pt-2 border-t border-border/20">
                          <p className="text-[11px] text-muted-foreground mb-2">اقتراحات للمتابعة:</p>
                          <div className="flex flex-wrap gap-2">
                            {/* Suggest ruling if not already about rulings */}
                            {!/(قرار نقض|اجتهاد)/i.test(message.content) && (
                              <button
                                onClick={() => setInputMessage("هل يوجد قرار نقض مشابه يدعم هذا الموقف؟")}
                                className="text-[11px] px-2 py-1 rounded-lg border border-primary/30 text-primary hover:bg-primary/10 transition-colors"
                              >
                                🏛️ قرار نقض داعم
                              </button>
                            )}
                            {/* Suggest petition if long analysis */}
                            {messages.filter(m => m.role === "assistant").length >= 2 && !/(لائحة|مرافعة)/i.test(message.content) && (
                              <button
                                onClick={() => setInputMessage("اكتب لي لائحة قانونية بناءً على هذا التحليل")}
                                className="text-[11px] px-2 py-1 rounded-lg border border-primary/30 text-primary hover:bg-primary/10 transition-colors"
                              >
                                📄 صياغة لائحة
                              </button>
                            )}
                            {/* Suggest defenses */}
                            {!/(الدفوع|دفع قانوني)/i.test(message.content) && (
                              <button
                                onClick={() => setInputMessage("ما هي الدفوع القانونية التي يمكن إثارتها في هذه القضية؟")}
                                className="text-[11px] px-2 py-1 rounded-lg border border-primary/30 text-primary hover:bg-primary/10 transition-colors"
                              >
                                🛡️ الدفوع القانونية
                              </button>
                            )}
                            {/* Word export - ONLY after long conversation (5+ messages) */}
                            {messages.filter(m => m.role === "assistant").length >= 3 && /(لائحة|مرافعة|استئناف|دعوى)/i.test(message.content) && (
                              <button
                                onClick={() => {
                                  const blob = new Blob([message.content], { type: 'text/plain;charset=utf-8' });
                                  const url = URL.createObjectURL(blob);
                                  const a = document.createElement('a');
                                  a.href = url;
                                  a.download = `محامي-${Date.now()}.txt`;
                                  a.click();
                                  URL.revokeObjectURL(url);
                                  toast.success("تم تنزيل الملف");
                                }}
                                className="text-[11px] px-2 py-1 rounded-lg border border-green-500/30 text-green-700 hover:bg-green-50 transition-colors"
                              >
                                ⬇️ تنزيل النص
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ))}

              {/* Typing indicator */}
              {isLoading && (
                <div className="flex gap-3 flex-row">
                  <div className="flex-shrink-0 w-8 h-8 rounded-full flex items-center justify-center bg-sidebar text-primary border border-primary/30 text-sm">
                    ⚖
                  </div>
                  <div className="flex-1">
                    <div className="text-xs text-muted-foreground mb-1">المحامي الذكي</div>
                    <div className="bg-card border border-border rounded-2xl rounded-tl-none px-4 py-3 inline-flex items-center gap-3">
                      <div className="flex gap-1">
                        <span className="typing-dot w-2 h-2 bg-primary rounded-full"></span>
                        <span className="typing-dot w-2 h-2 bg-primary rounded-full"></span>
                        <span className="typing-dot w-2 h-2 bg-primary rounded-full"></span>
                      </div>
                      <span className="text-xs text-muted-foreground">
                        {thinkingMessage || "جاري البحث في المصادر القانونية..."}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              <div ref={messagesEndRef} />
            </div>
          )}
        </div>

        {/* Scroll to bottom button */}
        {showScrollDown && (
          <div className="absolute bottom-24 left-1/2 -translate-x-1/2 z-20">
            <button
              onClick={() => {
                const container = document.getElementById("messages-container");
                if (container) container.scrollTop = container.scrollHeight;
                setUserScrolledUp(false);
                setShowScrollDown(false);
              }}
              className="flex items-center gap-2 bg-primary text-primary-foreground px-4 py-2 rounded-full shadow-lg text-sm hover:bg-primary/90 transition-all"
            >
              <ChevronDown className="w-4 h-4" />
              انتقل للأسفل
            </button>
          </div>
        )}

        {/* Input Area */}
        <div className="p-4 border-t bg-card sticky bottom-0 z-10">
          <div className="max-w-4xl mx-auto">
            <div className="mb-2 flex items-center justify-end gap-2 text-xs">
              <span className="text-muted-foreground">نمط التفكير:</span>
              <select
                value={reasoningMode}
                onChange={(e) => setReasoningMode(e.target.value as "standard" | "advanced")}
                className="rounded-md border bg-background px-2 py-1 text-xs"
                disabled={isLoading}
              >
                <option value="standard">عادي (أسرع)</option>
                <option value="advanced">متقدم (أدق وأبطأ)</option>
              </select>
            </div>
            {/* Uploaded Files Preview */}
            {uploadedFiles.length > 0 && (
              <div className="mb-3 flex flex-wrap gap-2">
                {uploadedFiles.map((file, index) => (
                  <div
                    key={index}
                    className="flex items-center gap-2 px-3 py-2 bg-slate-100 dark:bg-slate-800 rounded-lg text-sm"
                    style={{ direction: 'rtl', textAlign: 'right' }}
                  >
                    <button
                      onClick={() => setUploadedFiles(prev => prev.filter((_, i) => i !== index))}
                      className="text-gray-500 hover:text-red-500"
                    >
                      <X className="w-4 h-4" />
                    </button>
                    <div className="flex flex-col items-end">
                      <span className="font-medium truncate max-w-[200px]">{file.filename}</span>
                      <span className="text-xs text-red-600 font-semibold flex items-center gap-1">
                        <FileText className="w-3 h-3" />
                        {file.type.includes('pdf') ? 'PDF' : 'Word'}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
            
            <div className="flex gap-2">
            <Button
              variant="outline"
              size="icon"
              onClick={() => fileInputRef.current?.click()}
              disabled={isUploading}
              title="رفع ملف للتحليل"
            >
              {isUploading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Paperclip className="w-4 h-4" />
              )}
            </Button>
            <Input
              ref={inputRef}
              value={inputMessage}
              onChange={(e) => setInputMessage(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && handleSendMessage()}
              placeholder="اكتب سؤالك القانوني هنا..."
              className="flex-1"
              disabled={isLoading}
            />
            <Button
              onClick={() => handleSendMessage()}
              disabled={(!inputMessage.trim() && uploadedFiles.length === 0) || isLoading}
              className="bg-primary text-primary-foreground hover:bg-primary/90"
            >
              {isLoading ? (
                <span className="flex gap-0.5 items-center">
                  <span className="typing-dot w-1.5 h-1.5 bg-white rounded-full"></span>
                  <span className="typing-dot w-1.5 h-1.5 bg-white rounded-full"></span>
                  <span className="typing-dot w-1.5 h-1.5 bg-white rounded-full"></span>
                </span>
              ) : (
                <Send className="w-4 h-4" />
              )}
            </Button>
            </div>
          </div>
        </div>
      </div>

      {/* Case Dialog */}
      <Dialog open={showCaseDialog} onOpenChange={setShowCaseDialog}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogClose className="absolute left-4 top-4 rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100">
            <X className="h-4 w-4" />
            <span className="sr-only">إغلاق</span>
          </DialogClose>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Briefcase className="w-5 h-5 text-primary" />
              إضافة ملف قضية جديدة
            </DialogTitle>
          </DialogHeader>

          {/* Tabs: Case Info / Pleading Mode */}
          <div className="flex gap-2 mt-2 mb-4 border-b">
            <button
              onClick={() => setCaseDialogTab("case")}
              className={`pb-2 px-3 text-sm font-medium border-b-2 transition-colors ${caseDialogTab === "case" ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"}`}
            >
              📋 بيانات القضية
            </button>
            <button
              onClick={() => setCaseDialogTab("pleading")}
              className={`pb-2 px-3 text-sm font-medium border-b-2 transition-colors ${caseDialogTab === "pleading" ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"}`}
            >
              ⚖️ وضع المرافعة
            </button>
          </div>

          {/* TAB 1: Case Info (original) */}
          {caseDialogTab === "case" && (
          <div className="space-y-4">
            <div>
              <label className="text-sm font-medium mb-1 block">اسم الموكل *</label>
              <Input
                value={caseForm.clientName}
                onChange={(e) => setCaseForm({ ...caseForm, clientName: e.target.value })}
                placeholder="مثال: شركة النجاح التجارية"
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="text-sm font-medium mb-1 block">رقم القضية *</label>
                <Input
                  value={caseForm.caseNumber}
                  onChange={(e) => setCaseForm({ ...caseForm, caseNumber: e.target.value })}
                  placeholder="123"
                />
              </div>
              <div>
                <label className="text-sm font-medium mb-1 block">السنة</label>
                <Input
                  value={caseForm.year}
                  onChange={(e) => setCaseForm({ ...caseForm, year: e.target.value })}
                  placeholder="2024"
                />
              </div>
            </div>
            <div>
              <label className="text-sm font-medium mb-1 block">نوع القضية</label>
              <Input
                value={caseForm.caseType}
                onChange={(e) => setCaseForm({ ...caseForm, caseType: e.target.value })}
                placeholder="مثال: مدنية، جزائية، تجارية..."
              />
            </div>
            <div>
              <label className="text-sm font-medium mb-1 block">تفاصيل القضية</label>
              <textarea
                value={caseForm.description}
                onChange={(e) => setCaseForm({ ...caseForm, description: e.target.value })}
                placeholder="اشرح تفاصيل القضية بالكامل..."
                className="w-full min-h-[150px] p-3 rounded-md border bg-background resize-none"
              />
            </div>
            
            <div className="grid grid-cols-2 gap-4">
              <div>
                <input ref={caseFilesInputRef} type="file" accept=".pdf,.doc,.docx" multiple
                  onChange={(e) => { const files = Array.from(e.target.files || []); setCaseFiles(prev => [...prev, ...files]); }}
                  className="hidden" />
                <Button type="button" variant="outline" onClick={() => caseFilesInputRef.current?.click()} className="w-full gap-2">
                  <Upload className="w-4 h-4" />رفع ملفات القضية
                </Button>
                {caseFiles.length > 0 && <p className="text-xs text-muted-foreground mt-1">{caseFiles.length} ملف محدد</p>}
              </div>
              <div>
                <input ref={sessionRecordsInputRef} type="file" accept=".pdf,.doc,.docx" multiple
                  onChange={(e) => { const files = Array.from(e.target.files || []); setSessionRecords(prev => [...prev, ...files]); }}
                  className="hidden" />
                <Button type="button" variant="outline" onClick={() => sessionRecordsInputRef.current?.click()} className="w-full gap-2">
                  <FileText className="w-4 h-4" />رفع محاضر الجلسات
                </Button>
                {sessionRecords.length > 0 && <p className="text-xs text-muted-foreground mt-1">{sessionRecords.length} محضر محدد</p>}
              </div>
            </div>

            <Button onClick={handleCaseSubmit} disabled={!caseForm.clientName || !caseForm.caseNumber || isLoading} className="w-full bg-primary text-primary-foreground">
              {isLoading ? <><Loader2 className="w-4 h-4 animate-spin ml-2" />جاري التحليل...</> : "تفعيل ملف القضية"}
            </Button>
          </div>
          )}

          {/* TAB 2: Pleading Mode */}
          {caseDialogTab === "pleading" && (
          <div className="space-y-5">
            <p className="text-sm text-muted-foreground">يمكنك رفع ملفات القضية (لائحة دعوى، جوابية...) أو كتابة الوقائع يدوياً.</p>

            {/* File Upload for Pleading */}
            <div className="border-2 border-dashed border-muted rounded-lg p-4">
              <div className="text-center">
                <Upload className="w-6 h-6 mx-auto mb-2 text-muted-foreground" />
                <p className="text-sm font-medium mb-1">رفع ملفات القضية (اختياري)</p>
                <p className="text-xs text-muted-foreground mb-3">لائحة دعوى، لائحة جوابية، أحكام...</p>
                <input
                  ref={pleadingFileRef}
                  type="file"
                  accept=".pdf,.doc,.docx"
                  multiple
                  className="hidden"
                  onChange={async (e) => {
                    const files = Array.from(e.target.files || []);
                    const processed = await Promise.all(files.map(async f => {
                      const buffer = await f.arrayBuffer();
                      const base64 = btoa(String.fromCharCode(...new Uint8Array(buffer)));
                      return { filename: f.name, base64 };
                    }));
                    setPleadingFiles(prev => [...prev, ...processed]);
                  }}
                />
                <button
                  onClick={() => pleadingFileRef.current?.click()}
                  className="px-4 py-2 rounded-lg border text-sm hover:bg-muted transition-colors"
                >
                  اختر الملفات
                </button>
              </div>
              {pleadingFiles.length > 0 && (
                <div className="mt-3 space-y-1">
                  {pleadingFiles.map((f, i) => (
                    <div key={i} className="flex items-center justify-between bg-muted rounded px-2 py-1 text-xs">
                      <span>📄 {f.filename}</span>
                      <button onClick={() => setPleadingFiles(p => p.filter((_, idx) => idx !== i))} className="text-destructive hover:opacity-70">✕</button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Role */}
            <div>
              <label className="text-sm font-medium mb-2 block">دورك في القضية</label>
              <div className="flex gap-2 flex-wrap">
                {["مدعي", "مدعى عليه", "مستأنف", "مستأنف عليه", "متهم", "مشتكٍ"].map(r => (
                  <button key={r} onClick={() => setPleadingForm(p => ({ ...p, role: r }))}
                    className={`px-3 py-1.5 rounded-lg border text-sm transition-colors ${pleadingForm.role === r ? "bg-primary text-primary-foreground border-primary" : "hover:bg-muted"}`}>
                    {r}
                  </button>
                ))}
              </div>
            </div>

            {/* Court */}
            <div>
              <label className="text-sm font-medium mb-2 block">المحكمة</label>
              <div className="flex gap-2 flex-wrap">
                {["محكمة الصلح", "محكمة البداية", "محكمة الاستئناف", "محكمة النقض", "المحكمة الإدارية"].map(c => (
                  <button key={c} onClick={() => setPleadingForm(p => ({ ...p, court: c }))}
                    className={`px-3 py-1.5 rounded-lg border text-sm transition-colors ${pleadingForm.court === c ? "bg-primary text-primary-foreground border-primary" : "hover:bg-muted"}`}>
                    {c}
                  </button>
                ))}
              </div>
            </div>

            {/* Include rulings */}
            <div>
              <label className="text-sm font-medium mb-2 block">دمج قرارات النقض؟</label>
              <div className="flex gap-2">
                {["نعم، أدمج قرارات النقض", "لا، بدون قرارات نقض"].map(o => (
                  <button key={o} onClick={() => setPleadingForm(p => ({ ...p, includeRulings: o.startsWith("نعم") }))}
                    className={`px-3 py-1.5 rounded-lg border text-sm transition-colors ${
                      (pleadingForm.includeRulings && o.startsWith("نعم")) || (!pleadingForm.includeRulings && o.startsWith("لا"))
                        ? "bg-primary text-primary-foreground border-primary" : "hover:bg-muted"}`}>
                    {o}
                  </button>
                ))}
              </div>
            </div>

            {/* Facts - optional if files uploaded */}
            <div>
              <label className="text-sm font-medium mb-1 block">
                وقائع إضافية {pleadingFiles.length > 0 ? "(اختياري — الوقائع ستُستخرج من الملف)" : "*"}
              </label>
              <textarea
                value={pleadingForm.facts}
                onChange={(e) => setPleadingForm(p => ({ ...p, facts: e.target.value }))}
                placeholder="أضف أي معلومات إضافية تريد تضمينها..."
                className="w-full min-h-[80px] p-3 rounded-md border bg-background resize-none text-sm"
              />
            </div>

            {/* Requests */}
            <div>
              <label className="text-sm font-medium mb-1 block">طلباتك من المحكمة *</label>
              <textarea
                value={pleadingForm.requests}
                onChange={(e) => setPleadingForm(p => ({ ...p, requests: e.target.value }))}
                placeholder="مثال: الحكم بإلزام المدعى عليه بدفع مبلغ..."
                className="w-full min-h-[80px] p-3 rounded-md border bg-background resize-none text-sm"
              />
            </div>

            <Button
              onClick={handlePleadingSubmit}
              disabled={(pleadingFiles.length === 0 && !pleadingForm.facts) || !pleadingForm.requests || isLoading}
              className="w-full bg-primary text-primary-foreground gap-2"
            >
              {isLoading ? <><Loader2 className="w-4 h-4 animate-spin" />جاري إعداد المرافعة...</> : <><Gavel className="w-4 h-4" />توليد المرافعة</>}
            </Button>
          </div>
          )}

        </DialogContent>
      </Dialog>
    </div>
  );
}
