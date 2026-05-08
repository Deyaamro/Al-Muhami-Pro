import { useState } from "react";

interface CalculationResult {
  endOfService: number;
  noticePay: number;
  unfairDismissal: number;
  annualLeave: number;
  overtime: number;
  total: number;
  details: string[];
}

export default function Calculator() {
  const [form, setForm] = useState({
    salary: "",
    yearsOfService: "",
    monthsOfService: "",
    dailyHours: "8",
    overtimeHours: "",
    unusedLeaveDays: "",
    dismissalType: "fair", // fair | unfair | resignation
    contractType: "definite", // definite | indefinite
  });

  const [result, setResult] = useState<CalculationResult | null>(null);
  const [showResult, setShowResult] = useState(false);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    setForm(prev => ({ ...prev, [e.target.name]: e.target.value }));
    setShowResult(false);
  };

  const calculate = () => {
    const salary = parseFloat(form.salary) || 0;
    const years = parseInt(form.yearsOfService) || 0;
    const months = parseInt(form.monthsOfService) || 0;
    const totalMonths = years * 12 + months;
    const totalYears = totalMonths / 12;
    const overtimeHours = parseFloat(form.overtimeHours) || 0;
    const unusedLeaveDays = parseFloat(form.unusedLeaveDays) || 0;
    const details: string[] = [];

    // مكافأة نهاية الخدمة - المادة 40 من قانون العمل رقم 7/2000
    // شهر لكل سنة خدمة كاملة
    let endOfService = 0;
    if (totalYears >= 1) {
      endOfService = (salary / 12) * totalYears;
      details.push(`مكافأة نهاية الخدمة (المادة 40): ${salary.toLocaleString()} ÷ 12 × ${totalYears.toFixed(2)} سنة = ${endOfService.toFixed(2)} شيكل`);
    } else {
      details.push(`مكافأة نهاية الخدمة (المادة 40): لا تستحق — مدة الخدمة أقل من سنة كاملة`);
    }

    // بدل الإشعار - المادة 41 من قانون العمل
    let noticePay = 0;
    if (form.dismissalType !== "resignation") {
      if (totalYears < 1) {
        noticePay = (salary / 12); // شهر للسنة الأولى
        details.push(`بدل الإشعار (المادة 41): شهر راتب = ${noticePay.toFixed(2)} شيكل`);
      } else if (totalYears < 3) {
        noticePay = (salary / 12) * 1; // شهر
        details.push(`بدل الإشعار (المادة 41): شهر راتب = ${noticePay.toFixed(2)} شيكل`);
      } else if (totalYears < 6) {
        noticePay = (salary / 12) * 2; // شهران
        details.push(`بدل الإشعار (المادة 41): شهران راتب = ${noticePay.toFixed(2)} شيكل`);
      } else {
        noticePay = (salary / 12) * 3; // ثلاثة أشهر
        details.push(`بدل الإشعار (المادة 41): ثلاثة أشهر راتب = ${noticePay.toFixed(2)} شيكل`);
      }
    } else {
      details.push(`بدل الإشعار (المادة 41): لا يستحق — إنهاء بالاستقالة`);
    }

    // بدل الفصل التعسفي - المادة 46 من قانون العمل
    let unfairDismissal = 0;
    if (form.dismissalType === "unfair") {
      // شهران لكل سنة خدمة كاملة عند الفصل التعسفي
      unfairDismissal = (salary / 12) * 2 * Math.floor(totalYears);
      if (unfairDismissal === 0 && totalYears >= 0.5) {
        unfairDismissal = salary; // حد أدنى شهر كامل
      }
      details.push(`بدل الفصل التعسفي (المادة 46): شهران × ${Math.floor(totalYears)} سنة × ${salary.toLocaleString()} = ${unfairDismissal.toFixed(2)} شيكل`);
    } else {
      details.push(`بدل الفصل التعسفي (المادة 46): لا يستحق — الفصل غير تعسفي أو باستقالة`);
    }

    // بدل الإجازة السنوية - المادة 47 من قانون العمل
    // 14 يوم أجازة سنوية للسنوات الأولى، 21 يوم بعد خمس سنوات
    const annualLeaveDaysPerYear = totalYears >= 5 ? 21 : 14;
    let annualLeave = 0;
    if (unusedLeaveDays > 0) {
      const dailySalary = salary / 30;
      annualLeave = unusedLeaveDays * dailySalary;
      details.push(`بدل الإجازة السنوية (المادة 47): ${unusedLeaveDays} يوم × (${salary.toLocaleString()} ÷ 30) = ${annualLeave.toFixed(2)} شيكل`);
    } else {
      // حساب الإجازة المستحقة من مدة الخدمة إذا لم تُحدد
      const accruedLeaveDays = (totalMonths / 12) * annualLeaveDaysPerYear;
      const dailySalary = salary / 30;
      annualLeave = accruedLeaveDays * dailySalary;
      details.push(`بدل الإجازة السنوية (المادة 47): ${accruedLeaveDays.toFixed(1)} يوم مستحق × (${salary.toLocaleString()} ÷ 30) = ${annualLeave.toFixed(2)} شيكل`);
    }

    // ساعات العمل الإضافية - المادة 42 من قانون العمل
    // تعويض 125% للساعات الإضافية العادية، 150% لساعات العطل
    let overtime = 0;
    if (overtimeHours > 0) {
      const hourlyRate = salary / (parseInt(form.dailyHours) * 26); // 26 يوم عمل شهرياً
      const overtimeRate = hourlyRate * 1.25;
      overtime = overtimeHours * overtimeRate;
      details.push(`بدل ساعات العمل الإضافية (المادة 42): ${overtimeHours} ساعة × (${hourlyRate.toFixed(2)} × 125%) = ${overtime.toFixed(2)} شيكل`);
    } else {
      details.push(`بدل ساعات العمل الإضافية (المادة 42): لم يُدخل عدد ساعات إضافية`);
    }

    const total = endOfService + noticePay + unfairDismissal + annualLeave + overtime;

    setResult({ endOfService, noticePay, unfairDismissal, annualLeave, overtime, total, details });
    setShowResult(true);
  };

  const reset = () => {
    setForm({
      salary: "",
      yearsOfService: "",
      monthsOfService: "",
      dailyHours: "8",
      overtimeHours: "",
      unusedLeaveDays: "",
      dismissalType: "fair",
      contractType: "definite",
    });
    setResult(null);
    setShowResult(false);
  };

  return (
    <div className="min-h-screen bg-[#F5F0E8] font-arabic" dir="rtl">
      {/* Header */}
      <div className="bg-[#1a1a2e] text-white py-8 px-4">
        <div className="max-w-3xl mx-auto text-center">
          <div className="text-4xl mb-2">⚖️</div>
          <h1 className="text-2xl font-bold mb-1">حاسبة حقوق العمال الفلسطينية</h1>
          <p className="text-sm text-gray-300">
            استناداً لقانون العمل الفلسطيني رقم 7 لسنة 2000
          </p>
        </div>
      </div>

      <div className="max-w-3xl mx-auto p-4 space-y-5">
        {/* Legal Notice */}
        <div className="bg-amber-50 border border-amber-200 rounded-lg p-4 text-sm text-amber-800">
          <strong>⚠️ تنبيه قانوني:</strong> الأرقام الناتجة تقديرية تستند للمواد 40، 41، 42، 46، 47 من قانون العمل الفلسطيني رقم 7/2000. استشر محامياً للحالات المعقدة.
        </div>

        {/* Form */}
        <div className="bg-white rounded-xl shadow-sm p-6 space-y-5">
          <h2 className="font-bold text-lg text-[#1a1a2e] border-b pb-3">بيانات العامل</h2>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-semibold text-gray-700 mb-1">الراتب الشهري (شيكل) *</label>
              <input
                type="number"
                name="salary"
                value={form.salary}
                onChange={handleChange}
                placeholder="مثال: 4000"
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#1a1a2e]"
              />
            </div>
            <div>
              <label className="block text-sm font-semibold text-gray-700 mb-1">نوع الإنهاء *</label>
              <select
                name="dismissalType"
                value={form.dismissalType}
                onChange={handleChange}
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#1a1a2e]"
              >
                <option value="fair">فصل مشروع</option>
                <option value="unfair">فصل تعسفي</option>
                <option value="resignation">استقالة</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-semibold text-gray-700 mb-1">سنوات الخدمة</label>
              <input
                type="number"
                name="yearsOfService"
                value={form.yearsOfService}
                onChange={handleChange}
                placeholder="0"
                min="0"
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#1a1a2e]"
              />
            </div>
            <div>
              <label className="block text-sm font-semibold text-gray-700 mb-1">أشهر الخدمة (زيادة)</label>
              <input
                type="number"
                name="monthsOfService"
                value={form.monthsOfService}
                onChange={handleChange}
                placeholder="0"
                min="0"
                max="11"
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#1a1a2e]"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-semibold text-gray-700 mb-1">أيام الإجازة غير المستخدمة</label>
              <input
                type="number"
                name="unusedLeaveDays"
                value={form.unusedLeaveDays}
                onChange={handleChange}
                placeholder="0"
                min="0"
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#1a1a2e]"
              />
            </div>
            <div>
              <label className="block text-sm font-semibold text-gray-700 mb-1">ساعات العمل الإضافية الإجمالية</label>
              <input
                type="number"
                name="overtimeHours"
                value={form.overtimeHours}
                onChange={handleChange}
                placeholder="0"
                min="0"
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#1a1a2e]"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-semibold text-gray-700 mb-1">ساعات العمل اليومية</label>
              <select
                name="dailyHours"
                value={form.dailyHours}
                onChange={handleChange}
                className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#1a1a2e]"
              >
                <option value="6">6 ساعات</option>
                <option value="7">7 ساعات</option>
                <option value="8">8 ساعات (القانوني)</option>
                <option value="9">9 ساعات</option>
                <option value="10">10 ساعات</option>
              </select>
            </div>
          </div>

          <div className="flex gap-3 pt-2">
            <button
              onClick={calculate}
              disabled={!form.salary || (!form.yearsOfService && !form.monthsOfService)}
              className="flex-1 bg-[#1a1a2e] text-white py-3 rounded-lg font-bold text-sm hover:bg-[#2a2a4e] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              احسب الحقوق
            </button>
            <button
              onClick={reset}
              className="px-5 border border-gray-300 rounded-lg text-sm text-gray-600 hover:bg-gray-50 transition-colors"
            >
              إعادة
            </button>
          </div>
        </div>

        {/* Results */}
        {showResult && result && (
          <div className="bg-white rounded-xl shadow-sm p-6 space-y-5">
            <h2 className="font-bold text-lg text-[#1a1a2e] border-b pb-3">نتيجة الحساب</h2>

            {/* Summary cards */}
            <div className="grid grid-cols-2 gap-3">
              <div className="bg-blue-50 rounded-lg p-3 text-center">
                <div className="text-xs text-blue-600 mb-1">مكافأة نهاية الخدمة</div>
                <div className="font-bold text-blue-800">{result.endOfService.toFixed(0)} ₪</div>
                <div className="text-xs text-gray-400">المادة 40</div>
              </div>
              <div className="bg-green-50 rounded-lg p-3 text-center">
                <div className="text-xs text-green-600 mb-1">بدل الإشعار</div>
                <div className="font-bold text-green-800">{result.noticePay.toFixed(0)} ₪</div>
                <div className="text-xs text-gray-400">المادة 41</div>
              </div>
              <div className="bg-red-50 rounded-lg p-3 text-center">
                <div className="text-xs text-red-600 mb-1">بدل الفصل التعسفي</div>
                <div className="font-bold text-red-800">{result.unfairDismissal.toFixed(0)} ₪</div>
                <div className="text-xs text-gray-400">المادة 46</div>
              </div>
              <div className="bg-purple-50 rounded-lg p-3 text-center">
                <div className="text-xs text-purple-600 mb-1">بدل الإجازة السنوية</div>
                <div className="font-bold text-purple-800">{result.annualLeave.toFixed(0)} ₪</div>
                <div className="text-xs text-gray-400">المادة 47</div>
              </div>
              {result.overtime > 0 && (
                <div className="bg-orange-50 rounded-lg p-3 text-center col-span-2">
                  <div className="text-xs text-orange-600 mb-1">بدل ساعات العمل الإضافية</div>
                  <div className="font-bold text-orange-800">{result.overtime.toFixed(0)} ₪</div>
                  <div className="text-xs text-gray-400">المادة 42</div>
                </div>
              )}
            </div>

            {/* Total */}
            <div className="bg-[#1a1a2e] text-white rounded-xl p-4 text-center">
              <div className="text-sm opacity-80 mb-1">إجمالي المستحقات</div>
              <div className="text-3xl font-bold">{result.total.toFixed(0).toLocaleString()} ₪</div>
            </div>

            {/* Detailed breakdown */}
            <div>
              <h3 className="font-bold text-sm text-gray-700 mb-3">تفاصيل الحساب القانوني:</h3>
              <div className="space-y-2">
                {result.details.map((d, i) => (
                  <div key={i} className="bg-gray-50 rounded-lg px-3 py-2 text-xs text-gray-700 leading-relaxed">
                    {d}
                  </div>
                ))}
              </div>
            </div>

            {/* Legal basis */}
            <div className="border border-gray-200 rounded-lg p-4 text-xs text-gray-600">
              <div className="font-bold mb-2">الأساس القانوني:</div>
              <ul className="space-y-1">
                <li>• <strong>المادة 40:</strong> مكافأة نهاية الخدمة — شهر عن كل سنة عمل</li>
                <li>• <strong>المادة 41:</strong> بدل الإشعار — من شهر إلى ثلاثة أشهر</li>
                <li>• <strong>المادة 42:</strong> العمل الإضافي — 125% من الأجر العادي</li>
                <li>• <strong>المادة 46:</strong> الفصل التعسفي — شهران لكل سنة خدمة</li>
                <li>• <strong>المادة 47:</strong> الإجازة السنوية — 14 يوماً (21 بعد 5 سنوات)</li>
              </ul>
            </div>

            <button
              onClick={() => {
                const text = `حساب حقوق العمال - قانون العمل الفلسطيني رقم 7/2000\n\n${result.details.join('\n')}\n\nالإجمالي: ${result.total.toFixed(0)} شيكل`;
                navigator.clipboard.writeText(text).then(() => alert("تم نسخ النتيجة!"));
              }}
              className="w-full border border-[#1a1a2e] text-[#1a1a2e] py-2 rounded-lg text-sm font-semibold hover:bg-[#1a1a2e] hover:text-white transition-colors"
            >
              نسخ النتيجة
            </button>
          </div>
        )}

        {/* Link back */}
        <div className="text-center pb-6">
          <a href="/chat" className="text-sm text-[#1a1a2e] underline">
            العودة للمساعد القانوني ←
          </a>
        </div>
      </div>
    </div>
  );
}
