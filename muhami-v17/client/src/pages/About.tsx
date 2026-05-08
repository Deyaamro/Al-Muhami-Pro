import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Scale,
  ArrowLeft,
  Target,
  Eye,
  Heart,
  Award,
  Users,
  Briefcase,
  GraduationCap,
  MapPin,
  Mail,
  Phone,
  Linkedin,
  CheckCircle,
} from "lucide-react";

export default function About() {
  const values = [
    {
      icon: Target,
      title: "الدقة",
      description: "نلتزم بتقديم معلومات قانونية دقيقة ومستندة للمراجع الموثوقة فقط",
    },
    {
      icon: Eye,
      title: "الشفافية",
      description: "نوضح مصادر المعلومات ونكون صريحين حول حدود قدراتنا",
    },
    {
      icon: Heart,
      title: "الإنسانية",
      description: "نتعامل مع كل استفسار بعناية واهتمام كأنه قضية شخصية",
    },
    {
      icon: Award,
      title: "التميز",
      description: "نسعى دائماً لتقديم أفضل خدمة ممكنة وتطوير قدراتنا باستمرار",
    },
  ];

  const milestones = [
    { year: "2026", title: "انطلاق المنصة", description: "إطلاق النسخة الأولى من منصة المحامي" },
    { year: "2026", title: "المكتبة القانونية", description: "إضافة أكثر من 10,000 مادة قانونية" },
    { year: "2026", title: "الذكاء الاصطناعي", description: "دمج تقنيات الذكاء الاصطناعي المتقدمة" },
    { year: "2027", title: "التوسع", description: "التوسع لتشمل القوانين العربية" },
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
            <Link href="/">
              <span className="text-sm font-medium hover:text-primary transition-colors cursor-pointer hidden sm:inline">
                الرئيسية
              </span>
            </Link>
            <Link href="/services">
              <span className="text-sm font-medium hover:text-primary transition-colors cursor-pointer hidden sm:inline">
                الخدمات
              </span>
            </Link>
            <Link href="/chat">
              <Button className="bg-primary text-primary-foreground hover:bg-primary/90 gap-2">
                <ArrowLeft className="w-4 h-4" />
                ابدأ المحادثة
              </Button>
            </Link>
          </div>
        </div>
      </nav>

      {/* Hero Section */}
      <section className="pt-32 pb-16 px-4 bg-gradient-to-b from-primary/5 to-transparent">
        <div className="container mx-auto text-center">
          <h1 className="text-4xl md:text-5xl font-bold mb-4">من نحن</h1>
          <p className="text-lg text-muted-foreground max-w-2xl mx-auto">
            تعرّف على قصة منصة المحامي ورؤيتنا لمستقبل الخدمات القانونية في العالم العربي
          </p>
        </div>
      </section>

      {/* Founder Section */}
      <section className="py-16 px-4">
        <div className="container mx-auto">
          <div className="grid md:grid-cols-2 gap-12 items-center max-w-5xl mx-auto">
            <div className="order-2 md:order-1">
              <div className="inline-flex items-center gap-2 bg-primary/10 text-primary px-3 py-1 rounded-full text-sm mb-4">
                <Users className="w-4 h-4" />
                المؤسس
              </div>
              <h2 className="text-3xl font-bold mb-4">المحامي ضياء عمرو</h2>
              <p className="text-muted-foreground mb-4">
                محامٍ فلسطيني متخصص ورائد في مجال التقنية القانونية، يؤمن بأن التكنولوجيا
                يمكن أن تحدث ثورة في طريقة تقديم الخدمات القانونية وتسهيل الوصول للعدالة.
              </p>
              <p className="text-muted-foreground mb-6">
                أسس منصة "المحامي" بهدف تمكين المحامين والمستشارين القانونيين من أدوات
                ذكية تساعدهم في عملهم اليومي، وتقديم خدمات قانونية عالية الجودة للجميع.
              </p>
              <div className="space-y-3">
                <div className="flex items-center gap-3 text-muted-foreground">
                  <Briefcase className="w-5 h-5 text-primary" />
                  <span>محامٍ مزاول</span>
                </div>
                <div className="flex items-center gap-3 text-muted-foreground">
                  <GraduationCap className="w-5 h-5 text-primary" />
                  <span>متخصص في التقنية القانونية</span>
                </div>
                <div className="flex items-center gap-3 text-muted-foreground">
                  <MapPin className="w-5 h-5 text-primary" />
                  <span>فلسطين</span>
                </div>
              </div>
            </div>
            <div className="order-1 md:order-2">
              <div className="bg-gradient-to-br from-primary/20 to-primary/5 rounded-3xl p-8 text-center">
                <div className="w-40 h-40 rounded-full mx-auto mb-6 overflow-hidden ring-4 ring-primary/20 bg-primary/10 flex items-center justify-center">
                  <span className="text-6xl">⚖️</span>
                </div>
                <h3 className="text-2xl font-bold mb-2">المحامي ضياء عمرو</h3>
                <p className="text-muted-foreground mb-4">المؤسس</p>
                <div className="flex flex-col items-center gap-3">
                  <div className="flex justify-center gap-4">
                    <Button variant="outline" size="icon" className="rounded-full">
                      <Mail className="w-4 h-4" />
                    </Button>
                    <Button variant="outline" size="icon" className="rounded-full">
                      <Linkedin className="w-4 h-4" />
                    </Button>
                  </div>
                  <a
                    href="tel:0592460081"
                    className="flex items-center gap-2 text-sm text-muted-foreground hover:text-primary transition-colors"
                    dir="ltr"
                  >
                    <Phone className="w-4 h-4" />
                    <span>0592460081</span>
                  </a>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Mission & Vision */}
      <section className="py-16 px-4 bg-muted/30">
        <div className="container mx-auto">
          <div className="grid md:grid-cols-2 gap-8 max-w-4xl mx-auto">
            <Card className="border-2 border-primary/20">
              <CardContent className="p-8">
                <div className="w-12 h-12 bg-primary/10 rounded-xl flex items-center justify-center mb-4">
                  <Target className="w-6 h-6 text-primary" />
                </div>
                <h3 className="text-2xl font-bold mb-4">رسالتنا</h3>
                <p className="text-muted-foreground">
                  تسهيل الوصول للمعلومات القانونية الدقيقة وتمكين المحامين والمستشارين
                  القانونيين من أدوات ذكية تساعدهم في تقديم خدمات قانونية عالية الجودة
                  بكفاءة وسرعة.
                </p>
              </CardContent>
            </Card>
            <Card className="border-2 border-primary/20">
              <CardContent className="p-8">
                <div className="w-12 h-12 bg-primary/10 rounded-xl flex items-center justify-center mb-4">
                  <Eye className="w-6 h-6 text-primary" />
                </div>
                <h3 className="text-2xl font-bold mb-4">رؤيتنا</h3>
                <p className="text-muted-foreground">
                  أن نكون المنصة القانونية الذكية الرائدة في العالم العربي، ونساهم في
                  تحقيق العدالة من خلال تسهيل الوصول للمعرفة القانونية للجميع.
                </p>
              </CardContent>
            </Card>
          </div>
        </div>
      </section>

      {/* Values */}
      <section className="py-16 px-4">
        <div className="container mx-auto">
          <div className="text-center mb-12">
            <h2 className="text-3xl font-bold mb-4">قيمنا</h2>
            <p className="text-muted-foreground max-w-xl mx-auto">
              المبادئ التي نلتزم بها في كل ما نقدمه
            </p>
          </div>

          <div className="grid md:grid-cols-2 lg:grid-cols-4 gap-6 max-w-5xl mx-auto">
            {values.map((value, index) => (
              <Card key={index} className="text-center hover:shadow-lg transition-shadow">
                <CardContent className="p-6">
                  <div className="w-12 h-12 bg-primary/10 rounded-xl flex items-center justify-center mx-auto mb-4">
                    <value.icon className="w-6 h-6 text-primary" />
                  </div>
                  <h3 className="text-lg font-semibold mb-2">{value.title}</h3>
                  <p className="text-sm text-muted-foreground">{value.description}</p>
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      </section>

      {/* Timeline */}
      <section className="py-16 px-4 bg-muted/30">
        <div className="container mx-auto">
          <div className="text-center mb-12">
            <h2 className="text-3xl font-bold mb-4">رحلتنا</h2>
            <p className="text-muted-foreground max-w-xl mx-auto">
              المحطات الرئيسية في مسيرة منصة المحامي
            </p>
          </div>

          <div className="max-w-3xl mx-auto">
            <div className="relative">
              {/* Timeline line */}
              <div className="absolute right-6 top-0 bottom-0 w-0.5 bg-primary/20" />
              
              {milestones.map((milestone, index) => (
                <div key={index} className="relative flex gap-6 pb-8 last:pb-0">
                  <div className="w-12 h-12 bg-primary text-primary-foreground rounded-full flex items-center justify-center shrink-0 z-10">
                    <CheckCircle className="w-5 h-5" />
                  </div>
                  <div className="pt-2">
                    <span className="text-sm text-primary font-medium">{milestone.year}</span>
                    <h3 className="text-lg font-semibold mb-1">{milestone.title}</h3>
                    <p className="text-muted-foreground">{milestone.description}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Why Choose Us */}
      <section className="py-16 px-4">
        <div className="container mx-auto">
          <div className="text-center mb-12">
            <h2 className="text-3xl font-bold mb-4">لماذا تختار المحامي؟</h2>
          </div>

          <div className="grid md:grid-cols-3 gap-6 max-w-4xl mx-auto">
            {[
              { title: "دقة عالية", desc: "إجابات مستندة للمراجع القانونية الموثوقة فقط" },
              { title: "سرعة فائقة", desc: "ردود فورية على مدار الساعة طوال أيام الأسبوع" },
              { title: "تخصص عربي", desc: "متخصصون في القوانين الفلسطينية والعربية" },
              { title: "أمان تام", desc: "حماية كاملة لبياناتك ومحادثاتك" },
              { title: "تحديث مستمر", desc: "مكتبة قانونية محدثة باستمرار" },
              { title: "دعم متواصل", desc: "فريق دعم جاهز لمساعدتك" },
            ].map((item, index) => (
              <div key={index} className="flex items-start gap-3">
                <CheckCircle className="w-5 h-5 text-primary shrink-0 mt-1" />
                <div>
                  <h4 className="font-semibold mb-1">{item.title}</h4>
                  <p className="text-sm text-muted-foreground">{item.desc}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* CTA Section */}
      <section className="py-20 px-4 bg-primary text-primary-foreground">
        <div className="container mx-auto text-center">
          <h2 className="text-3xl font-bold mb-4">انضم إلينا اليوم</h2>
          <p className="text-primary-foreground/80 max-w-xl mx-auto mb-8">
            كن جزءاً من مستقبل الخدمات القانونية في العالم العربي
          </p>
          <Link href="/chat">
            <Button size="lg" variant="secondary" className="gap-2 text-lg px-8">
              <ArrowLeft className="w-5 h-5" />
              ابدأ المحادثة الآن
            </Button>
          </Link>
        </div>
      </section>

      {/* Footer */}
      <footer className="py-8 px-4 border-t">
        <div className="container mx-auto flex flex-col md:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <Scale className="w-5 h-5 text-primary" />
            <span className="font-semibold">المحامي</span>
          </div>
          <div className="flex items-center gap-6 text-sm text-muted-foreground">
            <Link href="/"><span className="hover:text-primary cursor-pointer">الرئيسية</span></Link>
            <Link href="/services"><span className="hover:text-primary cursor-pointer">الخدمات</span></Link>
            <Link href="/chat"><span className="hover:text-primary cursor-pointer">الدردشة</span></Link>
          </div>
          <p className="text-sm text-muted-foreground">
            © {new Date().getFullYear()} المحامي. جميع الحقوق محفوظة.
            <div className="flex justify-center gap-4 mt-2 text-xs">
              <a href="/privacy" className="hover:text-primary transition-colors">سياسة الخصوصية</a>
              <span>•</span>
              <a href="/terms" className="hover:text-primary transition-colors">شروط الاستخدام</a>
            </div>
          </p>
        </div>
      </footer>
    </div>
  );
}
