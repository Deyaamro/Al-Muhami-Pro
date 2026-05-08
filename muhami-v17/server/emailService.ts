// Email Service - Welcome emails + Password Reset tokens

const resetTokens = new Map<string, { email: string; expires: number }>();

export function generateResetToken(email: string): string {
  const token = Math.random().toString(36).slice(2) + Date.now().toString(36);
  resetTokens.set(token, { email, expires: Date.now() + 3600000 });
  return token;
}

export function validateResetToken(token: string): string | null {
  const data = resetTokens.get(token);
  if (!data) return null;
  if (Date.now() > data.expires) {
    resetTokens.delete(token);
    return null;
  }
  return data.email;
}

export function deleteResetToken(token: string): void {
  resetTokens.delete(token);
}

// Send welcome email via Resend API
export async function sendWelcomeEmail(email: string, name: string): Promise<void> {
  const resendApiKey = process.env.RESEND_API_KEY;
  if (!resendApiKey) {
    console.log(`[Email] Welcome email skipped (RESEND_API_KEY not set) for: ${email}`);
    return;
  }
  const fromEmail = process.env.FROM_EMAIL || "noreply@muhami.ps";
  const year = new Date().getFullYear();
  const html = `<!DOCTYPE html><html dir="rtl" lang="ar"><head><meta charset="UTF-8"><title>مرحباً بك في المحامي</title></head><body style="margin:0;padding:0;background:#f4f4f5;font-family:Arial,sans-serif;direction:rtl;"><table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:40px 20px;"><tr><td align="center"><table width="600" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.08);"><tr><td style="background:linear-gradient(135deg,#1e2a47 0%,#2d3f6b 100%);padding:40px;text-align:center;"><div style="font-size:48px;">⚖️</div><h1 style="margin:8px 0 0;color:#c9a227;font-size:32px;font-weight:800;">المحامي</h1><p style="margin:6px 0 0;color:#a0aec0;font-size:14px;">مساعدك القانوني الذكي</p></td></tr><tr><td style="padding:40px;"><h2 style="color:#1e2a47;font-size:22px;margin:0 0 16px;">أهلاً وسهلاً ${name} 👋</h2><p style="color:#4a5568;font-size:16px;line-height:1.8;margin:0 0 24px;">يسعدنا انضمامك إلى <strong>منصة المحامي</strong> — أول منصة ذكاء اصطناعي متخصصة في القانون الفلسطيني.</p><div style="background:#f8f9ff;border-radius:10px;padding:20px;margin-bottom:24px;"><div style="margin-bottom:12px;"><span style="color:#c9a227;font-size:18px;">📚</span> <strong style="color:#2d3748;font-size:15px;">مكتبة قانونية شاملة</strong><p style="color:#718096;font-size:13px;margin:4px 0 0 26px;">قوانين وأحكام محكمة النقض الفلسطينية</p></div><div style="margin-bottom:12px;"><span style="color:#c9a227;font-size:18px;">⚖️</span> <strong style="color:#2d3748;font-size:15px;">استشارات فورية</strong><p style="color:#718096;font-size:13px;margin:4px 0 0 26px;">إجابات قانونية دقيقة مستندة للمصادر</p></div><div><span style="color:#c9a227;font-size:18px;">📄</span> <strong style="color:#2d3748;font-size:15px;">صياغة اللوائح</strong><p style="color:#718096;font-size:13px;margin:4px 0 0 26px;">إعداد لوائح الدعوى والمذكرات القانونية</p></div></div><div style="text-align:center;margin-bottom:32px;"><a href="https://muhami.ps/chat" style="background:#c9a227;color:#1e2a47;padding:14px 40px;border-radius:10px;font-size:16px;font-weight:700;text-decoration:none;display:inline-block;">ابدأ الاستشارة الآن →</a></div><hr style="border:none;border-top:1px solid #e2e8f0;margin:0 0 20px;"><p style="color:#718096;font-size:13px;margin:0;text-align:center;">للتواصل: <a href="tel:0592460081" style="color:#c9a227;">0592460081</a> | المحامي ضياء عمرو</p></td></tr><tr><td style="background:#f8f9ff;padding:16px;text-align:center;border-top:1px solid #e2e8f0;"><p style="color:#a0aec0;font-size:12px;margin:0;">© ${year} منصة المحامي — فلسطين</p></td></tr></table></td></tr></table></body></html>`;
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": `Bearer ${resendApiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: `المحامي <${fromEmail}>`, to: [email], subject: "مرحباً بك في منصة المحامي ⚖️", html }),
    });
    if (!response.ok) console.error(`[Email] Failed: ${await response.text()}`);
    else console.log(`[Email] Welcome sent to: ${email}`);
  } catch (err) {
    console.error("[Email] Error:", err);
  }
}
