import { useState } from "react";
import { Scale, ArrowRight, CheckCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { Link } from "wouter";

export default function ForgotPassword() {
  const [step, setStep] = useState<"email" | "token" | "done">("email");
  const [email, setEmail] = useState("");
  const [token, setToken] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [loading, setLoading] = useState(false);
  const [resetToken, setResetToken] = useState("");

  const handleRequestReset = async () => {
    if (!email) { toast.error("يرجى إدخال البريد الإلكتروني"); return; }
    setLoading(true);
    try {
      const res = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setResetToken(data.token); // In dev mode, token is returned directly
      setStep("token");
      toast.success("تم إرسال رمز إعادة التعيين");
    } catch (e: any) {
      toast.error(e.message || "فشل إرسال الرمز");
    } finally { setLoading(false); }
  };

  const handleResetPassword = async () => {
    if (!token || !newPassword) { toast.error("يرجى ملء جميع الحقول"); return; }
    if (newPassword !== confirm) { toast.error("كلمتا المرور غير متطابقتين"); return; }
    if (newPassword.length < 6) { toast.error("كلمة المرور 6 أحرف على الأقل"); return; }
    setLoading(true);
    try {
      const res = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, newPassword }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setStep("done");
    } catch (e: any) {
      toast.error(e.message || "فشل إعادة التعيين");
    } finally { setLoading(false); }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-background px-4" dir="rtl">
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <Link href="/"><div className="inline-flex items-center gap-2 cursor-pointer"><Scale className="w-10 h-10 text-primary" /><span className="text-3xl font-bold">المحامي</span></div></Link>
        </div>

        <div className="bg-card border rounded-2xl p-8 shadow-lg">
          {step === "email" && (
            <>
              <h2 className="text-2xl font-bold text-center mb-2">نسيت كلمة المرور؟</h2>
              <p className="text-muted-foreground text-center text-sm mb-6">أدخل بريدك الإلكتروني وسنرسل لك رمز إعادة التعيين</p>
              <div className="space-y-4">
                <div>
                  <label className="text-sm font-medium mb-1 block">البريد الإلكتروني</label>
                  <Input type="email" placeholder="example@email.com" value={email} onChange={e => setEmail(e.target.value)} onKeyDown={e => e.key === "Enter" && handleRequestReset()} dir="ltr" />
                </div>
                <Button onClick={handleRequestReset} disabled={loading} className="w-full">{loading ? "جاري الإرسال..." : "إرسال رمز إعادة التعيين"}</Button>
                <Link href="/login"><Button variant="ghost" className="w-full gap-2"><ArrowRight className="w-4 h-4" />العودة لتسجيل الدخول</Button></Link>
              </div>
            </>
          )}

          {step === "token" && (
            <>
              <h2 className="text-2xl font-bold text-center mb-2">إعادة تعيين كلمة المرور</h2>
              {resetToken && (
                <div className="bg-primary/10 border border-primary/20 rounded-lg p-3 mb-4 text-center">
                  <p className="text-xs text-muted-foreground mb-1">رمز التعيين (للاختبار):</p>
                  <code className="text-sm font-bold text-primary">{resetToken}</code>
                </div>
              )}
              <div className="space-y-4">
                <div><label className="text-sm font-medium mb-1 block">رمز التعيين</label><Input placeholder="أدخل الرمز" value={token} onChange={e => setToken(e.target.value)} dir="ltr" /></div>
                <div><label className="text-sm font-medium mb-1 block">كلمة المرور الجديدة</label><Input type="password" placeholder="6 أحرف على الأقل" value={newPassword} onChange={e => setNewPassword(e.target.value)} dir="ltr" /></div>
                <div><label className="text-sm font-medium mb-1 block">تأكيد كلمة المرور</label><Input type="password" placeholder="أعد الكتابة" value={confirm} onChange={e => setConfirm(e.target.value)} onKeyDown={e => e.key === "Enter" && handleResetPassword()} dir="ltr" /></div>
                <Button onClick={handleResetPassword} disabled={loading} className="w-full">{loading ? "جاري التعيين..." : "تعيين كلمة المرور"}</Button>
              </div>
            </>
          )}

          {step === "done" && (
            <div className="text-center">
              <CheckCircle className="w-16 h-16 text-green-500 mx-auto mb-4" />
              <h2 className="text-2xl font-bold mb-2">تم بنجاح!</h2>
              <p className="text-muted-foreground mb-6">تم تعيين كلمة المرور الجديدة. يمكنك الآن تسجيل الدخول.</p>
              <Link href="/login"><Button className="w-full">تسجيل الدخول</Button></Link>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
