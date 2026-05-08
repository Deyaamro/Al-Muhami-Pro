import { useState } from "react";
import { Scale, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";

export default function AdminLogin() {
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);

  const handleLogin = async () => {
    if (!password) return;
    setLoading(true);
    try {
      const res = await fetch("/api/auth/admin-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
        credentials: "include",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      toast.success("مرحباً بك في لوحة الإدارة");
      window.location.href = "/admin";
    } catch (e: any) { toast.error(e.message || "كلمة المرور خاطئة"); }
    finally { setLoading(false); }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-background px-4">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <div className="inline-flex items-center gap-2">
            <Scale className="w-10 h-10 text-primary" />
            <span className="text-3xl font-bold">المحامي</span>
          </div>
        </div>
        <div className="bg-card border rounded-2xl p-8 shadow-lg">
          <div className="flex justify-center mb-6">
            <div className="w-16 h-16 bg-primary/10 rounded-full flex items-center justify-center">
              <Lock className="w-8 h-8 text-primary" />
            </div>
          </div>
          <h2 className="text-xl font-bold text-center mb-6">دخول المدير</h2>
          <div className="space-y-4">
            <Input type="password" placeholder="كلمة مرور الإدارة" value={password} onChange={e => setPassword(e.target.value)} onKeyDown={e => e.key === "Enter" && handleLogin()} dir="ltr" />
            <Button onClick={handleLogin} disabled={loading} className="w-full bg-primary text-primary-foreground">
              {loading ? "جاري التحقق..." : "دخول"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
