import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Scale,
  ArrowLeft,
  MessageSquare,
  FileSearch,
  PenTool,
  BookOpen,
  Gavel,
  FileText,
  Search,
  Shield,
  Users,
  CheckCircle,
  ArrowRight,
} from "lucide-react";

export default function Services() {
  const serviceImages = [
    "https://images.unsplash.com/photo-1589829545856-d10d557cf95f?w=600&q=80",
    "https://images.unsplash.com/photo-1450101499163-c8848c66ca85?w=600&q=80",
    "https://images.unsplash.com/photo-1568992687947-868a62a9f521?w=600&q=80",
    "https://images.unsplash.com/photo-1521791055366-0d553872952f?w=600&q=80",
  ];

  const mainServices = [
    {
      icon: MessageSquare,
      title: "الاستشارات القانونية الفورية",
      description: "احصل على إجابات دقيقة وموثوقة لجميع أسئلتك القانونية في ثوانٍ معدودة. مدعومة بالنصوص القانونية والاجتهادات القضائية.",
      features: [
        "إجابات فورية على مدار الساعة",
        "مراجع قانونية موثقة مع كل إجابة",
        "دعم للقانون الفلسطيني والعربي",
        "تاريخ محادثات محفوظ للرجوع إليه",
      ],
    },
    {
      icon: FileSearch,
      title: "تحليل القضايا والملفات",
      description: "ارفع ملفات قضاياك واحصل على تحليل شامل ومفصل يشمل الدفوع القانونية والثغرات والنقاط القوية والضعيفة.",
      features: [
        "تحليل شامل لملفات القضايا",
        "استخراج الدفوع القانونية الممكنة",
        "تحديد الثغرات والنقاط الضعيفة",
        "توصيات قانونية مبنية على التحليل",
      ],
    },
    {
      icon: PenTool,
      title: "صياغة اللوائح القانونية",
      description: "صياغة احترافية للوائح الدعاوى واللوائح الجوابية والمذكرات القانونية بناءً على القوانين السارية والاجتهادات القضائية.",
      features: [
        "لوائح دعاوى احترافية",
        "لوائح جوابية متكاملة",
        "مذكرات قانونية مفصلة",
        "صياغة مدعومة بالمراجع القانونية",
      ],
    },
    {
      icon: BookOpen,
      title: "المكتبة القانونية الشاملة",
      description: "مكتبة قانونية ضخمة تضم القوانين الفلسطينية والعربية، قرارات محكمة النقض، الاجتهادات القضائية، والنماذج القانونية.",
      features: [
        "قوانين فلسطينية وعربية محدثة",
        "قرارات محكمة النقض",
        "اجتهادات قضائية متنوعة",
        "نماذج قانونية جاهزة للاستخدام",
      ],
    },
  ];

  const additionalServices = [
    {
      icon: Gavel,
      title: "البحث في قرارات النقض",
      description: "بحث متقدم في قرارات محكمة النقض مع إمكانية التصفية حسب الموضوع والتاريخ",
    },
    {
      icon: FileText,
      title: "إعداد المذكرات",
      description: "إعداد مذكرات قانونية متكاملة مدعومة بالسوابق القضائية والنصوص القانونية",
    },
    {
      icon: Search,
      title: "البحث القانوني المتقدم",
      description: "بحث ذكي في المكتبة القانونية للوصول للمعلومات المطلوبة بسرعة ودقة",
    },
    {
      icon: Shield,
      title: "مراجعة العقود",
      description: "مراجعة وتحليل العقود القانونية واستخراج النقاط المهمة والمخاطر المحتملة",
    },
    {
      icon: Users,
      title: "استشارات متخصصة",
      description: "استشارات في مختلف فروع القانون: مدني، جزائي، تجاري، عمالي، وأحوال شخصية",
    },
    {
      icon: CheckCircle,
      title: "التحقق من المعلومات",
      description: "التحقق من صحة المعلومات القانونية ومطابقتها للنصوص والاجتهادات السارية",
    },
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
            <Link href="/about">
              <span className="text-sm font-medium hover:text-primary transition-colors cursor-pointer hidden sm:inline">
                من نحن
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
          <h1 className="text-4xl md:text-5xl font-bold mb-4">خدماتنا القانونية</h1>
          <p className="text-lg text-muted-foreground max-w-2xl mx-auto">
            نقدم مجموعة شاملة من الخدمات القانونية المدعومة بالذكاء الاصطناعي
            لمساعدتك في جميع احتياجاتك القانونية
          </p>
        </div>
      </section>

      {/* Main Services */}
      <section className="py-16 px-4">
        <div className="container mx-auto">
          <div className="space-y-12">
            {mainServices.map((service, index) => (
              <div
                key={index}
                className={`grid md:grid-cols-2 gap-8 items-center ${
                  index % 2 === 1 ? "md:flex-row-reverse" : ""
                }`}
              >
                <div className={index % 2 === 1 ? "md:order-2" : ""}>
                  <div className="w-16 h-16 bg-primary/10 rounded-2xl flex items-center justify-center mb-4">
                    <service.icon className="w-8 h-8 text-primary" />
                  </div>
                  <h2 className="text-2xl font-bold mb-4">{service.title}</h2>
                  <p className="text-muted-foreground mb-6">{service.description}</p>
                  <ul className="space-y-3">
                    {service.features.map((feature, fIndex) => (
                      <li key={fIndex} className="flex items-center gap-3">
                        <CheckCircle className="w-5 h-5 text-primary shrink-0" />
                        <span>{feature}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <div className={`rounded-3xl overflow-hidden ${
                  index % 2 === 1 ? "md:order-1" : ""
                }`}>
                  <img 
                    src={serviceImages[index]} 
                    alt={service.title}
                    className="w-full aspect-video object-cover rounded-3xl shadow-lg"
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Additional Services */}
      <section className="py-16 px-4 bg-muted/30">
        <div className="container mx-auto">
          <div className="text-center mb-12">
            <h2 className="text-3xl font-bold mb-4">خدمات إضافية</h2>
            <p className="text-muted-foreground max-w-xl mx-auto">
              المزيد من الخدمات القانونية المتخصصة لتلبية جميع احتياجاتك
            </p>
          </div>

          <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-6">
            {additionalServices.map((service, index) => (
              <Card key={index} className="hover:shadow-lg transition-shadow">
                <CardContent className="p-6">
                  <div className="w-12 h-12 bg-primary/10 rounded-xl flex items-center justify-center mb-4">
                    <service.icon className="w-6 h-6 text-primary" />
                  </div>
                  <h3 className="text-lg font-semibold mb-2">{service.title}</h3>
                  <p className="text-sm text-muted-foreground">{service.description}</p>
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      </section>

      {/* CTA Section */}
      <section className="py-20 px-4 bg-primary text-primary-foreground">
        <div className="container mx-auto text-center">
          <h2 className="text-3xl font-bold mb-4">جاهز للاستفادة من خدماتنا؟</h2>
          <p className="text-primary-foreground/80 max-w-xl mx-auto mb-8">
            ابدأ الآن واحصل على المساعدة القانونية التي تحتاجها بسرعة ودقة عالية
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
            <Link href="/about"><span className="hover:text-primary cursor-pointer">من نحن</span></Link>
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
