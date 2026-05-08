import { Scale, ArrowRight } from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";

export default function Privacy() {
  return (
    <div className="min-h-screen bg-background" dir="rtl">
      <header className="border-b bg-card sticky top-0 z-50">
        <div className="container mx-auto px-4 py-4 flex items-center justify-between">
          <Link href="/"><div className="flex items-center gap-2 cursor-pointer"><Scale className="w-8 h-8 text-primary" /><span className="text-xl font-bold">المحامي</span></div></Link>
          <Link href="/"><Button variant="outline" size="sm" className="gap-2"><ArrowRight className="w-4 h-4" />العودة</Button></Link>
        </div>
      </header>

      <div className="container mx-auto px-4 py-12 max-w-3xl">
        <h1 className="text-3xl font-bold mb-4">سياسة الخصوصية</h1>
        <p className="text-muted-foreground mb-8">آخر تحديث: أبريل 2026</p>

        <div className="space-y-8 text-sm leading-relaxed">
          
          <section>
            <h2 className="text-xl font-bold mb-3">التزامنا بخصوصيتك</h2>
            <p className="text-muted-foreground">
              منصة المحامي تُولي خصوصية مستخدميها أهمية قصوى. نحن نلتزم بحماية بياناتك وعدم مشاركتها مع أي جهة خارجية لأغراض تجارية أو إعلانية. هذه السياسة تشرح ببساطة كيف نتعامل مع المعلومات التي تشاركها معنا.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-bold mb-3">ما الذي نجمعه؟</h2>
            <p className="text-muted-foreground mb-2">نجمع فقط ما هو ضروري لتقديم الخدمة:</p>
            <ul className="list-disc list-inside space-y-1 text-muted-foreground">
              <li>معلومات الحساب الأساسية: البريد الإلكتروني والاسم</li>
              <li>محتوى المحادثات والوثائق التي ترفعها للتحليل القانوني</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-bold mb-3">كيف نستخدم معلوماتك؟</h2>
            <ul className="list-disc list-inside space-y-1 text-muted-foreground">
              <li>تقديم خدمات التحليل القانوني والبحث</li>
              <li>حفظ سجل محادثاتك لتتمكن من الرجوع إليها</li>
              <li>تحسين جودة الخدمة باستمرار</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-bold mb-3">حماية بياناتك</h2>
            <p className="text-muted-foreground">
              نستخدم أحدث معايير التشفير والحماية لضمان أمان بياناتك. جميع البيانات المنقولة مشفرة، وكلمات المرور محفوظة بصورة مشفرة لا يمكن لأحد الاطلاع عليها — بما فيهم فريقنا.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-bold mb-3">الوثائق التي ترفعها</h2>
            <p className="text-muted-foreground">
              الوثائق التي ترفعها للتحليل تُستخدم فقط لتقديم الخدمة المطلوبة ولا تُشارك مع أي طرف ثالث. نوصيك بعدم رفع وثائق تحتوي على معلومات شخصية حساسة لأشخاص آخرين إلا إذا كان ذلك ضرورياً للحصول على التحليل القانوني.
            </p>
          </section>

          <section>
            <h2 className="text-xl font-bold mb-3">حقوقك</h2>
            <ul className="list-disc list-inside space-y-1 text-muted-foreground">
              <li>حق طلب حذف حسابك وجميع بياناتك المخزنة</li>
              <li>حق الاطلاع على المعلومات المحفوظة لديك</li>
              <li>حق تصحيح أي معلومات غير دقيقة</li>
            </ul>
          </section>

          <section>
            <h2 className="text-xl font-bold mb-3">التواصل معنا</h2>
            <p className="text-muted-foreground">
              لأي استفسار حول سياسة الخصوصية أو لممارسة أي من حقوقك، يرجى التواصل معنا عبر البريد الإلكتروني الموجود في صفحة "من نحن".
            </p>
          </section>

        </div>
      </div>

      <footer className="py-6 border-t text-center text-sm text-muted-foreground">
        <p>© {new Date().getFullYear()} المحامي. جميع الحقوق محفوظة.</p>
      </footer>
    </div>
  );
}
