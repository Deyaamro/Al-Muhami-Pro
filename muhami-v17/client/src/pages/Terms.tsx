import { Scale, ArrowRight } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";

export default function Terms() {
  return (
    <div className="min-h-screen bg-background" dir="rtl">
      <header className="border-b bg-card sticky top-0 z-50">
        <div className="container mx-auto px-4 py-4 flex items-center justify-between">
          <Link href="/"><div className="flex items-center gap-2 cursor-pointer"><Scale className="w-8 h-8 text-primary" /><span className="text-xl font-bold">المحامي</span></div></Link>
          <Link href="/"><Button variant="outline" size="sm" className="gap-2"><ArrowRight className="w-4 h-4" />العودة</Button></Link>
        </div>
      </header>

      <div className="container mx-auto px-4 py-12 max-w-3xl">
        <h1 className="text-3xl font-bold mb-8">شروط الاستخدام</h1>
        <p className="text-muted-foreground mb-6">آخر تحديث: {new Date().toLocaleDateString("ar-PS")}</p>

        <div className="space-y-8 text-sm leading-relaxed">
          <section>
            <h2 className="text-xl font-bold mb-3">1. قبول الشروط</h2>
            <p className="text-muted-foreground">باستخدامك لمنصة المحامي، فأنت توافق على هذه الشروط والأحكام. إذا لم توافق، يرجى عدم استخدام المنصة.</p>
          </section>

          <section>
            <h2 className="text-xl font-bold mb-3">2. وصف الخدمة</h2>
            <p className="text-muted-foreground">منصة المحامي هي أداة مساعدة للبحث القانوني مدعومة بالذكاء الاصطناعي. تقدم المنصة:</p>
            <ul className="list-disc list-inside mt-2 space-y-1 text-muted-foreground">
              <li>البحث في القوانين والأحكام الفلسطينية</li>
              <li>تحليل الوثائق والملفات القانونية</li>
              <li>المساعدة في صياغة اللوائح القانونية</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-bold mb-3">3. إخلاء المسؤولية القانونية</h2>
            <div className="bg-primary/5 border border-primary/20 rounded-lg p-4">
              <p className="font-medium mb-2">⚠️ تنبيه مهم جداً:</p>
              <p className="text-muted-foreground">المعلومات المقدمة من المنصة هي لأغراض البحث والإرشاد العام فقط، ولا تُعدّ استشارة قانونية ملزمة. لا يُغني استخدام المنصة عن الاستعانة بمحامٍ مرخّص لتمثيلك أو تقديم استشارة قانونية رسمية.</p>
            </div>
          </section>

          <section>
            <h2 className="text-xl font-bold mb-3">4. استخدام الحساب</h2>
            <ul className="list-disc list-inside space-y-1 text-muted-foreground">
              <li>أنت مسؤول عن الحفاظ على سرية كلمة مرورك</li>
              <li>يُمنع استخدام المنصة لأغراض غير قانونية</li>
              <li>يُمنع رفع محتوى يخالف القانون أو ينتهك حقوق الآخرين</li>
              <li>نحتفظ بحق تعليق أو إلغاء الحسابات المخالفة</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-bold mb-3">5. الملكية الفكرية</h2>
            <p className="text-muted-foreground">جميع حقوق الملكية الفكرية للمنصة محفوظة. يُمنع نسخ أو توزيع أو استخدام محتوى المنصة تجارياً بدون إذن مسبق.</p>
          </section>

          <section>
            <h2 className="text-xl font-bold mb-3">6. التعديلات</h2>
            <p className="text-muted-foreground">نحتفظ بحق تعديل هذه الشروط في أي وقت. سيتم إشعارك بأي تغييرات جوهرية عبر البريد الإلكتروني.</p>
          </section>
        </div>
      </div>
    </div>
  );
}
