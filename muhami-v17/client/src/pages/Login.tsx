import { useState } from "react";
import { Scale } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { Link } from "wouter";
import { setToken } from "@/_core/hooks/useAuth";

export default function Login() {
  const [form, setForm] = useState({ email: "", password: "" });
  const [loading, setLoading] = useState(false);

  const handleLogin = async () => {
    if (!form.email || !form.password) { toast.error("يرجى إدخال البريد وكلمة المرور"); return; }
    setLoading(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
        credentials: "include",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      if (data.token) setToken(data.token);
      toast.success("تم تسجيل الدخول بنجاح!");
      window.location.href = "/chat";
    } catch (e: any) { toast.error(e.message || "فشل تسجيل الدخول"); }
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
          <p className="text-muted-foreground mt-2">مساعدك القانوني الذكي</p>
        </div>
        <div className="bg-card border rounded-2xl p-8 shadow-lg">
          <h2 className="text-2xl font-bold text-center mb-6">تسجيل الدخول</h2>
          <div className="space-y-4">
            <div>
              <label className="text-sm font-medium mb-1 block">البريد الإلكتروني</label>
              <Input type="email" placeholder="example@email.com" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} onKeyDown={e => e.key === "Enter" && handleLogin()} dir="ltr" />
            </div>
            <div>
              <label className="text-sm font-medium mb-1 block">كلمة المرور</label>
              <Input type="password" placeholder="••••••••" value={form.password} onChange={e => setForm({ ...form, password: e.target.value })} onKeyDown={e => e.key === "Enter" && handleLogin()} dir="ltr" />
            </div>
            <Button onClick={handleLogin} disabled={loading} className="w-full bg-primary text-primary-foreground">
              {loading ? "جاري الدخول..." : "دخول"}
            </Button>
          </div>
          <div className="mt-4 space-y-2 text-center text-sm text-muted-foreground">
            <p><Link href="/forgot-password"><span className="text-primary cursor-pointer hover:underline">نسيت كلمة المرور؟</span></Link></p>
            <p>ليس لديك حساب؟{" "}<Link href="/register"><span className="text-primary cursor-pointer hover:underline">سجّل الآن</span></Link></p>
          </div>
        </div>
      </div>
    </div>
  );
}
