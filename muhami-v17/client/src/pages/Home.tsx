import { useAuth } from "@/_core/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

import { Link } from "wouter";
import {
  Scale,
  MessageSquare,
  FileText,
  Search,
  Shield,
  Zap,
  BookOpen,
  ArrowLeft,
  Sparkles,
  Users,
  Award,
  Clock,
  CheckCircle,
  FileSearch,
  PenTool,
  Brain,
  Calculator,
} from "lucide-react";
import { useState } from "react";

export default function Home() {
  const { isAuthenticated } = useAuth();
  const [activeFeature, setActiveFeature] = useState(0);

  const features = [
    {
      icon: MessageSquare,
      title: "استشارات قانونية فورية",
      description: "احصل على إجابات دقيقة لأسئلتك القانونية مدعومة بالنصوص والمراجع القانونية الموثوقة",
    },
    {
      icon: FileSearch,
      title: "تحليل القضايا والملفات",
      description: "ارفع ملفات قضاياك واحصل على تحليل شامل للدفوع والثغرات والنقاط القانونية المهمة",
    },
    {
      icon: PenTool,
      title: "صياغة اللوائح القانونية",
      description: "صياغة لوائح دعاوى ولوائح جوابية ومذكرات قانونية احترافية بناءً على القوانين السارية",
    },
    {
      icon: Brain,
      title: "ذكاء اصطناعي متخصص",
      description: "مدرّب على القوانين الفلسطينية والعربية وقرارات محكمة النقض والاجتهادات القضائية",
    },
  ];

  const stats = [
    { value: "10,000+", label: "مادة قانونية", icon: BookOpen },
    { value: "500+", label: "قرار نقض", icon: Award },
    { value: "قانون فلسطيني", label: "تخصص المنصة", icon: CheckCircle },
    { value: "24/7", label: "متاح دائماً", icon: Clock },
  ];

  return (
    <div className="min-h-screen bg-background">
      {/* Navigation */}
      <nav className="fixed top-0 left-0 right-0 z-50 bg-background/80 backdrop-blur-md border-b">
        <div className="container mx-auto px-4 h-16 flex items-center justify-between">
          <Link href="/">
            <div className="flex items-center gap-2 cursor-pointer">
              <Scale className="w-8 h-8 text-primary" />
              <span className="text-xl font-bold">المحامي</span>
            </div>
          </Link>
          <div className="flex items-center gap-4 md:gap-6">
            <Link href="/services">
              <span className="text-sm font-medium hover:text-primary transition-colors cursor-pointer hidden sm:inline">
                الخدمات
              </span>
            </Link>
            <Link href="/about">
              <span className="text-sm font-medium hover:text-primary transition-colors cursor-pointer hidden sm:inline">
                من نحن
              </span>
            </Link>

            {isAuthenticated ? (
              <Link href="/chat">
                <Button className="bg-primary text-primary-foreground hover:bg-primary/90 gap-2">
                  <ArrowLeft className="w-4 h-4" />
                  ابدأ المحادثة
                </Button>
              </Link>
            ) : (
              <a href="/login">
                <Button className="bg-primary text-primary-foreground hover:bg-primary/90">
                  تسجيل الدخول
                </Button>
              </a>
            )}
          </div>
        </div>
      </nav>

      {/* Hero Section */}
      <section className="pt-32 pb-20 px-4 relative overflow-hidden">
        {/* Decorative Elements */}
        <div className="absolute top-20 right-10 w-72 h-72 bg-primary/10 rounded-full blur-3xl" />
        <div className="absolute bottom-10 left-10 w-96 h-96 bg-primary/5 rounded-full blur-3xl" />
        
        <div className="container mx-auto text-center relative z-10">
          <div className="inline-flex items-center gap-2 bg-primary/10 text-primary px-4 py-2 rounded-full mb-6">
            <Sparkles className="w-4 h-4" />
            <span className="text-sm font-medium">اول منصة ذكاء اصطناعي قانوني في فلسطين</span>
          </div>
          
          <h1 className="text-4xl md:text-6xl font-bold mb-6 leading-tight">
            مساعدك القانوني الذكي
            <br />
            <span className="text-primary">المتخصص</span>
          </h1>
          
          <p className="text-lg text-muted-foreground max-w-2xl mx-auto mb-8">
            منصة متكاملة تجمع بين الذكاء الاصطناعي والمكتبة القانونية الشاملة
            لتقديم استشارات قانونية دقيقة وصياغة لوائح احترافية
          </p>
          
          <div className="flex flex-col sm:flex-row gap-4 justify-center mb-16">
            {isAuthenticated ? (
              <Link href="/chat">
                <Button size="lg" className="bg-primary text-primary-foreground hover:bg-primary/90 gap-2 text-lg px-8">
                  <ArrowLeft className="w-5 h-5" />
                  ابدأ المحادثة الآن
                </Button>
              </Link>
            ) : (
              <a href="/login">
                <Button size="lg" className="bg-primary text-primary-foreground hover:bg-primary/90 gap-2 text-lg px-8">
                  <ArrowLeft className="w-5 h-5" />
                  ابدأ مجاناً
                </Button>
              </a>
            )}
            <Link href="/calculator">
              <Button size="lg" variant="secondary" className="gap-2 text-lg px-8">
                <Calculator className="w-5 h-5" />
                حاسبة الحقوق العمالية
              </Button>
            </Link>
            <Link href="/services">
              <Button size="lg" variant="outline" className="gap-2 text-lg px-8">
                <BookOpen className="w-5 h-5" />
                استعرض الخدمات
              </Button>
            </Link>
          </div>

          {/* Stats */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 md:gap-6 max-w-4xl mx-auto">
            {stats.map((stat, index) => (
              <div
                key={index}
                className="bg-card border rounded-2xl p-4 md:p-6 text-center hover:shadow-lg transition-shadow"
              >
                <stat.icon className="w-6 h-6 text-primary mx-auto mb-2" />
                <div className="text-2xl md:text-3xl font-bold text-primary mb-1">{stat.value}</div>
                <div className="text-xs md:text-sm text-muted-foreground">{stat.label}</div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Features Section */}
      <section className="py-20 px-4 bg-muted/30">
        <div className="container mx-auto">
          <div className="text-center mb-12">
            <h2 className="text-3xl font-bold mb-4">خدماتنا المتميزة</h2>
            <p className="text-muted-foreground max-w-xl mx-auto">
              نقدم مجموعة شاملة من الخدمات القانونية المدعومة بالذكاء الاصطناعي
            </p>
          </div>

          <div className="grid md:grid-cols-2 lg:grid-cols-4 gap-6">
            {features.map((feature, index) => (
              <Card
                key={index}
                className={`cursor-pointer transition-all hover:shadow-lg border-2 ${
                  activeFeature === index ? "border-primary shadow-lg" : "border-transparent"
                }`}
                onClick={() => setActiveFeature(index)}
              >
                <CardContent className="p-6">
                  <div className="w-12 h-12 bg-primary/10 rounded-xl flex items-center justify-center mb-4">
                    <feature.icon className="w-6 h-6 text-primary" />
                  </div>
                  <h3 className="text-lg font-semibold mb-2">{feature.title}</h3>
                  <p className="text-sm text-muted-foreground">{feature.description}</p>
                </CardContent>
              </Card>
            ))}
          </div>

          <div className="text-center mt-8">
            <Link href="/services">
              <Button variant="outline" className="gap-2">
                عرض جميع الخدمات
                <ArrowLeft className="w-4 h-4" />
              </Button>
            </Link>
          </div>
        </div>
      </section>

      {/* How It Works */}
      <section className="py-20 px-4">
        <div className="container mx-auto">
          <div className="text-center mb-12">
            <h2 className="text-3xl font-bold mb-4">كيف يعمل المحامي؟</h2>
            <p className="text-muted-foreground max-w-xl mx-auto">
              ثلاث خطوات بسيطة للحصول على المساعدة القانونية التي تحتاجها
            </p>
          </div>

          <div className="grid md:grid-cols-3 gap-8 max-w-4xl mx-auto">
            {[
              {
                step: "01",
                title: "اطرح سؤالك",
                description: "اكتب سؤالك القانوني أو ارفع ملف قضيتك للتحليل",
                icon: MessageSquare,
              },
              {
                step: "02",
                title: "البحث والتحليل",
                description: "يبحث المحامي في المكتبة القانونية ويحلل المعلومات",
                icon: FileSearch,
              },
              {
                step: "03",
                title: "احصل على الإجابة",
                description: "تحصل على إجابة دقيقة مع المراجع القانونية الداعمة",
                icon: CheckCircle,
              },
            ].map((item, index) => (
              <div key={index} className="text-center relative">
                <div className="w-16 h-16 bg-primary text-primary-foreground rounded-2xl flex items-center justify-center mx-auto mb-4 text-2xl font-bold">
                  {item.step}
                </div>
                <h3 className="text-xl font-semibold mb-2">{item.title}</h3>
                <p className="text-muted-foreground">{item.description}</p>
                {index < 2 && (
                  <div className="hidden md:block absolute top-8 left-0 w-full h-0.5 bg-gradient-to-l from-primary/50 to-transparent -z-10" />
                )}
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* About Preview */}
      <section className="py-20 px-4 bg-card">
        <div className="container mx-auto">
          <div className="grid md:grid-cols-2 gap-12 items-center max-w-5xl mx-auto">
            <div>
              <h2 className="text-3xl font-bold mb-4">من نحن؟</h2>
              <p className="text-muted-foreground mb-4">
                منصة "المحامي" هي مشروع رائد في مجال التقنية القانونية، أسسها المحامي ضياء عمرو
                بهدف تسهيل الوصول للمعلومات القانونية وتقديم خدمات قانونية عالية الجودة باستخدام
                أحدث تقنيات الذكاء الاصطناعي.
              </p>
              <p className="text-muted-foreground mb-6">
                نسعى لأن نكون الشريك القانوني الموثوق لكل محامٍ ومستشار قانوني في العالم العربي.
              </p>
              <Link href="/about">
                <Button variant="outline" className="gap-2">
                  اعرف المزيد عنا
                  <ArrowLeft className="w-4 h-4" />
                </Button>
              </Link>
            </div>
            <div className="bg-primary/10 rounded-3xl p-8 text-center">
              <div className="w-24 h-24 bg-primary text-primary-foreground rounded-full flex items-center justify-center mx-auto mb-4">
                <Users className="w-12 h-12" />
              </div>
              <h3 className="text-xl font-bold mb-2">المحامي ضياء عمرو</h3>
              <p className="text-muted-foreground">المؤسس</p>
            </div>
          </div>
        </div>
      </section>

      {/* CTA Section */}
      <section className="py-20 px-4 bg-primary text-primary-foreground">
        <div className="container mx-auto text-center">
          <h2 className="text-3xl font-bold mb-4">جاهز للبدء؟</h2>
          <p className="text-primary-foreground/80 max-w-xl mx-auto mb-8">
            انضم إلى آلاف المحامين والمستشارين القانونيين الذين يستخدمون المحامي
            لتحسين كفاءة عملهم وتقديم خدمات قانونية أفضل
          </p>
          {isAuthenticated ? (
            <Link href="/chat">
              <Button size="lg" variant="secondary" className="gap-2 text-lg px-8">
                <ArrowLeft className="w-5 h-5" />
                ابدأ المحادثة مجاناً
              </Button>
            </Link>
          ) : (
            <a href="/login">
              <Button size="lg" variant="secondary" className="gap-2 text-lg px-8">
                <ArrowLeft className="w-5 h-5" />
                سجّل الآن مجاناً
              </Button>
            </a>
          )}
        </div>
      </section>

      {/* Footer */}
      <footer className="py-12 px-4 border-t">
        <div className="container mx-auto">
          <div className="grid md:grid-cols-4 gap-8">
            <div>
              <div className="flex items-center gap-2 mb-4">
                <Scale className="w-6 h-6 text-primary" />
                <span className="text-lg font-bold">المحامي</span>
              </div>
              <p className="text-sm text-muted-foreground">
                مساعدك القانوني الذكي المتخصص في القانون الفلسطيني
              </p>
            </div>
            <div>
              <h4 className="font-semibold mb-4">روابط سريعة</h4>
              <ul className="space-y-2 text-sm text-muted-foreground">
                <li><Link href="/chat"><span className="hover:text-primary cursor-pointer">الدردشة</span></Link></li>
                <li><Link href="/services"><span className="hover:text-primary cursor-pointer">الخدمات</span></Link></li>
                <li><Link href="/about"><span className="hover:text-primary cursor-pointer">من نحن</span></Link></li>
              </ul>
            </div>
            <div>
              <h4 className="font-semibold mb-4">الخدمات</h4>
              <ul className="space-y-2 text-sm text-muted-foreground">
                <li>استشارات قانونية</li>
                <li>تحليل القضايا</li>
                <li>صياغة اللوائح</li>
                <li>البحث القانوني</li>
              </ul>
            </div>
            <div>
              <h4 className="font-semibold mb-4">تواصل معنا</h4>
              <ul className="space-y-2 text-sm text-muted-foreground">
                <li>المحامي ضياء عمرو</li>
                <li>فلسطين</li>
                <li dir="ltr" className="text-left">
                  <a href="tel:0592460081" className="hover:text-primary transition-colors">0592460081</a>
                </li>
              </ul>
            </div>
          </div>
          <div className="border-t mt-8 pt-8 text-center text-sm text-muted-foreground">
            <p className="text-xs border rounded-lg px-4 py-2 max-w-2xl mx-auto mb-2 text-muted-foreground/70">
              ⚠️ هذه المنصة أداة مساعدة للبحث القانوني فقط، ولا تُعدّ بديلاً عن استشارة محامٍ مرخّص. المعلومات المقدّمة لأغراض البحث والتوجيه العام ولا تُمثّل رأياً قانونياً ملزماً.
            </p>
            <p>© {new Date().getFullYear()} المحامي. جميع الحقوق محفوظة.</p>
            <div className="flex justify-center gap-4 mt-2 text-xs">
              <a href="/privacy" className="hover:text-primary transition-colors">سياسة الخصوصية</a>
              <span>•</span>
              <a href="/terms" className="hover:text-primary transition-colors">شروط الاستخدام</a>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
