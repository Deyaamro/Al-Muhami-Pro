import { useState } from "react";
import { Scale } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { Link } from "wouter";
import { setToken } from "@/_core/hooks/useAuth";

export default function Register() {
  const [form, setForm] = useState({ name: "", email: "", password: "", confirm: "" });
  const [loading, setLoading] = useState(false);

  const handleRegister = async () => {
    if (!form.email || !form.password) { toast.error("يرجى ملء الحقول"); return; }
    if (form.password !== form.confirm) { toast.error("كلمتا المرور غير متطابقتان"); return; }
    if (form.password.length < 6) { toast.error("كلمة المرور 6 أحرف على الأقل"); return; }
    setLoading(true);
    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: form.email, password: form.password, name: form.name }),
        credentials: "include",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      if (data.token) setToken(data.token);
      toast.success("تم إنشاء الحساب بنجاح!");
      window.location.href = "/chat";
    } catch (e: any) { toast.error(e.message || "فشل إنشاء الحساب"); }
    finally { setLoading(false); }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-background px-4">
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <Link href="/">
            <div className="inline-flex items-center gap-2 cursor-pointer">
              <Scale className="w-10 h-10 text-primary" />
              <span className="text-3xl font-bold">المحامي</span>
            </div>
          </Link>
        </div>
        <div className="bg-card border rounded-2xl p-8 shadow-lg">
          <h2 className="text-2xl font-bold text-center mb-6">إنشاء حساب جديد</h2>
          <div className="space-y-4">
            <div><label className="text-sm font-medium mb-1 block">الاسم</label><Input placeholder="اسمك الكامل" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></div>
            <div><label className="text-sm font-medium mb-1 block">البريد الإلكتروني</label><Input type="email" placeholder="example@email.com" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} dir="ltr" /></div>
            <div><label className="text-sm font-medium mb-1 block">كلمة المرور</label><Input type="password" placeholder="6 أحرف على الأقل" value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} dir="ltr" /></div>
            <div><label className="text-sm font-medium mb-1 block">تأكيد كلمة المرور</label><Input type="password" placeholder="أعد الكتابة" value={form.confirm} onChange={e => setForm({ ...form, confirm: e.target.value })} onKeyDown={e => e.key === "Enter" && handleRegister()} dir="ltr" /></div>
            <Button onClick={handleRegister} disabled={loading} className="w-full bg-primary text-primary-foreground">
              {loading ? "جاري الإنشاء..." : "إنشاء الحساب"}
            </Button>
          </div>
          <p className="text-center text-sm text-muted-foreground mt-4">
            لديك حساب؟{" "}
            <Link href="/login"><span className="text-primary cursor-pointer hover:underline">سجّل دخولك</span></Link>
          </p>
        </div>
      </div>
    </div>
  );
}
