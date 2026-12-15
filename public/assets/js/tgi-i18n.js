(function () {
  const STORAGE_KEY = 'tgi_lang';

  const KEY_DICT_UR = {
    // Brand & Global Nav
    brandTitle: 'دی گریپس انسٹی ٹیوٹ',
    brandSub: 'آئی ٹی اور ای کامرس • عالمی داخلے',
    navHome: 'ہوم',
    navCourses: 'کورسز',
    navAdmissions: 'داخلے',
    navAbout: 'فیکلٹی و تعارف',
    navResources: 'وسائل و رابطہ',
    navVerify: 'سرٹیفکیٹ تصدیق',
    navCheckout: 'فیس چیک آؤٹ',
    navPortal: 'پورٹل لاگ ان',
    navStudent: 'طلبہ پورٹل',
    navAgent: 'ایجنٹ پورٹل',
    navAdmin: 'ایڈمن ڈیش بورڈ',
    admissionsOpenBadge: 'داخلے جاری ہیں',
    topbarAddressLabel: 'کیمپس:',
    topbarScheduleLabel: 'اوقات:',
    signOut: 'لاگ آؤٹ',

    // Home Hero & Sections
    heroBadge: 'دنیا بھر سے داخلے • عملی آئی ٹی اور ای کامرس تربیت',
    heroTitle: 'حقیقی ڈیجیٹل، ای کامرس اور سافٹ ویئر مہارتیں سیکھیں',
    heroSubtitle: 'ایمازون، شاپائف، ویب ڈویلپمنٹ، پائتھن، ایس ای او اور آئی ٹی فاؤنڈیشنز کی تربیت آن لائن (صبح/رات) اور فزیکل کیمپس (صبح/شام) بیچز میں حاصل کریں۔ داخلے کی منظوری پر تصدیق شدہ اسٹوڈنٹ و ایجنٹ آئی ڈی جاری کی جاتی ہے۔',
    heroPrimaryCta: 'داخلہ فارم پُر کریں',
    heroSecondaryCta: '20 کورسز دیکھیں',
    heroCaption: 'ایڈمن سے تصدیق شدہ شناختی کارڈ / بے فارم داخلے اور مستقل آئی ڈی',
    onlineModeTitle: 'آن لائن کلاسز',
    onlineModeDesc: 'دن اور رات کے لائیو انٹرایکٹو بیچز',
    physicalModeTitle: 'فزیکل کیمپس',
    physicalModeDesc: 'صبح و شام کے عملی لیب سیشنز',
    catalogueTitle: 'کورسز اور پروگرامز کی فہرست',
    catalogueSub: 'تمام انسٹی ٹیوٹ پروگرامز ایڈمن کے طے کردہ لچکدار فیس پلانز کے ساتھ — فیچرز اور فوائد کا موازنہ کرنے کے لیے کسی بھی کورس پر کلک کریں۔',
    allCourses: 'تمام کورسز (20)',
    catEcommerce: 'ای کامرس',
    catDigital: 'ڈیجیٹل اسکلز',
    catProgramming: 'پروگرامنگ',
    catIt: 'آئی ٹی فاؤنڈیشنز',
    viewPackages: 'تفصیلات اور پیکیجز دیکھیں',
    upcomingTitle: 'آنے والے بیچز اور شیڈول',
    socialHeading: 'سوشل میڈیا اور یوٹیوب پر جڑیں',
    publicMediaHeading: 'کیمپس میڈیا، ڈیمو ویڈیوز اور بروشرز',

    // Course Modal & Offer Comparison
    modalCourseBenefits: 'کورس کے فوائد',
    modalTargetAudience: 'یہ کورس کن لوگوں کے لیے ہے؟',
    modalPricingTiers: 'دستیاب فیس پیکیجز اور آفرز',
    modalCompareTitle: 'آفرز کا موازنہ (سنگل لائن فیچرز)',
    modalSelectApply: 'یہ پیکیج منتخب کر کے داخلہ لیں',
    modalReviews: 'طلبہ کے ریویوز',

    // Student Portal
    portalHeading: 'طلبہ ڈیش بورڈ',
    stuNavOverview: 'جائزہ و بیچز',
    stuNavCourses: 'کورسز و اسائنمنٹس',
    stuNavLectures: 'ریکارڈڈ لیکچرز و میڈیا',
    stuNavBatches: 'آنے والے بیچز (ایڈوانس بکنگ)',
    stuNavJobs: 'ملازمت کے مواقع',
    stuNavCertificates: 'تصدیق شدہ سرٹیفکیٹس',
    stuNavReferrals: 'حوالہ جات اور کریڈٹس',
    stuNavFinance: 'فیس اور لین دین',
    stuNavTickets: 'سپورٹ ٹکٹس',
    stuNavProfile: 'پروفائل اور ترتیبات',
    stuJobsHeading: 'آپ کے کورسز کے مطابق ملازمت کے مواقع',
    stuTicketsHeading: 'سپورٹ ٹکٹس اور مدد',

    // Agent Portal
    agentHeading: 'ایجنٹ ڈیش بورڈ',
    agtNavOverview: 'جائزہ و ہدف',
    agtNavNetwork: 'ریفرل نیٹ ورک',
    agtNavTargets: 'ماہانہ ٹارگٹ آفرز',
    agtNavBanking: 'بینک و نکلوانے کی تفصیل',
    agtNavProfile: 'پروفیشنل پروفائل',
    agtNavUpdates: 'ہدایات و خبریں',
    agtNavTickets: 'سپورٹ ٹکٹس',

    // Admin Portal
    adminHeading: 'ایڈمن کنٹرول سینٹر',
    admNavDashboard: 'ڈیش بورڈ',
    admNavAppearance: 'ظاہری شکل و ٹاپ بار',
    admNavSeoAds: 'ایس ای او، لوگو، سی ایس ایس و اشتہارات',
    admNavConnectivity: 'گوگل سائٹ کٹ و ایڈسینس',
    admNavVerifications: 'شناختی تصدیقات',
    admNavStudents: 'طلبہ و کریڈٹس',
    admNavAgents: 'ایجنٹس و ادائیگیاں',
    admNavCourses: 'کورسز، پیکیجز و فیچرز',
    admNavPayments: 'ادائیگیاں اور لیجر',
    admNavMedia: 'میڈیا، ویڈیو، پی ڈی ایف اپلوڈ',
    admNavBatches: 'بیچز، خبریں، فیکلٹی و ملازمتیں',
    admNavTickets: 'ممبر سپورٹ ٹکٹس',
    admNavProfile: 'ایڈمن پروفائل و پاس ورڈ',
    admNavSettings: 'قوانین و پرومو کوڈز',
    admNavUsers: 'تمام صارفین کا انتظام',
    admNavStudentRules: 'طلبہ کمیشن قوانین',
    admNavAgentRules: 'ایجنٹ کمیشن قوانین',
    admNavExports: 'ریکارڈ ایکسپورٹ (Excel/CSV/TXT)',
    admNavTeacherHealth: 'اساتذہ کارکردگی اور صحت',
    admNavTeacherAppeals: 'معطلی اپیلیں اور بحالی',
    admNavPackControls: 'سیمینارز، سی آر ایم اور پالیسیاں',
    packagesFullView: 'مکمل صفحہ دیکھیں',
    packagesCompactView: 'مختصر مینیو',

    // Common Actions
    btnApplyNow: 'ابھی اپلائی کریں',
    btnAdvanceBook: 'ایڈوانس سیٹ بک کریں',
    btnPauseCourse: 'کورس عارضی روکیں (Pause)',
    btnResumeCourse: 'کورس دوبارہ شروع کریں (Resume)',
    btnOpenTicket: 'نیا ٹکٹ کھولیں',
    btnSubmitReply: 'جواب بھیجیں',
    stuHourlyCreditsTitle: 'گھنٹہ وار کریڈٹ استعمال',
    stuShareCreditsTitle: 'طلبہ کے درمیان فوری کریڈٹ ٹرانسفر (بغیر ایڈمن منظوری)',
    stuNotificationsTitle: 'کارکردگی اور معلومات کے نوٹیفیکیشنز',
    agtNotificationsTitle: 'کارکردگی، انکوائری اور ضروری معلومات کے الرٹس',
    btnUseHourlyCredits: 'گھنٹہ وار کریڈٹس استعمال کریں',
    btnShareCredits: 'فوری کریڈٹس بھیجیں',
    btnMarkAllRead: 'سب پڑھے ہوئے نشان زد کریں',
    btnPlayVideo: 'ویڈیو چلائیں',
    btnViewPackages: 'پیکیجز دیکھیں',
    courseBriefingTitle: 'کورس فیچرز اور پالیسیز ویڈیو',
    admNavAnnouncements: 'اعلانات کی پٹی (Top Bar)',
    admNavPromotions: 'پروموشنز اور کوپن کوڈز',
    admNavPopups: 'پاپ اپ پیغامات',
    admNavDashConfig: 'رول ڈیش بورڈ کنفیگریشن',
    admNavMobileApi: 'موبائل ایپ API اور ڈیوائسز',
    admNavEmailOtp: 'ای میل SMTP اور OTP پالیسی',
    admNavBackups: 'بیک اپ اور بحالی (Restore)',
    admNavUpdates: 'محفوظ سسٹم اپ ڈیٹ اور مائیگریشن',
    admNavRbacSecurity: 'ایڈمن رولز، آڈٹ اور صفائی'
  };

  const PHRASE_UR = new Map([
    // Course Titles
    ['AMAZON', 'ایمازون (ای کامرس و پرائیویٹ لیبل)'],
    ['EBAY', 'ای بے سیلر اسٹور ٹریننگ'],
    ['SHOPIFY', 'شاپائف ڈراپ شپنگ اور ڈی ٹو سی برانڈنگ'],
    ['WORDPRESS', 'ورڈپریس ویب سائٹ اور ای کامرس ڈویلپمنٹ'],
    ['TRADING', 'انویسٹمنٹ، فاریکس اور کرپٹو ٹریڈنگ'],
    ['GRAPHIC DESIGN', 'گرافک ڈیزائننگ اور برانڈنگ'],
    ['SOCIAL MEDIA MARKETING', 'سوشل میڈیا مارکیٹنگ اور میٹا ایڈز'],
    ['SEO', 'سرچ انجن آپٹیمائزیشن (SEO)'],
    ['YOUTUBE', 'یوٹیوب آٹومیشن اور مونیٹائزیشن'],
    ['GOOGLE ADS', 'گوگل سرچ، ڈسپلے اور یوٹیوب ایڈز'],
    ['APP DEVELOPMENT', 'موبائل ایپ ڈویلپمنٹ'],
    ['PYTHON', 'پائتھن پروگرامنگ اور آٹومیشن'],
    ['JAVA', 'جاوا پروگرامنگ اور سافٹ ویئر ڈویلپمنٹ'],
    ['C#', 'سی شارپ (.NET) ڈیسک ٹاپ اور ویب ایپس'],
    ['C++', 'سی پلس پلس پروگرامنگ بنیاد'],
    ['WEB DEVELOPMENT', 'فل اسٹیک ویب ڈویلپمنٹ'],
    ['DATA SCIENCE', 'ڈیٹا سائنس اور اینالیٹکس'],
    ['AI', 'مصنوعی ذہانت (AI) اور پرامپٹ انجینئرنگ'],
    ['C.I.T – CERTIFICATE IN INFORMATION TECHNOLOGY', 'سی آئی ٹی — انفارمیشن ٹیکنالوجی سرٹیفکیٹ'],
    ['MS OFFICE & OFFICE WORK', 'ایم ایس آفس اور دفتری آٹومیشن'],

    // Categories
    ['E-Commerce', 'ای کامرس'],
    ['Digital Skills', 'ڈیجیٹل اسکلز'],
    ['Programming', 'پروگرامنگ'],
    ['IT Foundations', 'آئی ٹی فاؤنڈیشنز'],

    // Tier Names
    ['Foundation', 'بنیادی پیکیج (Foundation)'],
    ['Standard Lab', 'معیاری لیب پیکیج (Standard Lab)'],
    ['Pro Mentorship', 'پرو مینٹرشپ پیکیج (Pro Mentorship)'],
    ['Tier 1 — Foundation', 'درجہ 1 — بنیادی پیکیج'],
    ['Tier 2 — Standard Lab', 'درجہ 2 — معیاری لیب'],
    ['Tier 3 — Pro Mentorship', 'درجہ 3 — پرو مینٹرشپ'],

    // Durations & Schedules
    ['6 Weeks • Core Syllabus', '6 ہفتے • بنیادی نصاب'],
    ['10 Weeks • Practical Lab', '10 ہفتے • عملی لیب'],
    ['14 Weeks • 1-on-1 Audit', '14 ہفتے • ون آن ون رہنمائی'],
    ['Online Day', 'آن لائن صبح'],
    ['Online Night', 'آن لائن رات'],
    ['Physical Day', 'فزیکل صبح'],
    ['Physical Evening', 'فزیکل شام'],

    // Common Single-Line Comparison Features & Benefits
    ['Live Interactive Classes (Online / Campus)', 'لائیو انٹرایکٹو کلاسز (آن لائن / کیمپس)'],
    ['Live Online/Campus Classes', 'لائیو آن لائن یا کیمپس کلاسز'],
    ['Core Syllabus & Recorded Recap Notes', 'بنیادی نصاب اور ریکارڈڈ نوٹس'],
    ['Recorded Recap Notes', 'ریکارڈڈ ری کیپ نوٹس'],
    ['Weekly Practical Lab Assignments', 'ہفتہ وار عملی لیب اسائنمنٹس'],
    ['Graded Practical Labs & Assignments', 'گریڈڈ عملی لیبز اور اسائنمنٹس'],
    ['Graded Assignments', 'جانچی گئی اسائنمنٹس'],
    ['1-on-1 Portfolio & Store/Code Audit', 'ون آن ون پورٹ فولیو و پروجیکٹ آڈٹ'],
    ['Freelancing Profile & Client Acquisition Prep', 'فری لانسنگ پروفائل اور کلائنٹ کی تیاری'],
    ['Freelance Profile Prep', 'فری لانسنگ پروفائل کی تیاری'],
    ['Priority Career & Job Placement Support', 'ترجیحی کیریئر اور جاب پلیسمنٹ سپورٹ'],
    ['Verified TGI Completion Certificate', 'تصدیق شدہ ٹی جی آئی تکمیل سرٹیفکیٹ'],
    ['Completion Certificate', 'تکمیل کا سرٹیفکیٹ'],
    ['Dedicated WhatsApp Mentor Group', 'مخصوص واٹس ایپ مینٹر گروپ'],
    ['Build a complete, market-ready portfolio project', 'مارکیٹ کے معیار کا مکمل پریکٹیکل پروجیکٹ تیار کریں'],
    ['Gain freelance & remote job readiness on Upwork/Fiverr', 'فائیور اور اپ ورک پر فری لانسنگ اور ریموٹ جاب کی تیاری حاصل کریں'],
    ['Access course-matched career leads in Student Portal', 'طلبہ پورٹل میں کورس کے مطابق ملازمت کے مواقع حاصل کریں'],
    ['Receive QR-verifiable Certificate accepted by employers', 'آجروں کے لیے کیو آر تصدیق شدہ سرٹیفکیٹ حاصل کریں'],
    ['Aspiring sellers, students, freelancers, and business owners looking to launch practical income skills.', 'ای کامرس سیلرز، طلبہ، فری لانسرز اور کاروباری افراد جو عملی آمدنی کی مہارت سیکھنا چاہتے ہیں۔'],
    ['Beginners, students, and freelancers seeking practical career skills.', 'مبتدی، طلبہ اور فری لانسرز جو عملی کیریئر کی مہارت سیکھنا چاہتے ہیں۔'],

    // Statuses & Actions
    ['ACTIVE', 'فعال (Active)'],
    ['PAUSED', 'عارضی رکا ہوا (Paused)'],
    ['ADVANCE_BOOKED', 'ایڈوانس بک شدہ (Advance Booked)'],
    ['PENDING_FEE', 'فیس زیر التوا'],
    ['PENDING_REVIEW', 'تصدیق زیر التوا'],
    ['OPEN', 'کھلا ہے (Open)'],
    ['IN_PROGRESS', 'زیرِ کار (In Progress)'],
    ['RESOLVED', 'حل شدہ (Resolved)'],
    ['CLOSED', 'بند (Closed)'],
    ['Full-Time', 'فل ٹائم'],
    ['Full-Time On-Site', 'فل ٹائم آن سائٹ'],
    ['Remote', 'ریموٹ'],
    ['Worldwide Remote', 'عالمی ریموٹ'],
    ['Physical Campus', 'فزیکل کیمپس'],
    ['Remote Pakistan', 'ریموٹ'],
    ['Remote / Commission + Retainer', 'ریموٹ / کمیشن اور ماہانہ مشاہرہ'],
    ['Contract / Project-Based', 'کنٹریکٹ / پروجیکٹ پر مبنی'],
    ['HOURLY_USAGE', 'گھنٹہ وار استعمال'],
    ['CREDIT_SHARE_IN', 'موصولہ کریڈٹ شیئر'],
    ['CREDIT_SHARE_OUT', 'بھیجا گیا کریڈٹ شیئر'],
    ['COURSE_RESUME', 'کورس بحالی فیس'],
    ['WITHDRAWAL', 'کریڈٹ نکلوانا (PKR)'],
    ['CREDIT_TOPUP', 'کریڈٹ ٹاپ اپ'],
    ['REFERRAL_COMMISSION', 'ریفرل کمیشن'],
    ['PERFORMANCE', 'کارکردگی الرٹ'],
    ['INFO_REQUIRED', 'معلومات درکار ہیں'],
    ['INQUIRY', 'انکوائری / وضاحت'],
    ['ANNOUNCEMENT', 'انسٹی ٹیوٹ اعلان'],
    ['Starter Target', 'اسٹارٹر ٹارگٹ آفر'],
    ['Growth Target', 'گروتھ ٹارگٹ آفر'],
    ['Pro Agency', 'پرو ایجنسی آفر'],
    ['VERIFIED', 'تصدیق شدہ'],
    ['PENDING', 'زیرِ التوا'],
    ['REJECTED', 'مسترد شدہ'],
    ['APPLIED', 'درخواست دی گئی'],
    ['SHORTLISTED', 'منتخب فہرست میں (Shortlisted)'],
    ['HIRED', 'ملازمت پر رکھا گیا (Hired)'],
    ['COMPLETED', 'مکمل شدہ'],
    ['DROPPED', 'چھوڑا ہوا'],
    ['SALARY_PAYOUT', 'تنخواہ کی ادائیگی'],
    ['COURSE_FEE', 'کورس فیس'],
    ['Pay Salary', 'تنخواہ ادا کریں'],
    ['Apply Cr', 'کریڈٹ لاگو کریں'],
    ['Manage Students', 'طلبہ کا انتظام کریں'],
    ['Manage Agents', 'ایجنٹس کا انتظام کریں'],
    ['Manage Students & Credits', 'طلبہ اور کریڈٹس کا انتظام'],
    ['Manage Agents & Offers', 'ایجنٹس اور آفرز کا انتظام'],
    ['Payment QR Code', 'ادائیگی کیو آر کوڈ'],
    ['Scan to Pay', 'ادائیگی کے لیے اسکین کریں'],
    ['Enable', 'فعال کریں'],
    ['Disable', 'غیر فعال کریں'],
    ['Save Changes', 'تبدیلیاں محفوظ کریں'],
    ['Delete', 'حذف کریں'],
    ['Copy Account', 'اکاؤنٹ کاپی کریں'],
    ['Instructions', 'ہدایات'],
    ['Active', 'فعال'],
    ['Disabled', 'غیر فعال'],
    ['Manage Users', 'تمام صارفین کا انتظام'],
    ['Student Commission Rules', 'طلبہ کمیشن قوانین'],
    ['Agent Commission Rules', 'ایجنٹ کمیشن قوانین'],
    ['Export Records', 'ریکارڈ ایکسپورٹ کریں'],
    ['Send OTP Codes', 'او ٹی پی کوڈز بھیجیں'],
    ['Verify All 3 OTPs', 'تینوں او ٹی پی کی تصدیق کریں'],
    ['Two-Step Verification (2FA)', 'دو مرحلہ جاتی تصدیق (2FA)'],
    ['Full Page View', 'مکمل صفحہ دیکھیں'],
    ['Compact Menu', 'مختصر مینیو'],
    ['Upload File', 'فائل اپلوڈ کریں'],
    ['Credits Deducted', 'کٹوتی شدہ کریڈٹس'],
    ['Remaining Balance', 'بقیہ بیلنس'],
    ['Net Payable', 'کل قابلِ ادائیگی رقم'],
    ['Email OTP', 'ای میل او ٹی پی'],
    ['Phone (SMS) OTP', 'فون (SMS) او ٹی پی'],
    ['WhatsApp OTP', 'واٹس ایپ او ٹی پی'],
    ['ADMISSION_BONUS', 'داخلہ کمیشن بونس'],
    ['Policies Centre', 'پالیسیز سینٹر'],
    ['Account Health Score', 'اکاؤنٹ ہیلتھ اسکور'],
    ['Insufficient Data', 'ناکافی ڈیٹا'],
    ['Excellent', 'بہترین'],
    ['Good', 'عمدہ'],
    ['Average', 'اوسط'],
    ['Needs Improvement', 'بہتری کی ضرورت'],
    ['Critical', 'تشویشناک'],
    ['WARNING', 'انتباہ'],
    ['AT_RISK', 'خطرے میں'],
    ['UNDER_REVIEW', 'زیرِ جائزہ'],
    ['SUSPENDED', 'معطل'],
    ['APPEAL_PENDING', 'اپیل زیرِ التوا'],
    ['REINSTATED', 'بحال شدہ'],
    ['Submit Appeal', 'اپیل جمع کروائیں'],
    ['btnPlayVideo', 'ویڈیو چلائیں'],
    ['btnViewPackages', 'پیکیجز دیکھیں'],
    ['courseBriefingTitle', 'کورس فیچرز اور پالیسیز ویڈیو'],
    ['Credit Services', 'کریڈٹ سروسز'],
    ['Live Chat Support', 'لائیو چیٹ سپورٹ'],
    ['WAITING_CUSTOMER', 'صارف کے جواب کا منتظر'],
    ['WAITING_ADMIN', 'ایڈمن کے جواب کا منتظر'],
    ['PAYMENT_REQUIRED', 'ادائیگی درکار ہے'],
    ['BILLING_HOLD', 'بلنگ ہولڈ (ادائیگی باقی)'],
    ['PAID_IN_FULL', 'مکمل ادا شدہ'],
    ['DAILY', 'روزانہ'],
    ['WEEKLY', 'ہفتہ وار'],
    ['MONTHLY', 'ماہانہ'],
    ['ONE_TIME', 'ایک بار'],
    ['COURSE_PREPAID', 'کورس پری پیڈ والٹ'],
    ['CREDIT_WALLET', 'کریڈٹ والٹ'],
    ['SERVICE_CREDITS', 'سروس کریڈٹس']
  ]);

  function getLang() {
    try {
      return localStorage.getItem(STORAGE_KEY) === 'ur' ? 'ur' : 'en';
    } catch {
      return 'en';
    }
  }

  function translatePhrase(text) {
    if (!text) return '';
    const lang = getLang();
    if (lang !== 'ur') return String(text);
    const trimmed = String(text).trim();
    if (PHRASE_UR.has(trimmed)) return PHRASE_UR.get(trimmed);
    const upper = trimmed.toUpperCase();
    if (PHRASE_UR.has(upper)) return PHRASE_UR.get(upper);
    // Partial replacements for batch schedules / labels
    if (trimmed.includes('Online Night')) return trimmed.replace('Online Night', 'آن لائن رات');
    if (trimmed.includes('Online Day')) return trimmed.replace('Online Day', 'آن لائن صبح');
    if (trimmed.includes('Physical Day')) return trimmed.replace('Physical Day', 'فزیکل صبح');
    if (trimmed.includes('Physical Evening')) return trimmed.replace('Physical Evening', 'فزیکل شام');
    return trimmed;
  }

  function translateCourseField(course, field) {
    if (!course) return '';
    const lang = getLang();
    if (lang === 'ur') {
      const urKey = `${field}_ur`;
      if (Array.isArray(course[urKey]) && course[urKey].length) return course[urKey];
      if (typeof course[urKey] === 'string' && course[urKey].trim()) return course[urKey];
      if (Array.isArray(course[field])) return course[field].map((item) => translatePhrase(item));
      return translatePhrase(course[field] || '');
    }
    return course[field] || (Array.isArray(course[field]) ? [] : '');
  }

  function translatePkgField(pkg, field) {
    if (!pkg) return '';
    const lang = getLang();
    if (lang === 'ur') {
      const urKey = `${field}_ur`;
      if (Array.isArray(pkg[urKey]) && pkg[urKey].length) return pkg[urKey];
      if (typeof pkg[urKey] === 'string' && pkg[urKey].trim()) return pkg[urKey];
      if (Array.isArray(pkg[field])) return pkg[field].map((item) => translatePhrase(item));
      return translatePhrase(pkg[field] || '');
    }
    return pkg[field] || (Array.isArray(pkg[field]) ? [] : '');
  }

  function t(key, fallbackEn) {
    const lang = getLang();
    if (lang === 'ur' && KEY_DICT_UR[key]) return KEY_DICT_UR[key];
    return fallbackEn !== undefined ? fallbackEn : (KEY_DICT_UR[key] ? key : '');
  }

  function applyDomTranslations(lang = getLang()) {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ur' ? 'rtl' : 'ltr';

    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const key = el.getAttribute('data-i18n');
      if (!el.dataset.i18nEn) {
        el.dataset.i18nEn = el.textContent;
      }
      if (lang === 'ur' && KEY_DICT_UR[key]) {
        el.textContent = KEY_DICT_UR[key];
      } else if (el.dataset.i18nEn) {
        el.textContent = el.dataset.i18nEn;
      }
    });

    document.querySelectorAll('[data-ur-text]').forEach((el) => {
      if (!el.dataset.enText) el.dataset.enText = el.textContent;
      el.textContent = lang === 'ur' ? el.getAttribute('data-ur-text') : el.dataset.enText;
    });

    const toggleButtons = document.querySelectorAll('#langToggleBtn, [data-lang-toggle]');
    toggleButtons.forEach((btn) => {
      btn.textContent = lang === 'ur' ? 'EN / English' : 'اردو';
      btn.setAttribute('aria-pressed', lang === 'ur' ? 'true' : 'false');
    });
  }

  function setLang(nextLang) {
    const clean = nextLang === 'ur' ? 'ur' : 'en';
    try { localStorage.setItem(STORAGE_KEY, clean); } catch { /* ignore */ }
    applyDomTranslations(clean);
    window.dispatchEvent(new CustomEvent('tgi:langchange', { detail: { lang: clean } }));
  }

  function toggleLang() {
    setLang(getLang() === 'ur' ? 'en' : 'ur');
  }

  window.TGI_I18N = {
    getLang,
    setLang,
    toggleLang,
    t,
    translatePhrase,
    translateCourseField,
    translatePkgField,
    applyDomTranslations
  };

  window.addEventListener('DOMContentLoaded', () => {
    applyDomTranslations(getLang());
    document.querySelectorAll('#langToggleBtn, [data-lang-toggle]').forEach((btn) => {
      if (btn.dataset.i18nBound) return;
      btn.dataset.i18nBound = '1';
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        toggleLang();
      });
    });
  });
})();
