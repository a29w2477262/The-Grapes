import fs from 'node:fs';
import path from 'node:path';
import { hashPassword, sha256, safeResolveInDir } from './security.js';
import { isMysqlConfigured, persistSnapshotToMysql } from './mysqlAdapter.js';

// Normalized Relational Data Store (mirroring all 32 SQL tables + Foreign Key integrity)
const COURSE_SEED = [
  ['amazon', 'AMAZON', 'ecommerce', 'E-Commerce', 'storefront', '/assets/images/course_ecommerce.jpg', 'Private label, wholesale FBA, product hunting, sourcing, and Seller Central operations.', 4.9, 128],
  ['ebay', 'EBAY', 'ecommerce', 'E-Commerce', 'shopping_bag', '/assets/images/course_ecommerce.jpg', 'eBay account management, product listing optimization, dropshipping compliance, and order fulfillment.', 4.8, 94],
  ['shopify', 'SHOPIFY', 'ecommerce', 'E-Commerce', 'store', '/assets/images/course_ecommerce.jpg', 'Theme customization, local & international Shopify stores, payment gateways, and conversion apps.', 4.9, 112],
  ['tiktok-shop', 'TIKTOK SHOP', 'ecommerce', 'E-Commerce', 'video_call', '/assets/images/course_ecommerce.jpg', 'TikTok Shop UK/US onboarding, affiliate creator outreach, live selling, and product catalog scaling.', 4.7, 76],
  ['daraz', 'DARAZ', 'ecommerce', 'E-Commerce', 'local_mall', '/assets/images/course_ecommerce.jpg', 'Pakistan local marketplace seller registration, Daraz Mall branding, campaigns, and logistics.', 4.8, 88],
  ['walmart', 'WALMART', 'ecommerce', 'E-Commerce', 'inventory_2', '/assets/images/course_ecommerce.jpg', 'Walmart Marketplace 2-step & WFS operations, seller metrics, and multi-channel catalog sync.', 4.7, 54],
  ['seo', 'S.E.O – SEARCH ENGINE OPTIMIZATION', 'digital', 'Digital Skills', 'search', '/assets/images/course_digital_marketing.jpg', 'On-page, technical, off-page SEO, keyword research, Google Search Console, and link authority.', 4.9, 103],
  ['video-editing', 'VIDEO EDITING', 'digital', 'Digital Skills', 'movie_edit', '/assets/images/course_creative_video.jpg', 'Premiere Pro & CapCut workflows, reels pacing, color grading, motion graphics, and audio cleanup.', 4.8, 82],
  ['graphics-designing', 'GRAPHICS DESIGNING', 'digital', 'Digital Skills', 'palette', '/assets/images/course_creative_video.jpg', 'Adobe Photoshop, Illustrator, brand identity, social creatives, and print/packaging layouts.', 4.9, 119],
  ['youtube-automation', 'YOUTUBE AUTOMATION', 'digital', 'Digital Skills', 'smart_display', '/assets/images/course_creative_video.jpg', 'Faceless channel niche selection, scriptwriting workflows, retention editing, and RPM monetization.', 4.7, 69],
  ['forex-trading', 'FOREX TRADING', 'digital', 'Digital Skills', 'candlestick_chart', '/assets/images/course_digital_marketing.jpg', 'Market structure, price action, risk management, position sizing, and trading psychology.', 4.6, 61],
  ['freelancing', 'FREELANCING', 'digital', 'Digital Skills', 'work', '/assets/images/course_digital_marketing.jpg', 'Upwork & Fiverr profile positioning, winning proposals, client communication, and escrow payments.', 4.9, 141],
  ['digital-marketing', 'DIGITAL MARKETING', 'digital', 'Digital Skills', 'campaign', '/assets/images/course_digital_marketing.jpg', 'Meta Ads Manager, Google Ads, funnel tracking, pixel setup, and local business lead generation.', 4.8, 97],
  ['python', 'PYTHON', 'programming', 'Programming', 'terminal', '/assets/images/course_programming_it.jpg', 'Core Python syntax, data structures, OOP, automation scripts, APIs, and backend logic.', 4.9, 85],
  ['cpp', 'C/C++ LANGUAGE', 'programming', 'Programming', 'code', '/assets/images/course_programming_it.jpg', 'Structured programming, pointers, memory fundamentals, problem solving, and university prep.', 4.8, 74],
  ['web-development', 'WEB DEVELOPMENT', 'programming', 'Programming', 'language', '/assets/images/course_programming_it.jpg', 'HTML5, CSS3, Tailwind, JavaScript, PHP/MySQL, REST APIs, and responsive full-stack projects.', 4.9, 134],
  ['windows-server', 'WINDOWS SERVER', 'it', 'IT Foundations', 'dns', '/assets/images/course_programming_it.jpg', 'Active Directory, DNS, DHCP, Group Policy, user administration, and local network lab setup.', 4.7, 46],
  ['omc', 'O.M.C – OFFICE MANAGEMENT', 'it', 'IT Foundations', 'description', '/assets/images/course_programming_it.jpg', 'Microsoft Word, Excel formulas & dashboards, PowerPoint decks, email etiquette, and Urdu/English typing.', 4.8, 110],
  ['cit', 'C.I.T – CERTIFICATE IN INFORMATION TECHNOLOGY', 'it', 'IT Foundations', 'computer', '/assets/images/course_programming_it.jpg', 'Complete 6-month IT diploma covering office tools, internet skills, basic web, and hardware.', 4.9, 152],
  ['data-entry', 'DATA ENTRY – DATA ENTRY EXPERTISE', 'it', 'IT Foundations', 'table_view', '/assets/images/course_programming_it.jpg', 'High-speed accurate typing, spreadsheet cleaning, CRM entry, web research, and PDF conversion.', 4.8, 89]
];

function createInitialStore() {
  const now = new Date().toISOString();

  const system_settings = new Map([
    ['credit_rate_pkr', '10'],
    ['default_monthly_target', '4'],
    ['default_commission_pct', '5.00'],
    ['default_base_salary_pkr', '10000'],
    ['min_withdrawal_credits', '500'],
    ['agent_min_withdrawal_credits', '500'],
    ['agent_per_admission_credits', '50'],
    ['agent_first_month_fee_pct', '10.00'],
    ['student_min_withdrawal_credits', '300'],
    ['student_per_referral_credits', '25'],
    ['student_first_month_fee_pct', '5.00'],
    ['student_signup_fee_pkr', '0'],
    ['agent_signup_fee_pkr', '0'],
    ['course_resume_credit_fee', '50'],
    ['hourly_credit_rate', '5']
  ]);

  // Note: No hardcoded literal passwords. Accounts start unclaimed (password_hash = null)
  // unless ADMIN_PASSCODE env var is set; users can claim first-run password once in Login UI or register via Admissions.
  const users = [
    {
      id: 1,
      static_id: 'TGI-ADM-0001',
      role: 'ADMIN',
      full_name: 'M Awais (Principal Admin)',
      father_name: 'Muhammad Sadiq',
      gender: 'Male',
      dob: '1992-05-14',
      email: 'admin@thegrapesinstitute.pk',
      phone: '03309996272',
      whatsapp: '03309996272',
      address: 'Main Campus, Mian Channu',
      city: 'Mian Channu',
      province: 'Punjab',
      country: 'Pakistan',
      dp_url: '',
      short_bio: 'Principal Administrator & Lead E-Commerce Mentor at The Grapes Institute, Mian Channu.',
      password_hash: null,
      status: 'ACTIVE',
      two_factor_enabled: false,
      two_factor_channel: 'EMAIL',
      otp_verified_channels: { email: true, phone: true, whatsapp: true },
      credit_balance: 0,
      service_credits: 0,
      prepaid_fee_pkr: 0,
      guardian_name: '',
      guardian_phone: '',
      is_minor: false,
      hold_status: 'NONE',
      hold_reason: '',
      is_gov_teacher: false,
      gov_permission_confirmed: false,
      referred_by_user_id: null,
      referred_by_code_id: null,
      admission_bonus_awarded: false,
      fee_commission_awarded: false,
      created_at: now,
      updated_at: now
    },
    {
      id: 2,
      static_id: 'TGI-FAC-0101',
      role: 'FACULTY',
      full_name: 'Rana Shawal',
      father_name: 'Rana Akram',
      gender: 'Male',
      dob: '1994-09-21',
      email: 'faculty@thegrapesinstitute.pk',
      phone: '03048094651',
      whatsapp: '03048094651',
      address: 'Mian Channu Campus',
      city: 'Mian Channu',
      province: 'Punjab',
      country: 'Pakistan',
      password_hash: null,
      status: 'ACTIVE',
      two_factor_enabled: false,
      two_factor_channel: 'EMAIL',
      otp_verified_channels: { email: true, phone: true, whatsapp: true },
      credit_balance: 0,
      service_credits: 0,
      prepaid_fee_pkr: 0,
      guardian_name: '',
      guardian_phone: '',
      is_minor: false,
      hold_status: 'NONE',
      hold_reason: '',
      is_gov_teacher: false,
      gov_permission_confirmed: false,
      teacher_account_status: 'ACTIVE',
      assigned_course_ids: [1, 16, 19],
      referred_by_user_id: null,
      referred_by_code_id: null,
      admission_bonus_awarded: false,
      fee_commission_awarded: false,
      created_at: now,
      updated_at: now
    },
    {
      id: 3,
      static_id: 'TGI-AGT-0419',
      role: 'AGENT',
      full_name: 'Usman Tariq',
      father_name: 'Tariq Mahmood',
      gender: 'Male',
      dob: '1998-03-10',
      email: 'agent@thegrapesinstitute.pk',
      phone: '03017765432',
      whatsapp: '03017765432',
      address: 'Allama Iqbal Road, Mian Channu',
      city: 'Mian Channu',
      province: 'Punjab',
      country: 'Pakistan',
      password_hash: null,
      status: 'ACTIVE',
      two_factor_enabled: false,
      two_factor_channel: 'EMAIL',
      otp_verified_channels: { email: true, phone: true, whatsapp: true },
      credit_balance: 1450,
      service_credits: 0,
      prepaid_fee_pkr: 0,
      guardian_name: '',
      guardian_phone: '',
      is_minor: false,
      hold_status: 'NONE',
      hold_reason: '',
      is_gov_teacher: false,
      gov_permission_confirmed: false,
      referred_by_user_id: null,
      referred_by_code_id: null,
      admission_bonus_awarded: false,
      fee_commission_awarded: false,
      created_at: now,
      updated_at: now
    },
    {
      id: 4,
      static_id: 'TGI-STU-1042',
      role: 'STUDENT',
      full_name: 'Muhammad Bilal',
      father_name: 'Tariq Mahmood',
      gender: 'Male',
      dob: '2003-07-18',
      email: 'student@thegrapesinstitute.pk',
      phone: '03124567890',
      whatsapp: '03124567890',
      address: 'Garden Town, Mian Channu',
      city: 'Mian Channu',
      province: 'Punjab',
      country: 'Pakistan',
      password_hash: null,
      status: 'ACTIVE',
      two_factor_enabled: false,
      two_factor_channel: 'EMAIL',
      otp_verified_channels: { email: true, phone: true, whatsapp: true },
      credit_balance: 150,
      service_credits: 25,
      prepaid_fee_pkr: 4000,
      guardian_name: 'Tariq Mahmood',
      guardian_phone: '03001122334',
      is_minor: false,
      hold_status: 'NONE',
      hold_reason: '',
      is_gov_teacher: false,
      gov_permission_confirmed: false,
      referred_by_user_id: 3,
      referred_by_code_id: null,
      admission_bonus_awarded: true,
      fee_commission_awarded: true,
      created_at: now,
      updated_at: now
    },
    {
      id: 5,
      static_id: null,
      role: 'STUDENT',
      full_name: 'Ayesha Siddiqui',
      father_name: 'Khalid Siddiqui',
      gender: 'Female',
      dob: '2004-02-11',
      email: 'ayesha.siddiqui@example.pk',
      phone: '03009876543',
      whatsapp: '03009876543',
      address: 'Civil Lines, Khanewal',
      city: 'Khanewal',
      province: 'Punjab',
      country: 'Pakistan',
      password_hash: null,
      status: 'PENDING_REVIEW',
      two_factor_enabled: false,
      two_factor_channel: 'EMAIL',
      otp_verified_channels: { email: true, phone: true, whatsapp: true },
      credit_balance: 0,
      service_credits: 0,
      prepaid_fee_pkr: 0,
      guardian_name: 'Khalid Siddiqui',
      guardian_phone: '03009876540',
      is_minor: false,
      hold_status: 'NONE',
      hold_reason: '',
      is_gov_teacher: false,
      gov_permission_confirmed: false,
      referred_by_user_id: 3,
      referred_by_code_id: 1,
      admission_bonus_awarded: false,
      fee_commission_awarded: false,
      created_at: now,
      updated_at: now
    }
  ];

  const courses = COURSE_SEED.map((c, idx) => {
    const benefitsByCat = {
      ecommerce: [
        'Launch & scale real client/personal stores with live marketplace tools',
        'Hands-on product hunting, supplier sourcing & listing optimization',
        'Freelancing client-acquisition & agency workflow templates',
        'Verified institute certificate & course-matched job board access'
      ],
      digital: [
        'Practical client campaign setup & analytics mastery',
        'Portfolio-ready case studies & live tool workflows',
        'High-demand remote freelance & agency skills',
        'Verified institute certificate & career placement support'
      ],
      programming: [
        'Build deployed real-world web & software projects',
        'Master clean logic, databases, APIs & debugging workflows',
        'Code reviews & GitHub portfolio preparation for remote jobs',
        'Verified institute certificate & junior developer placement support'
      ],
      it: [
        'Job-ready office automation, spreadsheet & IT administration skills',
        'Practical lab exercises on real desktop & server environments',
        'High-speed documentation, data cleaning & accuracy benchmarks',
        'Recognized diploma/certificate for local & remote roles'
      ]
    };
    const audienceByCat = {
      ecommerce: 'Beginners, university students, entrepreneurs & aspiring Virtual Assistants launching e-commerce businesses.',
      digital: 'Creators, freelancers, business owners & job seekers building high-income digital skills.',
      programming: 'Students, career switchers & aspiring developers targeting local tech houses or remote coding roles.',
      it: 'Matric/Inter students, office staff & job applicants seeking foundational IT and office fluency.'
    };
    return {
      id: idx + 1,
      slug: c[0],
      title: c[1],
      title_ur: '',
      category: c[2],
      category_label: c[3],
      icon_name: c[4],
      thumbnail_url: c[5],
      feature_video_url: '',
      policy_video_url: '',
      description: c[6],
      description_ur: '',
      benefits: benefitsByCat[c[2]] || benefitsByCat.it,
      benefits_ur: [],
      target_audience: audienceByCat[c[2]] || audienceByCat.it,
      target_audience_ur: '',
      seo_title: '',
      seo_description: '',
      seo_keywords: '',
      rating: c[7],
      review_count: c[8],
      show_stars: 1,
      online_day: 1,
      online_night: 1,
      physical_day: 1,
      physical_evening: idx % 2 === 0 ? 1 : 0,
      is_active: 1,
      sort_order: idx + 1
    };
  });

  const course_packages = [];
  let pkgId = 1;
  for (const course of courses) {
    const baseFee = course.category === 'programming' ? 14000 : course.category === 'ecommerce' ? 12000 : 10000;
    course_packages.push(
      {
        id: pkgId++,
        course_id: course.id,
        tier_name: 'Tier 1 — Foundation',
        tier_name_ur: '',
        fee_pkr: baseFee,
        duration_summary: '6 Weeks • Core Syllabus',
        description: 'Core syllabus, recorded notes, and live batch schedule access.',
        features: [
          'Core video lessons & PDF notes',
          'Group class Q&A access',
          'Completion record'
        ],
        features_ur: [],
        is_featured: 0,
        is_active: 1
      },
      {
        id: pkgId++,
        course_id: course.id,
        tier_name: 'Tier 2 — Standard Lab',
        tier_name_ur: '',
        fee_pkr: baseFee + 6000,
        duration_summary: '10 Weeks • Practical Lab',
        description: 'Full practical labs, weekly assignments, instructor feedback & verified certificate.',
        features: [
          'Everything in Foundation',
          'Weekly graded practical labs',
          'Verified QR Certificate included',
          'Course-matched job board access'
        ],
        features_ur: [],
        is_featured: 1,
        is_active: 1
      },
      {
        id: pkgId++,
        course_id: course.id,
        tier_name: 'Tier 3 — Pro Mentorship',
        tier_name_ur: '',
        fee_pkr: baseFee + 14000,
        duration_summary: '14 Weeks • 1-on-1 Audit',
        description: '1-on-1 store/project review, portfolio audit & priority career support.',
        features: [
          'Everything in Standard Lab',
          '1-on-1 live mentor project audit',
          'Freelance & job interview prep',
          'Priority support & alumni tools'
        ],
        features_ur: [],
        is_featured: 0,
        is_active: 1
      }
    );
  }

  const referral_codes = [
    {
      id: 1,
      code: 'TGI-FREE-STU26',
      eligible_role: 'STUDENT',
      waives_signup_fee: 1,
      bonus_credits: 50,
      max_uses: 100,
      used_count: 1,
      is_active: 1,
      expires_at: '2027-12-31T23:59:59Z',
      created_by: 1,
      created_at: now
    },
    {
      id: 2,
      code: 'TGI-FREE-AGT26',
      eligible_role: 'AGENT',
      waives_signup_fee: 1,
      bonus_credits: 100,
      max_uses: 50,
      used_count: 0,
      is_active: 1,
      expires_at: '2027-12-31T23:59:59Z',
      created_by: 1,
      created_at: now
    }
  ];

  const identity_documents = [
    {
      id: 1,
      user_id: 4,
      doc_type: 'CNIC',
      doc_number_hash: sha256('36102-1234567-1'),
      photo_name: 'bilal_photo.jpg',
      front_name: 'bilal_cnic_front.jpg',
      back_name: 'bilal_cnic_back.jpg',
      duplicate_flag: 0,
      verified_by: 1,
      verified_at: now,
      created_at: now
    },
    {
      id: 2,
      user_id: 5,
      doc_type: 'BAY_FORM',
      doc_number_hash: sha256('36102-7654321-2'),
      photo_name: 'ayesha_photo.jpg',
      front_name: 'ayesha_bayform.jpg',
      back_name: null,
      duplicate_flag: 0,
      verified_by: null,
      verified_at: null,
      created_at: now
    }
  ];

  const enrollments = [
    {
      id: 1,
      student_id: 4,
      course_id: 19, // C.I.T
      package_id: (19 - 1) * 3 + 2,
      study_mode: 'PHYSICAL',
      shift_slot: 'DAY',
      status: 'ACTIVE',
      enrolled_at: now
    },
    {
      id: 2,
      student_id: 4,
      course_id: 1, // AMAZON
      package_id: 2,
      study_mode: 'ONLINE',
      shift_slot: 'NIGHT',
      status: 'ACTIVE',
      enrolled_at: now
    },
    {
      id: 3,
      student_id: 5,
      course_id: 16, // WEB DEVELOPMENT
      package_id: (16 - 1) * 3 + 2,
      study_mode: 'ONLINE',
      shift_slot: 'DAY',
      status: 'PENDING_FEE',
      enrolled_at: now
    }
  ];

  const lectures = [
    {
      id: 1,
      course_id: 1,
      batch_label: 'Online Night • Batch 04',
      title: 'Module 01 — Amazon FBA Product Hunting & Helium 10 Filters',
      video_path: 'lecture_01_amazon_fba.mp4',
      duration_seconds: 2640,
      watch_enabled: 1,
      download_enabled: 0,
      created_at: now
    },
    {
      id: 2,
      course_id: 19,
      batch_label: 'Physical Day • Batch 09',
      title: 'Module 01 — Computer Fundamentals, OS & File Security',
      video_path: 'lecture_01_cit_foundations.mp4',
      duration_seconds: 2100,
      watch_enabled: 1,
      download_enabled: 1,
      created_at: now
    }
  ];

  const lecture_progress = [
    {
      id: 1,
      lecture_id: 1,
      student_id: 4,
      watched_seconds: 1850,
      status: 'IN_PROGRESS',
      updated_at: now
    }
  ];

  const course_modules_assignments = [
    {
      id: 1,
      course_id: 1,
      module_title: 'Week 1: Amazon Niche Validation Sheet',
      notes_file_path: 'amazon_week1_notes.pdf',
      due_date: '2026-12-20T23:59:59Z'
    },
    {
      id: 2,
      course_id: 19,
      module_title: 'Week 2: MS Excel Formulas & Payroll Workbook',
      notes_file_path: 'cit_excel_lab.pdf',
      due_date: '2026-12-22T23:59:59Z'
    }
  ];

  const assignment_submissions = [
    {
      id: 1,
      module_id: 2,
      student_id: 4,
      file_path: 'bilal_payroll_lab.xlsx',
      file_url: '',
      submission_note: 'Completed payroll formulas & totals.',
      score: 92,
      status: 'GRADED',
      submitted_at: now
    }
  ];

  const course_reviews = [
    {
      id: 1,
      course_id: 1,
      student_id: 4,
      rating: 5,
      review_text: 'Practical Seller Central sessions with real product sourcing checklists.',
      is_published: 1,
      created_at: now
    }
  ];

  const agent_profiles = [
    {
      user_id: 3,
      outreach_focus: 'Khanewal & Mian Channu Colleges',
      bio: 'Verified regional admissions advisor guiding students into E-Commerce and Web tracks.',
      bank_provider: 'Meezan Bank',
      account_title: 'Usman Tariq',
      iban_or_wallet: 'PK36MEZN0001234567890123',
      branch_city: 'Mian Channu',
      bank_verified: 1,
      preferred_target_package_id: null,
      custom_commission_pct: null,
      custom_monthly_target: null,
      custom_base_salary_pkr: null,
      updated_at: now
    }
  ];

  const target_packages = [
    { id: 1, name: 'Starter Target', min_admissions: 4, credit_cost: 500, base_salary_pkr: 10000, commission_pct: 5.0, is_active: 1 },
    { id: 2, name: 'Growth Target', min_admissions: 8, credit_cost: 900, base_salary_pkr: 22000, commission_pct: 6.0, is_active: 1 },
    { id: 3, name: 'Pro Agency', min_admissions: 15, credit_cost: 1500, base_salary_pkr: 45000, commission_pct: 8.0, is_active: 1 }
  ];

  const agent_target_subscriptions = [
    {
      id: 1,
      agent_id: 3,
      package_id: 1,
      month_key: '2026-12',
      credits_paid: 500,
      valid_admissions_count: 3,
      status: 'ACTIVE',
      activated_at: now
    }
  ];

  const payment_methods = [
    {
      id: 1,
      title: 'Meezan Bank IBAN',
      method_type: 'BANK',
      provider_name: 'Meezan Bank (Mian Channu Branch)',
      account_title: 'The Grapes Institute',
      account_number: 'PK42MEZN0004510104829110',
      account_details: 'The Grapes Institute — PK42MEZN0004510104829110 (Mian Channu)',
      instructions: 'Transfer exact fee or top-up amount to Meezan IBAN and enter your bank TID/reference with receipt screenshot.',
      qr_code_url: '',
      supported_for: 'ALL',
      sort_order: 1,
      is_active: 1
    },
    {
      id: 2,
      title: 'JazzCash Merchant',
      method_type: 'MOBILE_WALLET',
      provider_name: 'JazzCash Business',
      account_title: 'M Awais — Merchant Account',
      account_number: '0330-9996272',
      account_details: '0330-9996272 (M Awais — Merchant Account)',
      instructions: 'Send via JazzCash App/Till or scan QR code, then submit the 12-digit TID.',
      qr_code_url: '',
      supported_for: 'ALL',
      sort_order: 2,
      is_active: 1
    },
    {
      id: 3,
      title: 'Easypaisa Account',
      method_type: 'MOBILE_WALLET',
      provider_name: 'Easypaisa Official',
      account_title: 'Rana Shawal — Institute Official',
      account_number: '0304-8094651',
      account_details: '0304-8094651 (Rana Shawal — Institute Official)',
      instructions: 'Send via Easypaisa App or scan QR code, then submit your transaction ID and screenshot.',
      qr_code_url: '',
      supported_for: 'ALL',
      sort_order: 3,
      is_active: 1
    }
  ];

  const transactions = [
    {
      id: 1,
      tx_code: 'TX-9041',
      user_id: 4,
      tx_type: 'COURSE_FEE',
      payment_method_id: 1,
      amount_pkr: 16000,
      credits_delta: 0,
      tx_reference: 'MZN-8834210',
      receipt_path: 'slip_9041.jpg',
      status: 'VERIFIED',
      reviewed_by: 1,
      created_at: now
    },
    {
      id: 2,
      tx_code: 'TX-9042',
      user_id: 3,
      tx_type: 'CREDIT_TOPUP',
      payment_method_id: 2,
      amount_pkr: 5000,
      credits_delta: 500,
      tx_reference: 'JC-449012',
      receipt_path: 'topup_9042.jpg',
      status: 'PENDING',
      reviewed_by: null,
      created_at: now
    }
  ];

  const upcoming_batches = [
    { id: 1, course_id: 1, schedule_mode: 'Online Night (8:00 PM PKT)', start_date: '2026-12-15', seats_available: 12, is_active: 1 },
    { id: 2, course_id: 16, schedule_mode: 'Physical Day (11:00 AM PKT)', start_date: '2026-12-18', seats_available: 10, is_active: 1 },
    { id: 3, course_id: 19, schedule_mode: 'Physical Evening (4:00 PM PKT)', start_date: '2026-12-22', seats_available: 15, is_active: 1 }
  ];

  const announcements_policies = [
    {
      id: 1,
      category: 'OFFER',
      audience: 'AGENT',
      title: 'December Agent Bonus: +2% Commission on Pro Agency Targets',
      body: 'Verified agents hitting 15+ admissions in December receive an additional 2% bonus payout upon admin verification.',
      is_active: 1,
      created_at: now
    },
    {
      id: 2,
      category: 'NOTICE',
      audience: 'ALL',
      title: 'New Physical Lab Timing in Mian Channu',
      body: 'Morning and Evening air-conditioned computer lab batches open for C.I.T, O.M.C, and Web Development.',
      is_active: 1,
      created_at: now
    },
    {
      id: 3,
      category: 'POLICY',
      audience: 'ALL',
      title: 'CNIC / Bay-Form Mandatory Verification Policy',
      body: 'Static IDs (TGI-STU-XXXX / TGI-AGT-XXXX) are issued strictly after Admin review of authentic CNIC or Bay-Form documents.',
      is_active: 1,
      created_at: now
    }
  ];

  const faculty_directory = [
    {
      id: 1,
      full_name: 'M Awais',
      specialty: 'Amazon FBA, Shopify & E-Commerce Operations',
      bio: 'Senior marketplace strategist leading Amazon Private Label, Wholesale FBA, and Shopify brand launches in Mian Channu.',
      contact_phone: '03309996272',
      rating: 4.9,
      review_count: 142,
      is_active: 1
    },
    {
      id: 2,
      full_name: 'Rana Shawal',
      specialty: 'Full-Stack Web Development, Python & IT Systems',
      bio: 'Software engineering instructor specializing in Python, C/C++, modern Web Development, and Windows Server administration.',
      contact_phone: '03048094651',
      rating: 4.9,
      review_count: 118,
      is_active: 1
    }
  ];

  const certificates = [
    {
      id: 1,
      cert_code: 'CERT-TGI-2026-881',
      student_id: 4,
      course_id: 19,
      issued_at: '2026-11-20T10:00:00Z',
      status: 'VERIFIED'
    }
  ];

  const audit_logs = [
    {
      id: 1,
      actor_id: 1,
      action: 'SYSTEM_BOOT',
      target_table: 'system_settings',
      target_id: 'credit_rate_pkr',
      details_json: JSON.stringify({ note: 'Initial institute catalog and relational schema seeded' }),
      ip_address: '127.0.0.1',
      created_at: now
    }
  ];

  const media_library = [
    {
      id: 1,
      course_id: 1,
      category: 'SYLLABUS',
      media_type: 'PDF',
      title: 'Amazon FBA & Wholesale Starter Syllabus (PDF Guide)',
      description: 'Downloadable module breakdown, Helium 10 checklist & supplier verification sheet.',
      file_url: 'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf',
      private_file_name: '',
      file_name: 'amazon_syllabus_guide.pdf',
      mime_type: 'application/pdf',
      size_bytes: 13264,
      storage_mode: 'PUBLIC',
      visibility_scope: 'PUBLIC',
      is_public: 1,
      watch_enabled: 1,
      download_enabled: 1,
      allow_rating: 1,
      allow_comments: 1,
      is_archived: 0,
      starts_at: null,
      ends_at: null,
      created_at: now,
      updated_at: now
    },
    {
      id: 2,
      course_id: 19,
      category: 'CAMPUS',
      media_type: 'PHOTO',
      title: 'Mian Channu Practical Computer Lab Tour',
      description: 'Inside our modern workstation lab for C.I.T, Web Development, and E-Commerce practicals.',
      file_url: '/assets/images/campus_lab.jpg',
      private_file_name: '',
      file_name: 'mian_channu_campus_lab.jpg',
      mime_type: 'image/jpeg',
      size_bytes: 84200,
      storage_mode: 'PUBLIC',
      visibility_scope: 'PUBLIC',
      is_public: 1,
      watch_enabled: 1,
      download_enabled: 1,
      allow_rating: 1,
      allow_comments: 1,
      is_archived: 0,
      starts_at: null,
      ends_at: null,
      created_at: now,
      updated_at: now
    }
  ];

  const employers = [
    {
      id: 1,
      name: 'GrapeCommerce Solutions',
      industry: 'E-Commerce & Marketplace Operations',
      city: 'Mian Channu / Remote',
      website: 'https://thegrapesofficial.com',
      contact_person: 'HR Desk — GrapeCommerce',
      contact_email: 'careers@thegrapesofficial.com',
      contact_phone: '03309996272',
      status: 'ACTIVE',
      is_archived: 0,
      created_at: now,
      updated_at: now
    },
    {
      id: 2,
      name: 'TechValley Pakistan',
      industry: 'Software & Web Engineering',
      city: 'Lahore / Remote',
      website: '',
      contact_person: 'Talent Acquisition Lead',
      contact_email: 'talent@techvalley.example.pk',
      contact_phone: '03048094651',
      status: 'ACTIVE',
      is_archived: 0,
      created_at: now,
      updated_at: now
    }
  ];

  const job_opportunities = [
    {
      id: 1,
      employer_id: 1,
      course_id: 1,
      title: 'Junior Amazon Seller Central VA',
      company: 'GrapeCommerce Solutions (Global Remote / Hybrid)',
      location: 'Worldwide Remote / Hybrid',
      work_mode: 'HYBRID',
      job_type: 'Full-Time / Freelance',
      salary_pkr: 'Rs. 45,000 – 85,000 / mo',
      description: 'Manage product hunting, Helium 10 reports, PPC bid checks & daily Seller Central health for international brands.',
      apply_url: '',
      deadline_at: null,
      eligibility: {
        required_course_ids: [1],
        required_skills: ['Helium 10', 'Product Hunting', 'Seller Central'],
        certifications_required: ['Amazon FBA Certificate'],
        education_level: 'Intermediate / Matric',
        min_experience_years: 0,
        languages: ['English', 'Urdu'],
        location_rule: 'Worldwide / Remote',
        work_mode: 'HYBRID',
        allowed_gender: 'ANY',
        custom_criteria: ['Weekly lab attendance >= 75%']
      },
      form_schema: [
        { key: 'portfolio_url', label: 'Portfolio / Seller Audit Link', type: 'url', required: false },
        { key: 'availability', label: 'Weekly Availability (Hours)', type: 'text', required: true }
      ],
      is_active: 1,
      is_archived: 0,
      created_at: now,
      updated_at: now
    },
    {
      id: 2,
      employer_id: 1,
      course_id: 19,
      title: 'IT & Office Automation Coordinator',
      company: 'GrapeCommerce Solutions & Global Partners',
      location: 'Campus / Hybrid Worldwide',
      work_mode: 'HYBRID',
      job_type: 'Full-Time / Hybrid',
      salary_pkr: 'Rs. 35,000 – 55,000 / mo',
      description: 'Handle daily Excel inventory ledgers, Word correspondence, invoice reporting & office network maintenance.',
      apply_url: '',
      deadline_at: null,
      eligibility: {
        required_course_ids: [19],
        required_skills: ['MS Excel', 'Office Automation', 'Data Entry'],
        certifications_required: [],
        education_level: 'Matric / Intermediate',
        min_experience_years: 0,
        languages: ['English', 'Urdu'],
        location_rule: 'Worldwide / Hybrid',
        work_mode: 'HYBRID',
        allowed_gender: 'ANY',
        custom_criteria: []
      },
      form_schema: [],
      is_active: 1,
      is_archived: 0,
      created_at: now,
      updated_at: now
    },
    {
      id: 3,
      employer_id: 2,
      course_id: 16,
      title: 'Junior Full-Stack Web Developer',
      company: 'TechValley Global (Remote)',
      location: 'Worldwide Remote',
      work_mode: 'REMOTE',
      job_type: 'Full-Time',
      salary_pkr: 'Rs. 60,000 – 110,000 / mo',
      description: 'Build responsive Tailwind interfaces, Node/Express REST APIs, and e-commerce storefront integrations.',
      apply_url: '',
      deadline_at: null,
      eligibility: {
        required_course_ids: [16],
        required_skills: ['HTML/CSS', 'JavaScript', 'Node.js / REST API'],
        certifications_required: [],
        education_level: 'ICS / BSCS / Diploma',
        min_experience_years: 0,
        languages: ['English', 'Urdu'],
        location_rule: 'Worldwide / Remote',
        work_mode: 'REMOTE',
        allowed_gender: 'ANY',
        custom_criteria: ['Live portfolio project submitted']
      },
      form_schema: [
        { key: 'github_url', label: 'GitHub / Portfolio Link', type: 'url', required: true }
      ],
      is_active: 1,
      is_archived: 0,
      created_at: now,
      updated_at: now
    },
    {
      id: 4,
      employer_id: 1,
      course_id: 3,
      title: 'Shopify Theme & Product Optimization Specialist',
      company: 'D2C Brands Collective',
      location: 'Worldwide Remote',
      work_mode: 'REMOTE',
      job_type: 'Contract / Project-Based',
      salary_pkr: 'Rs. 50,000 – 95,000 / mo',
      description: 'Customize Shopify Dawn themes, configure conversion apps, and optimize product pages for international D2C stores.',
      apply_url: '',
      deadline_at: null,
      eligibility: {
        required_course_ids: [3],
        required_skills: ['Shopify', 'Theme Liquid', 'Conversion Apps'],
        certifications_required: [],
        education_level: 'Any',
        min_experience_years: 0,
        languages: ['English', 'Urdu'],
        location_rule: 'Worldwide / Remote',
        work_mode: 'REMOTE',
        allowed_gender: 'ANY',
        custom_criteria: []
      },
      form_schema: [],
      is_active: 1,
      is_archived: 0,
      created_at: now,
      updated_at: now
    }
  ];

  const job_applications = [];
  const job_interviews = [];

  const support_tickets = [
    {
      id: 1,
      ticket_code: 'TKT-1001',
      user_id: 4,
      user_role: 'STUDENT',
      category: 'BATCH_SCHEDULE',
      subject: 'Requesting Online Night Lab Recording Access',
      priority: 'NORMAL',
      status: 'OPEN',
      messages: [
        {
          id: 1,
          sender_id: 4,
          sender_name: 'Muhammad Bilal',
          sender_role: 'STUDENT',
          body: 'Assalam-o-Alaikum, please confirm if Module 01 notes PDF is ready for download in Student Portal.',
          created_at: now
        }
      ],
      created_at: now,
      updated_at: now
    }
  ];

  const notifications = [
    {
      id: 1,
      user_id: 4,
      notif_type: 'PERFORMANCE',
      title: 'Great Progress in C.I.T & Amazon Batches',
      message: 'Your Module 2 Excel Payroll assignment was graded 92%. Keep maintaining 90%+ lab attendance to unlock priority internships.',
      requires_action: 0,
      is_read: 0,
      created_by: 1,
      created_at: now
    },
    {
      id: 2,
      user_id: 3,
      notif_type: 'INFO_REQUIRED',
      title: 'Monthly Referral Milestone Check-In (3/4 Admissions)',
      message: 'You are 1 verified admission away from completing your Starter Target this month. Reply via Support Ticket if you need campus flyers or inquiry assistance.',
      requires_action: 1,
      is_read: 0,
      created_by: 1,
      created_at: now
    }
  ];

  const password_resets = [];
  const newsletter_subscribers = [];
  const contact_inquiries = [];

  const site_config = {
    topbar_enabled: true,
    topbar_bg_color: '#14213D',
    topbar_text_color: '#FFFFFF',
    topbar_address: 'Worldwide Online & Campus Programs',
    topbar_phone_primary: '03309996272 – M Awais',
    topbar_phone_secondary: '03048094651 – Rana Shawal',
    topbar_email: 'admissions@thegrapesinstitute.pk',
    topbar_schedule_text: 'Online: Day & Night • Physical: Day & Evening',
    topbar_notice_text: '',
    topbar_notice_url: '../admissions-registration/AdmissionsRegistration.html',
    brand_title: 'The Grapes Institute',
    brand_subtitle: 'Global IT & E-Commerce Academy',
    logo_url: '',
    hero_badge: 'Worldwide Online & Campus IT Training',
    hero_title: 'Build Real Digital, E-Commerce & Software Skills',
    hero_subtitle: 'Train in Amazon, Shopify, Web Development, Python, SEO, and IT Foundations with flexible Online (Day/Night) and Physical (Day/Evening) batches open worldwide. Verified Student & Agent Static IDs issued upon admission approval.',
    hero_primary_cta: 'Start Admission Application',
    hero_secondary_cta: 'Browse 20 Courses',
    hero_caption: 'Admin-verified international & local admissions with permanent static IDs',
    admissions_badge_text: 'Admissions Open',
    online_mode_title: 'Online Classes',
    online_mode_desc: 'Day & Night live interactive batches worldwide',
    physical_mode_title: 'Physical Campus',
    physical_mode_desc: 'Day & Evening in-person practical lab sessions',
    catalogue_title: 'Course & Program Catalogue',
    catalogue_subtitle: 'All institute programs with flexible Admin-configured pricing tiers—select any course to compare features & benefits.',
    footer_about_text: 'The Grapes Institute of IT & E-Commerce. Practical digital & software skills for global careers.',
    footer_copyright_text: '© 2026 The Grapes Institute of IT & E-Commerce',
    seo_meta_title: 'The Grapes Institute of IT & E-Commerce — Global Online & Campus Training',
    seo_meta_description: 'Train in Amazon, Shopify, Web Development, Python, SEO & IT Foundations worldwide. Flexible Online Day/Night and Physical Day/Evening batches.',
    seo_meta_keywords: 'The Grapes Institute, Global IT institute, Amazon FBA training, Shopify course, Web Development, CIT course',
    seo_og_image: '',
    seo_robots: 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1',
    seo_canonical_base: '',
    custom_css: '',
    custom_head_meta: '',
    social_youtube: 'https://www.youtube.com/@TheGrapesInstitute',
    social_youtube_video: '',
    social_facebook: 'https://www.facebook.com/TheGrapesInstitute',
    social_instagram: 'https://www.instagram.com/thegrapesinstitute',
    social_tiktok: '',
    social_linkedin: '',
    social_x: '',
    admission_help_desk: {
      enabled: true,
      title: 'Need Help with Admission?',
      subtitle: 'Contact our global admissions support desk:',
      items: [
        { id: 'help-1', label: 'M Awais — Admissions Advisor', value: '+92 330 9996272', note: 'WhatsApp & Calls' },
        { id: 'help-2', label: 'Rana Shawal — Academic Support', value: '+92 304 8094651', note: 'Student Help Desk' }
      ]
    },
    ad_placements: {
      header: { enabled: false, label: 'Sponsored Announcement', slot_id: '', link_url: '', banner_text: 'Admissions Open for Upcoming Online & Campus Batches' },
      infeed: { enabled: false, label: 'Featured Institute Offer', slot_id: '', link_url: '../admissions-registration/AdmissionsRegistration.html', banner_text: 'Ask about Merit Fee Concessions & Student Referral Credits' },
      footer: { enabled: false, label: 'Partner Highlight', slot_id: '', link_url: '', banner_text: 'Career-Ready IT & E-Commerce Training Worldwide' }
    },
    portal_navigation: {
      student_tabs: [
        { key: 'overview', label: 'Overview', label_ur: 'جائزہ', enabled: true },
        { key: 'learning', label: 'Courses & Notes', label_ur: 'کورسز اور نوٹس', enabled: true },
        { key: 'lectures', label: 'Lectures & Media', label_ur: 'لیکچرز اور میڈیا', enabled: true },
        { key: 'services', label: 'Credit Services', label_ur: 'کریڈٹ سروسز', enabled: true },
        { key: 'upcoming', label: 'Upcoming Batches', label_ur: 'آنے والے بیچز', enabled: true },
        { key: 'jobs', label: 'Course Jobs', label_ur: 'ملازمت کے مواقع', enabled: true },
        { key: 'certificates', label: 'Certificates', label_ur: 'اسناد / سرٹیفکیٹس', enabled: true },
        { key: 'referrals', label: 'Credits, Hourly & Share', label_ur: 'کریڈٹس، فی گھنٹہ اور شیئرنگ', enabled: true },
        { key: 'finance', label: 'Payments & Ledger', label_ur: 'ادائیگیاں اور لیجر', enabled: true },
        { key: 'live_chat', label: 'Live Chat Support', label_ur: 'لائیو چیٹ سپورٹ', enabled: true },
        { key: 'tickets', label: 'Support Tickets', label_ur: 'سپورٹ ٹکٹس', enabled: true },
        { key: 'profile', label: 'Profile & Settings', label_ur: 'پروفائل اور سیٹنگز', enabled: true }
      ],
      agent_tabs: [
        { key: 'overview', label: 'Target & Network', label_ur: 'ہدف اور ریفرل نیٹ ورک', enabled: true },
        { key: 'commissions', label: 'Course Commissions', label_ur: 'کورس کمیشن ریٹس', enabled: true },
        { key: 'banking', label: 'Banking & Payouts', label_ur: 'بینکنگ اور ادائیگیاں', enabled: true },
        { key: 'profile', label: 'Professional Profile', label_ur: 'پروفیشنل پروفائل', enabled: true },
        { key: 'updates', label: 'Offers, News & Policies', label_ur: 'آفرز، خبریں اور پالیسیاں', enabled: true },
        { key: 'live_chat', label: 'Live Chat Support', label_ur: 'لائیو چیٹ سپورٹ', enabled: true },
        { key: 'tickets', label: 'Support Tickets', label_ur: 'سپورٹ ٹکٹس', enabled: true }
      ]
    }
  };

  const integrations = {
    site_kit_connected: true,
    ga4_measurement_id: '',
    ga4_enabled: false,
    gtm_container_id: '',
    gtm_enabled: false,
    google_site_verification: (process.env.GOOGLE_SITE_VERIFICATION || '').trim(),
    adsense_publisher_id: (process.env.ADSENSE_PUBLISHER_ID || '').trim(),
    adsense_auto_ads: false,
    adsense_infeed_enabled: false,
    adsense_footer_enabled: false,
    bing_site_verification: (process.env.BING_SITE_VERIFICATION || '').trim(),
    indexnow_key: '',
    meta_pixel_id: '',
    google_business_place_id: '',
    google_business_hours: 'Mon-Sat 09:00-21:00',
    whatsapp_number: '923309996272',
    whatsapp_enabled: true,
    whatsapp_support_available: true,
    whatsapp_business_hours: 'Mon–Sat • 09:00 AM – 09:00 PM PKT',
    whatsapp_welcome_message: 'Assalam-o-Alaikum! Welcome to The Grapes Institute Support Desk. How can our admissions or technical advisor assist you?',
    whatsapp_default_message: 'Assalam-o-Alaikum! I would like support regarding The Grapes Institute admissions / courses.'
  };

  // --- Master Prompt Pack Extension Collections ---
  const todayDate = now.slice(0, 10);
  const nextWeekDate = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);

  const attendance_records = [
    {
      id: 1,
      course_id: 19,
      student_id: 4,
      batch_label: 'Physical Day • Batch 09',
      session_date: todayDate,
      status: 'PRESENT',
      marked_by: 2,
      note: 'Completed lab exercise on schedule.',
      created_at: now
    },
    {
      id: 2,
      course_id: 1,
      student_id: 4,
      batch_label: 'Online Night • Batch 04',
      session_date: todayDate,
      status: 'PRESENT',
      marked_by: 1,
      note: 'Live Zoom attendance verified.',
      created_at: now
    }
  ];

  const leave_requests = [
    {
      id: 1,
      student_id: 4,
      course_id: 19,
      from_date: nextWeekDate,
      to_date: nextWeekDate,
      reason: 'University midterm examination overlap.',
      status: 'PENDING',
      reviewed_by: null,
      review_note: '',
      created_at: now
    }
  ];

  const quizzes = [
    {
      id: 1,
      course_id: 1,
      title: 'Amazon FBA Product Research & Helium 10 Check',
      duration_mins: 15,
      pass_pct: 60,
      max_attempts: 3,
      questions: [
        {
          q: 'Which metric helps verify consistent demand without heavy seasonal drops?',
          options: ['12-month sales trend stability', 'Logo color contrast', 'Random seller count', 'Storefront font size'],
          correct_idx: 0
        },
        {
          q: 'What is the primary purpose of Seller Central Inventory Performance Index (IPI)?',
          options: ['Measure storage utilization & sell-through efficiency', 'Create brand trademarks', 'Change bank IBAN automatically', 'Set WhatsApp notifications'],
          correct_idx: 0
        }
      ],
      created_by: 1,
      is_active: 1,
      created_at: now
    },
    {
      id: 2,
      course_id: 19,
      title: 'C.I.T Office Automation & Formulas Quiz 01',
      duration_mins: 15,
      pass_pct: 60,
      max_attempts: 3,
      questions: [
        {
          q: 'Which Excel function dynamically looks up a value across columns and rows cleanly?',
          options: ['XLOOKUP', 'SUMONLY', 'PAGELAYOUT', 'BOLDTEXT'],
          correct_idx: 0
        },
        {
          q: 'Which shortcut immediately creates a backup save or saves active document edits?',
          options: ['Ctrl + S', 'Ctrl + Q', 'Alt + Tab', 'Shift + Del'],
          correct_idx: 0
        }
      ],
      created_by: 2,
      is_active: 1,
      created_at: now
    }
  ];

  const quiz_attempts = [];

  const weekly_fee_schedules = [
    {
      id: 1,
      enrollment_id: 1,
      student_id: 4,
      course_id: 19,
      total_fee_pkr: 16000,
      paid_pkr: 16000,
      weekly_installment_pkr: 1600,
      weeks_total: 10,
      weeks_paid: 10,
      prepaid_weeks: 10,
      billing_hold: false,
      outstanding_pkr: 0,
      grace_period_days: 3,
      partial_collection_enabled: true,
      last_billed_period_key: 'ENR-1-ADV-FULL',
      next_due_date: nextWeekDate,
      low_balance_alert: false,
      frozen_on_pause: false,
      status: 'PAID_IN_FULL',
      updated_at: now
    },
    {
      id: 2,
      enrollment_id: 2,
      student_id: 4,
      course_id: 1,
      total_fee_pkr: 18000,
      paid_pkr: 7200,
      weekly_installment_pkr: 1800,
      weeks_total: 10,
      weeks_paid: 4,
      prepaid_weeks: 2,
      billing_hold: false,
      outstanding_pkr: 0,
      grace_period_days: 3,
      partial_collection_enabled: true,
      last_billed_period_key: 'ENR-2-W4',
      next_due_date: nextWeekDate,
      low_balance_alert: false,
      frozen_on_pause: false,
      status: 'ACTIVE',
      updated_at: now
    }
  ];

  const commission_vesting_entries = [
    {
      id: 1,
      agent_id: 3,
      student_id: 4,
      amount_credits: 150,
      amount_pkr: 1500,
      status: 'WITHDRAWABLE',
      release_date: now.slice(0, 10),
      reason: 'Verified student first-month fee & admission vesting completed.',
      created_at: now
    },
    {
      id: 2,
      agent_id: 3,
      student_id: 5,
      amount_credits: 50,
      amount_pkr: 500,
      status: 'PENDING_UNVESTED',
      release_date: nextWeekDate,
      reason: 'Pending final identity & fee clearing window.',
      created_at: now
    }
  ];

  const seminars_events = [
    {
      id: 1,
      title: 'Grand E-Commerce, AI Freelancing & Career Launch Seminar',
      title_ur: 'عظیم ای کامرس، اے آئی فری لانسنگ اور کیریئر سیمینار',
      date_time: '2026-12-27 11:00 AM PKT',
      venue: 'The Grapes Institute Main Auditorium, Mian Channu + Live Zoom',
      mode: 'HYBRID',
      seat_limit: 120,
      male_female_note: 'Separate seating & dedicated Q&A sections arranged for male and female attendees.',
      speaker: 'M Awais & Rana Shawal',
      is_active: 1,
      created_at: now
    }
  ];

  const seminar_registrations = [
    {
      id: 1,
      seminar_id: 1,
      full_name: 'Muhammad Bilal',
      phone: '03124567890',
      email: 'student@thegrapesinstitute.pk',
      attendance_mode: 'PHYSICAL',
      gender_section: 'Male',
      pass_code: 'SEM-1001',
      checked_in: false,
      checked_in_at: null,
      created_at: now
    }
  ];

  const scholarship_applications = [];

  const marketing_leads = [
    {
      id: 1,
      full_name: 'Hamza Raza',
      phone: '03216549870',
      email: 'hamza.lead@example.pk',
      interested_course: 'AMAZON',
      utm_source: 'facebook',
      utm_campaign: 'mian-channu-dec-batch',
      stage: 'NEW',
      assigned_to: 'Admissions Desk',
      notes: 'Requested evening physical batch schedule.',
      created_at: now
    }
  ];

  const institutional_partners = [
    {
      id: 1,
      name: 'Khanewal Bright Future Academy',
      city: 'Khanewal',
      contact_name: 'Prof. Tariq Javed',
      phone: '03007778899',
      promo_code: 'KBFA-EDU10',
      discount_pct: 10,
      commission_pct: 8,
      is_gov_teacher: false,
      gov_permission_confirmed: false,
      awareness_only_mode: false,
      status: 'ACTIVE',
      admissions_count: 2,
      created_at: now
    }
  ];

  const grievances_appeals = [];

  const policy_registry = [
    {
      id: 1,
      code: 'POL-01',
      title: 'Admissions, Identity Verification & Safeguarding Policy',
      title_ur: 'داخلہ، شناختی تصدیق اور تحفظ کی پالیسی',
      version: '2.1',
      effective_date: '2026-12-01',
      audience: 'Applicants, Students & Guardians',
      summary: 'Authentic CNIC/Bay-Form verification, zero duplicate registrations, and guardian notification rights for minors.',
      body: 'Every student and agent must verify identity via authentic CNIC or Bay-Form documents prior to Static ID issuance (TGI-STU-XXXX / TGI-AGT-XXXX). Minor learners require valid parent/guardian contact details. Fake or duplicate identity submissions are rejected and logged.',
      is_published: true
    },
    {
      id: 2,
      code: 'POL-02',
      title: 'Prepaid Tuition Wallet, Weekly Billing & Freeze Rules',
      title_ur: 'پری پیڈ ٹیوشن والٹ اور ہفتہ وار بلنگ پالیسی',
      version: '2.0',
      effective_date: '2026-12-01',
      audience: 'Students & Finance Desk',
      summary: 'Weekly installment billing from verified prepaid PKR deposits, low-balance alerts, and freeze during approved pause/leave.',
      body: 'Students may pay course fees via full package payment or verified prepaid weekly wallet installments. Weekly deductions halt automatically while an enrollment is on approved pause or excused leave.',
      is_published: true
    },
    {
      id: 3,
      code: 'POL-03',
      title: 'Withdrawable Rewards vs Non-Cash Service Credits Policy',
      title_ur: 'قابلِ نکلوائی انعامات بمقابلہ سروس کریڈٹس پالیسی',
      version: '2.0',
      effective_date: '2026-12-01',
      audience: 'Students, Agents & Admin',
      summary: 'Clear separation between cash-withdrawable referral rewards and non-cash goodwill/promotional service credits.',
      body: 'Promotional signup bonuses and admin goodwill credits are issued as non-cash Service Credits usable strictly for resume fees, hourly lab access, or institute charges. Only verified cash/commission earnings meeting minimum thresholds may be withdrawn in PKR.',
      is_published: true
    },
    {
      id: 4,
      code: 'POL-04',
      title: 'Agent Commission Vesting, Payout Holds & Anti-Fraud Policy',
      title_ur: 'ایجنٹ کمیشن ویسٹنگ اور اینٹی فراڈ پالیسی',
      version: '2.1',
      effective_date: '2026-12-01',
      audience: 'Agents & Admissions Advisors',
      summary: 'Commission vesting workflow, prohibition of self-referrals/duplicate contacts, and formal appealable risk holds.',
      body: 'Admission commissions enter Pending Unvested until identity verification and first-month fee settlement clear. Self-referrals or shared phone/email/CNIC loops trigger automated risk flags and temporary payout holds pending Admin review.',
      is_published: true
    },
    {
      id: 5,
      code: 'POL-05',
      title: 'Institutional Partner & Government-Teacher Compliance Policy',
      title_ur: 'ادارہ جاتی شراکت دار اور سرکاری اساتذہ تعمیل پالیسی',
      version: '2.0',
      effective_date: '2026-12-01',
      audience: 'Schools, Colleges & Educators',
      summary: 'Ethical educator promo codes with strict legal compliance gating for government-employed teachers.',
      body: 'Educators and partner academies may share student discount promo codes. Government-employed teachers cannot receive paid monetary commissions unless formal departmental permission is confirmed; otherwise they operate in unpaid Student-Discount Awareness Mode.',
      is_published: true
    },
    {
      id: 6,
      code: 'POL-06',
      title: 'Attendance, Punctuality & Excused Leave Standard',
      title_ur: 'حاضری، وقت کی پابندی اور رخصت کا معیار',
      version: '1.8',
      effective_date: '2026-12-01',
      audience: 'Students & Faculty',
      summary: 'Minimum 75% attendance target across Online and Physical labs with documented leave request approvals.',
      body: 'Instructors mark daily Present, Late, Absent, or Excused Leave status. Students should submit advance leave requests via the Student Portal. Approved leave protects academic standing and eligibility for certificates.',
      is_published: true
    },
    {
      id: 7,
      code: 'POL-07',
      title: 'Student Conduct, Complaints, Grievances & Appeals',
      title_ur: 'طلبہ کا نظم و ضبط، شکایات اور اپیل پالیسی',
      version: '2.0',
      effective_date: '2026-12-01',
      audience: 'All Portal Users',
      summary: 'Structured confidential grievance filing, SLA review, non-retaliation guarantee, and transparent appeal outcomes.',
      body: 'Any student, agent, or instructor may lodge a formal fee, attendance, conduct, safeguarding, or commission grievance from their portal. Every ticket receives an immutable audit record and Principal review.',
      is_published: true
    },
    {
      id: 8,
      code: 'POL-08',
      title: 'Online Learning, Live Classes, Recordings & Acceptable Use',
      title_ur: 'آن لائن کلاسز، ریکارڈنگز اور مناسب استعمال کی پالیسی',
      version: '1.9',
      effective_date: '2026-12-01',
      audience: 'Online & Hybrid Students',
      summary: 'Respectful classroom conduct, anti-piracy protection on recorded lectures, and authorized lab usage.',
      body: 'Recorded lectures and lab notes are licensed solely for enrolled students. Unauthorized redistribution, screen-scraping, or sharing credentials violates institute acceptable use rules and risks account suspension.',
      is_published: true
    },
    {
      id: 9,
      code: 'POL-09',
      title: 'Assessment, Online Quizzes, Certificates & Verification',
      title_ur: 'امتحانات، آن لائن کوئز اور سرٹیفکیٹ کی تصدیق پالیسی',
      version: '2.0',
      effective_date: '2026-12-01',
      audience: 'Students, Faculty & Employers',
      summary: 'Integrity rules for practical assignments, auto-graded quizzes, and public CERT-TGI verification.',
      body: 'Certificates are awarded upon passing practical assignments and course quizzes. Every certificate carries a unique verifiable CERT-TGI code checkable publicly by employers.',
      is_published: true
    },
    {
      id: 10,
      code: 'POL-10',
      title: 'Scholarships, Merit Discounts & Financial Assistance',
      title_ur: 'اسکالرشپس، میرٹ ڈسکاؤنٹ اور مالی معاونت پالیسی',
      version: '2.0',
      effective_date: '2026-12-01',
      audience: 'Prospective & Current Students',
      summary: 'Need-based and merit-based fee concessions reviewed transparently by Institute Administration.',
      body: 'Deserving learners facing financial hardship may apply for partial scholarships or installment concessions via the Public Scholarship Form. Approved concessions are documented transparently in the financial ledger.',
      is_published: true
    }
  ];

  const policy_acceptances = [];
  const risk_flags = [];

  // Teacher Account Health, Performance & Suspension Appeals (STRICTLY ZERO FAKE/DEMO DATA)
  const teacher_performance_settings = {
    min_teacher_rating: 3.5,
    min_health_score: 70,
    min_lecture_feedback_score: 3.5,
    max_negative_feedback_pct: 30,
    min_lecture_completion_pct: 60,
    warning_threshold: 70,
    warnings_before_suspension: 3,
    warning_expiry_days: 90,
    suspension_duration_days: 14,
    review_period_days: 30,
    min_feedback_for_penalty: 3,
    insufficient_data_policy: 'NEUTRAL_EXCLUDE',
    weight_lecture_satisfaction: 35,
    weight_teacher_rating: 25,
    weight_teaching_performance: 20,
    weight_lecture_completion: 10,
    weight_admin_compliance: 10,
    band_excellent: 90,
    band_good: 80,
    band_average: 70,
    band_needs_improvement: 50,
    rules_enabled: {
      min_rating: true,
      min_health_score: true,
      min_lecture_feedback: true,
      max_negative_pct: true,
      min_lecture_completion: true,
      progressive_auto_warning: true,
      progressive_auto_suspension: true
    },
    max_appeal_file_mb: 10,
    allow_appeal_resubmit: true,
    allow_new_appeal_after_reject: true,
    email_notifications_enabled: true,
    per_teacher_overrides: {},
    updated_at: now
  };
  const teacher_performance = [];
  const teacher_feedback = [];
  const teacher_health_history = [];
  const teacher_warnings = [];
  const teacher_suspensions = [];
  const teacher_improvement_plans = [];
  const teacher_status_history = [];
  const teacher_audit_logs = [];
  const teacher_appeals = [];
  const teacher_appeal_attachments = [];
  const teacher_appeal_comments = [];
  const teacher_appeal_history = [];
  const teacher_appeal_reviews = [];

  // --- Services Catalog, Automated Billing, Live Chat, Bilingual Chatbot & Activity Collections ---
  const services_catalog = [
    {
      id: 1,
      service_code: 'SVC-LAB-DAILY',
      name: 'Dedicated Campus Lab Workstation Pass',
      name_ur: 'وقف شدہ کمپیوٹر لیب پاس (روزانہ)',
      category: 'LAB_ACCESS',
      description: 'Daily high-speed computer workstation, Helium 10 / Shopify tool access, and mentor check-in.',
      description_ur: 'روزانہ کمپیوٹر لیب، پریکٹیکل ٹولز اور مینٹر رہنمائی کی سہولت۔',
      billing_cycle: 'DAILY',
      credit_cost: 10,
      price_pkr: 100,
      trial_days: 0,
      grace_period_days: 1,
      partial_collection_enabled: false,
      suspension_policy: 'SUSPEND_ON_DUE',
      min_balance_required: 10,
      auto_renew_default: true,
      is_active: 1,
      created_at: now,
      updated_at: now
    },
    {
      id: 2,
      service_code: 'SVC-MENTOR-WEEKLY',
      name: 'Weekly 1-on-1 Mentor Audit & Tools Suite',
      name_ur: 'ہفتہ وار مینٹر آڈٹ اور ٹولز پیکج',
      category: 'MENTORSHIP',
      description: 'Weekly private store/code review session plus shared pro marketplace research tools.',
      description_ur: 'ہفتہ وار 1-آن-1 مینٹر آڈٹ اور پریمیم ریسرچ ٹولز تک رسائی۔',
      billing_cycle: 'WEEKLY',
      credit_cost: 50,
      price_pkr: 500,
      trial_days: 0,
      grace_period_days: 2,
      partial_collection_enabled: true,
      suspension_policy: 'SUSPEND_ON_DUE',
      min_balance_required: 50,
      auto_renew_default: true,
      is_active: 1,
      created_at: now,
      updated_at: now
    },
    {
      id: 3,
      service_code: 'SVC-CLOUD-MONTHLY',
      name: 'Monthly Cloud Sandbox & Seller Tools Pack',
      name_ur: 'ماہانہ کلاؤڈ سینڈ باکس اور سیلر ٹولز پیکج',
      category: 'CLOUD_TOOLS',
      description: 'Monthly hosting sandbox, Amazon/Shopify analytics suite, and priority technical support.',
      description_ur: 'ماہانہ کلاؤڈ سرور سینڈ باکس، ای کامرس ٹولز اور ترجیحی سپورٹ۔',
      billing_cycle: 'MONTHLY',
      credit_cost: 200,
      price_pkr: 2000,
      trial_days: 0,
      grace_period_days: 3,
      partial_collection_enabled: true,
      suspension_policy: 'SUSPEND_ON_DUE',
      min_balance_required: 200,
      auto_renew_default: true,
      is_active: 1,
      created_at: now,
      updated_at: now
    },
    {
      id: 4,
      service_code: 'SVC-CV-ONETIME',
      name: 'Verified Freelance Profile & Resume Setup',
      name_ur: 'فری لانس پروفائل اور سی وی سیٹ اپ (ایک بار)',
      category: 'CAREER_SERVICE',
      description: 'One-time Upwork/Fiverr portfolio review, resume formatting, and LinkedIn headline audit.',
      description_ur: 'اپ ورک/فائیور پروفائل سیٹ اپ، سی وی ریویو اور لنکڈان آڈٹ۔',
      billing_cycle: 'ONE_TIME',
      credit_cost: 30,
      price_pkr: 300,
      trial_days: 0,
      grace_period_days: 0,
      partial_collection_enabled: false,
      suspension_policy: 'IMMEDIATE_CANCEL',
      min_balance_required: 30,
      auto_renew_default: false,
      is_active: 1,
      created_at: now,
      updated_at: now
    }
  ];

  const service_subscriptions = [];
  const service_billing_transactions = [];
  const wallet_ledger = [
    {
      id: 1,
      ledger_code: 'LED-1001',
      user_id: 4,
      account_bucket: 'COURSE_PREPAID',
      direction: 'CREDIT',
      amount_pkr: 4000,
      credits_delta: 0,
      balance_after_pkr: 4000,
      balance_after_credits: 150,
      category: 'COURSE_PREPAID_BALANCE',
      reference_key: 'SEED-PREPAID-4',
      note: 'Verified prepaid tuition reserve available for weekly installments.',
      created_at: now
    }
  ];
  const outstanding_obligations = [];
  const billing_job_runs = [];
  const chat_conversations = [];
  const chat_messages = [];
  const system_activity_logs = [
    {
      id: 1,
      actor_id: 1,
      actor_name: 'M Awais (Principal Admin)',
      actor_role: 'ADMIN',
      event_type: 'SYSTEM_UPGRADE_READY',
      summary: 'Real-time updates, 2-week advance course billing, automated credit services, and live chat desk initialized.',
      metadata: {},
      created_at: now
    }
  ];

  const chatbot_faqs = [
    {
      id: 1,
      topic_key: 'registration',
      keywords: ['register', 'registration', 'admission', 'apply', 'cnic', 'bay-form', 'enroll form', 'داخلہ', 'رجسٹریشن', 'فارم'],
      question_en: 'How do I apply for admission and registration?',
      question_ur: 'میں داخلے اور رجسٹریشن کے لیے کیسے اپلائی کروں؟',
      answer_en: 'Open Admissions & Registration, fill in your personal & guardian details, select Student or Agent role, upload your authentic CNIC or Bay-Form plus passport photo, and submit for Admin approval to receive your permanent Static ID.',
      answer_ur: 'داخلہ اور رجسٹریشن صفحہ کھولیں، اپنی اور سرپرست کی تفصیلات درج کریں، اسٹوڈنٹ یا ایجنٹ منتخب کریں، اصل شناختی کارڈ یا ب فارم اور تصویر اپ لوڈ کریں اور ایڈمن کی منظوری کے بعد اپنا مستقل اسٹیٹک آئی ڈی حاصل کریں۔',
      action_label_en: 'Open Admissions Form',
      action_label_ur: 'داخلہ فارم کھولیں',
      action_url: '/admissions-registration/AdmissionsRegistration.html',
      is_active: 1
    },
    {
      id: 2,
      topic_key: 'login',
      keywords: ['login', 'sign in', 'password', 'otp', '2fa', 'static id', 'forgot', 'لاگ ان', 'پاس ورڈ', 'او ٹی پی'],
      question_en: 'How do I log in or verify my password / 2FA?',
      question_ur: 'میں لاگ ان کیسے کروں یا پاس ورڈ / 2FA کی تصدیق کیسے کروں؟',
      answer_en: 'Use your registered Email or Static ID (e.g., TGI-STU-1042 / TGI-AGT-0419) on the Sign-In page. First-time approved users can claim their password once, and optional 2FA OTP protects Email, SMS, or WhatsApp logins.',
      answer_ur: 'سائن ان صفحے پر اپنا رجسٹرڈ ای میل یا اسٹیٹک آئی ڈی استعمال کریں۔ پہلی بار منظور شدہ صارفین ایک بار اپنا پاس ورڈ سیٹ کر سکتے ہیں اور 2FA OTP سیکیورٹی فعال کر سکتے ہیں۔',
      action_label_en: 'Go to Sign In',
      action_label_ur: 'سائن ان پر جائیں',
      action_url: '/login/Login.html',
      is_active: 1
    },
    {
      id: 3,
      topic_key: 'courses',
      keywords: ['course', 'courses', 'amazon', 'shopify', 'web', 'cit', 'python', 'seo', 'syllabus', 'کورس', 'کورسز', 'ایمازون'],
      question_en: 'What courses and batch timings are offered?',
      question_ur: 'کون سے کورسز اور بیچ کے اوقات دستیاب ہیں؟',
      answer_en: 'We offer 20 practical courses across E-Commerce (Amazon, Shopify, eBay, TikTok Shop, Daraz, Walmart), Digital Skills (SEO, Video Editing, Graphics, Freelancing, Digital Marketing), Programming (Python, C/C++, Web Dev), and IT Foundations (C.I.T, O.M.C, Windows Server, Data Entry) in Online Day/Night & Physical Day/Evening shifts.',
      answer_ur: 'ادارے میں ای کامرس، ڈیجیٹل سکلز، پروگرامنگ اور آئی ٹی کے 20 پریکٹیکل کورسز آن لائن (دن/رات) اور فزیکل (دن/شام) بیچز میں کروائے جاتے ہیں۔',
      action_label_en: 'Browse All 20 Courses',
      action_label_ur: 'تمام 20 کورسز دیکھیں',
      action_url: '/home/Home.html#courses',
      is_active: 1
    },
    {
      id: 4,
      topic_key: 'fees',
      keywords: ['fee', 'fees', 'price', 'package', 'tier', 'pkr', 'cost', 'فیس', 'پیکج', 'قیمت'],
      question_en: 'How are course fees and packages structured?',
      question_ur: 'کورس کی فیس اور پیکجز کا نظام کیا ہے؟',
      answer_en: 'Every course offers three Admin-configured tiers: Foundation, Standard Lab (with verified QR certificate & job board access), and Pro Mentorship (with 1-on-1 audits). Full course details and Policy/Feature videos are visible before enrollment.',
      answer_ur: 'ہر کورس کے تین پیکجز ہیں: فاؤنڈیشن، اسٹینڈرڈ لیب (سرٹیفکیٹ اور جاب پورٹل سمیت) اور پرو مینٹرشپ۔ داخلے سے پہلے کورس کی فیچر اور پالیسی ویڈیو بھی دیکھی جا سکتی ہے۔',
      action_label_en: 'View Fee & Course Checkout',
      action_label_ur: 'فیس چیک آؤٹ دیکھیں',
      action_url: '/fee-checkout/FeeCheckout.html',
      is_active: 1
    },
    {
      id: 5,
      topic_key: 'weekly_payments',
      keywords: ['weekly', 'installment', 'two weeks', '2 weeks', 'advance', 'prepaid', 'deduction', 'ہفتہ وار', 'قسط', 'دو ہفتے'],
      question_en: 'How do two-week advance enrollment & weekly course payments work?',
      question_ur: 'دو ہفتوں کی ایڈوانس ادائیگی اور ہفتہ وار کورس فیس کیسے کام کرتی ہے؟',
      answer_en: 'At enrollment you pay your first 2 weeks in advance from your Course Wallet, unlocking instant enrollment and setting your next due date +14 days ahead. Starting Week 3, weekly installments deduct automatically from your prepaid wallet without double-charging.',
      answer_ur: 'داخلے کے وقت آپ اپنے کورس والٹ سے پہلے 2 ہفتوں کی فیس ایڈوانس ادا کرتے ہیں جس سے اگلی ادائیگی 14 دن بعد مقرر ہوتی ہے۔ تیسرے ہفتے سے ہفتہ وار قسط خودکار طریقے سے کٹتی ہے۔',
      action_label_en: 'Open Student Finance',
      action_label_ur: 'فنانس سیکشن کھولیں',
      action_url: '/student-dashboard/StudentDashboard.html#finance',
      is_active: 1
    },
    {
      id: 6,
      topic_key: 'deposit_instructions',
      keywords: ['deposit', 'topup', 'top-up', 'meezan', 'jazzcash', 'easypaisa', 'bank', 'tid', 'receipt', 'ڈپازٹ', 'بینک', 'ایزی پیسہ'],
      question_en: 'How do I deposit money or submit a payment receipt?',
      question_ur: 'رقم جمع کروانے اور رسید اپ لوڈ کرنے کا طریقہ کیا ہے؟',
      answer_en: 'Transfer your funds to our active Meezan Bank IBAN, JazzCash Merchant, or Easypaisa Official account listed in the portal Finance section, then submit the exact PKR amount, unique Transaction ID (TID), and receipt screenshot.',
      answer_ur: 'پورٹل کے فنانس سیکشن میں درج میزان بینک، جاز کیش یا ایزی پیسہ اکاؤنٹ میں رقم بھیجیں اور درست رقم، ٹرانزیکشن آئی ڈی اور رسید جمع کروائیں۔',
      action_label_en: 'Go to Deposit Desk',
      action_label_ur: 'ڈپازٹ سیکشن کھولیں',
      action_url: '/student-dashboard/StudentDashboard.html#finance',
      is_active: 1
    },
    {
      id: 7,
      topic_key: 'payment_approval',
      keywords: ['approve', 'approval', 'pending', 'verified', 'rejected', 'confirmation', 'منظوری', 'تصدیق'],
      question_en: 'How long does payment approval take and what happens after approval?',
      question_ur: 'ادائیگی کی منظوری میں کتنا وقت لگتا ہے اور منظوری کے بعد کیا ہوتا ہے؟',
      answer_en: 'Once Admin verifies your TID and slip, your wallet balance updates immediately in real time without refreshing the page, any held course/service obligations settle automatically, and you receive an instant notification.',
      answer_ur: 'ایڈمن کی جانب سے رسید کی تصدیق ہوتے ہی آپ کا والٹ بیلنس بغیر ریفریش کے فوراً اپ ڈیٹ ہو جاتا ہے، زیر التوا بل خودکار طریقے سے ادا ہو جاتے ہیں اور نوٹیفکیشن ملتا ہے۔',
      action_label_en: 'Check Transaction History',
      action_label_ur: 'لین دین کا ریکارڈ دیکھیں',
      action_url: '/student-dashboard/StudentDashboard.html#finance',
      is_active: 1
    },
    {
      id: 8,
      topic_key: 'wallet_balance',
      keywords: ['wallet', 'balance', 'withdrawable', 'credit balance', 'reserved', 'ledger', 'والٹ', 'بیلنس'],
      question_en: 'What is the difference between Prepaid Course Wallet, Credit Balance, and Withdrawable Balance?',
      question_ur: 'کورس والٹ، کریڈٹ بیلنس اور قابلِ نکلوائی بیلنس میں کیا فرق ہے؟',
      answer_en: 'Prepaid Course Wallet (PKR) covers course enrollments & weekly tuition only. Service & Credit Balance covers automated credit services & hourly tools. Withdrawable Balance covers verified referral/commission earnings eligible for PKR payout.',
      answer_ur: 'پری پیڈ کورس والٹ صرف کورس فیس اور ہفتہ وار اقساط کے لیے ہے، کریڈٹ بیلنس سروسز کے لیے ہے، جبکہ قابلِ نکلوائی بیلنس تصدیق شدہ کمیشن اور ریفرل کمائی ہے۔',
      action_label_en: 'View Wallet Breakdown',
      action_label_ur: 'والٹ تفصیلات دیکھیں',
      action_url: '/student-dashboard/StudentDashboard.html#finance',
      is_active: 1
    },
    {
      id: 9,
      topic_key: 'service_activation',
      keywords: ['service', 'services', 'activate', 'activation', 'subscription', 'lab pass', 'sandbox', 'سروس', 'سروسز', 'سبسکرپشن'],
      question_en: 'How do I activate automated Credit-Based Services?',
      question_ur: 'کریڈٹ پر مبنی سروسز کیسے فعال کی جاتی ہیں؟',
      answer_en: 'Open the Credit Services tab in your Student Dashboard, pick a Daily, Weekly, Monthly, or One-Time service, review the charge preview (credit cost, remaining balance, and next renewal date), and confirm activation in one click.',
      answer_ur: 'اسٹوڈنٹ ڈیش بورڈ میں کریڈٹ سروسز ٹیب کھولیں، مطلوبہ سروس منتخب کریں، چارجز اور تجدید کی تاریخ کا جائزہ لے کر فعال کریں۔',
      action_label_en: 'Browse Credit Services',
      action_label_ur: 'کریڈٹ سروسز دیکھیں',
      action_url: '/student-dashboard/StudentDashboard.html#services',
      is_active: 1
    },
    {
      id: 10,
      topic_key: 'credit_deductions',
      keywords: ['deduct', 'deduction', 'auto-renew', 'renewal', 'low balance', 'grace', 'کٹوتی', 'تجدید'],
      question_en: 'How do automated credit deductions and low-balance reminders work?',
      question_ur: 'خودکار کریڈٹ کٹوتی اور کم بیلنس کے الرٹ کیسے کام کرتے ہیں؟',
      answer_en: 'Active subscriptions renew automatically per their cycle using unique period billing keys so you are never charged twice for the same cycle. If credits are low, you receive one daily reminder and an immediate notification before suspension.',
      answer_ur: 'فعال سروسز اپنے شیڈول کے مطابق خودکار طریقے سے تجدید ہوتی ہیں اور ڈپلیکیٹ کٹوتی نہیں ہوتی۔ بیلنس کم ہونے پر روزانہ ایک یاددہانی نوٹیفکیشن بھیجا جاتا ہے۔',
      action_label_en: 'Manage Subscriptions',
      action_label_ur: 'سبسکرپشنز دیکھیں',
      action_url: '/student-dashboard/StudentDashboard.html#services',
      is_active: 1
    },
    {
      id: 11,
      topic_key: 'suspension',
      keywords: ['suspend', 'suspended', 'hold', 'risk hold', 'billing hold', 'warning', 'معطل', 'ہولڈ', 'وارننگ'],
      question_en: 'Why can an account or service be placed on hold or suspended?',
      question_ur: 'اکاؤنٹ یا سروس معطل یا ہولڈ کیوں ہو سکتی ہے؟',
      answer_en: 'Billing holds occur if scheduled course payments or service renewals lack sufficient funds after the grace period; approving a top-up restores access automatically. Policy/Health/Risk holds require Admin review or an Appeal.',
      answer_ur: 'بیلنس کم ہونے یا مقررہ وقت گزرنے پر بلنگ ہولڈ لگتا ہے جو ڈپازٹ منظور ہوتے ہی خود بخود ختم ہو جاتا ہے، جبکہ پالیسی یا رسک ہولڈ ایڈمن ریویو یا اپیل سے حل ہوتا ہے۔',
      action_label_en: 'Check Account Status',
      action_label_ur: 'اکاؤنٹ اسٹیٹس دیکھیں',
      action_url: '/student-dashboard/StudentDashboard.html',
      is_active: 1
    },
    {
      id: 12,
      topic_key: 'appeals',
      keywords: ['appeal', 'grievance', 'dispute', 'review', 'restore', 'reopen', 'اپیل', 'شکایت'],
      question_en: 'How do I submit an appeal or formal grievance?',
      question_ur: 'میں اپیل یا باقاعدہ شکایت کیسے جمع کروا سکتا ہوں؟',
      answer_en: 'Faculty members can file suspension appeals with supporting evidence in the Faculty Health Portal; Students and Agents can submit grievances or payout hold appeals from their Dashboard Support & Grievances section.',
      answer_ur: 'اساتذہ ہیلتھ پورٹل سے شواہد کے ساتھ اپیل جمع کر سکتے ہیں، جبکہ طلبہ اور ایجنٹس اپنے ڈیش بورڈ کے شکایات اور سپورٹ سیکشن سے اپیل دائر کر سکتے ہیں۔',
      action_label_en: 'View Policies & Appeals',
      action_label_ur: 'پالیسیاں اور اپیل دیکھیں',
      action_url: '/legal/PoliciesCentre.html',
      is_active: 1
    },
    {
      id: 13,
      topic_key: 'referrals',
      keywords: ['referral', 'share', 'invite', 'promo code', 'bonus', 'ریفرل', 'شیئر', 'بونس'],
      question_en: 'How does the Student & Community Referral program work?',
      question_ur: 'اسٹوڈنٹ ریفرل پروگرام کیسے کام کرتا ہے؟',
      answer_en: 'Verified users receive a personal referral code/link. When referred learners verify identity and settle fees, you earn referral credits and fee commission once vesting requirements clear (no self-referrals allowed).',
      answer_ur: 'تصدیق شدہ صارفین کو ذاتی ریفرل لنک ملتا ہے۔ نئے طالب علم کے داخلے اور فیس کی تصدیق پر آپ کو ریفرل کریڈٹس ملتے ہیں۔',
      action_label_en: 'Open Referral & Share Tab',
      action_label_ur: 'ریفرل سیکشن کھولیں',
      action_url: '/student-dashboard/StudentDashboard.html#referrals',
      is_active: 1
    },
    {
      id: 14,
      topic_key: 'agent_commission',
      keywords: ['agent', 'commission', 'vesting', 'target', 'salary', 'payout', 'withdraw', 'ایجنٹ', 'کمیشن', 'ہدف'],
      question_en: 'How do Agent targets, commission vesting, and withdrawals work?',
      question_ur: 'ایجنٹ کے اہداف، کمیشن ویسٹنگ اور رقم نکلوانے کا طریقہ کیا ہے؟',
      answer_en: 'Agents activate monthly Target Packages, track verified admissions live, and earn commission that moves from Pending Unvested to Withdrawable once student identity and first-month fee clear. Verified bank/IBAN payouts are approved by Admin.',
      answer_ur: 'ایجنٹس ماہانہ ٹارگٹ پیکج فعال کرتے ہیں اور منظور شدہ داخلوں پر کمیشن کماتے ہیں جو ویسٹنگ مکمل ہونے کے بعد قابلِ نکلوائی ہو جاتا ہے۔',
      action_label_en: 'Open Agent Dashboard',
      action_label_ur: 'ایجنٹ ڈیش بورڈ کھولیں',
      action_url: '/agent-dashboard/AgentDashboard.html',
      is_active: 1
    },
    {
      id: 15,
      topic_key: 'support',
      keywords: ['support', 'help', 'chat', 'whatsapp', 'ticket', 'contact', 'human', 'agent support', 'مدد', 'سپورٹ', 'چیٹ', 'واٹس ایپ'],
      question_en: 'How can I talk to human support via Live Chat, Ticket, or WhatsApp?',
      question_ur: 'میں لائیو چیٹ، ٹکٹ یا واٹس ایپ کے ذریعے سپورٹ ٹیم سے کیسے رابطہ کروں؟',
      answer_en: 'Click "Connect to Live Chat" right inside this widget (for logged-in users), create a formal Support Ticket with priority tracking, or tap WhatsApp Support to open an instant chat with our Mian Channu support desk.',
      answer_ur: 'لاگ ان صارفین اسی ونڈو سے لائیو چیٹ یا سپورٹ ٹکٹ شروع کر سکتے ہیں، یا واٹس ایپ بٹن کے ذریعے میاں چنوں سپورٹ ڈیسک سے فوری رابطہ کر سکتے ہیں۔',
      action_label_en: 'Open Contact & Help Desk',
      action_label_ur: 'ہیلپ ڈیسک کھولیں',
      action_url: '/resources-faq-contact/ResourcesFaqContact.html',
      is_active: 1
    }
  ];

  const schema_migrations = [
    { id: 1, version: '001_initial_schema', name: 'Initial 32-Table Schema', checksum: 'baseline-001', status: 'APPLIED', duration_ms: 0, applied_by: 1, applied_at: now },
    { id: 2, version: '002_realtime_billing_chat', name: 'Realtime Updates, Credit Billing & Live Chat', checksum: 'baseline-002', status: 'APPLIED', duration_ms: 0, applied_by: 1, applied_at: now }
  ];
  const backup_history = [];
  const backup_schedule = {
    enabled: false,
    frequency: 'DAILY',
    include_db: true,
    include_files: true,
    retention_count: 10,
    max_storage_mb: 500,
    last_run_at: null,
    next_run_at: null
  };
  const system_update_logs = [];
  const maintenance_mode = {
    enabled: false,
    message: 'Scheduled system update in progress. Portal services will resume momentarily.',
    started_at: null,
    enabled_by: null
  };
  const api_config = {
    global_enabled: true,
    active_version: 'v1',
    default_rate_limit_per_min: 120,
    allow_public_registration: true,
    require_api_key_for_mobile: true,
    maintenance_message: ''
  };
  const api_keys = [];
  const api_usage_logs = [];
  const refresh_tokens = [];
  const user_devices = [];
  const email_settings = {
    provider: 'NONE',
    smtp_host: '',
    smtp_port: 587,
    encryption: 'STARTTLS',
    smtp_user: '',
    smtp_pass_enc: '',
    last_password_status: 'UNSET',
    sender_name: 'The Grapes Institute',
    sender_email: 'noreply@thegrapesofficial.com',
    reply_to: 'noreply@thegrapesofficial.com',
    is_configured: false,
    is_verified: false,
    last_verified_at: null,
    last_error: '',
    dns_domain: 'thegrapesofficial.com',
    dkim_selector: 'tgi',
    updated_at: now
  };
  const email_logs = [];
  const otp_settings = {
    otp_length: 6,
    expiry_seconds: 600,
    resend_cooldown_seconds: 60,
    max_verify_attempts: 5,
    max_resend_attempts: 5,
    daily_cap_per_user: 15,
    lockout_minutes: 15,
    auto_require_on_domain: true,
    flows: {
      student_registration: false,
      agent_registration: false,
      login: false,
      password_reset: true,
      sensitive_actions: false
    },
    channels: {
      email: true,
      phone: true,
      whatsapp: true
    },
    template_en: 'Your The Grapes Institute verification code is {{CODE}}. Valid for {{MINUTES}} minutes. Never share this code.',
    template_ur: 'دی گریپس انسٹی ٹیوٹ کا تصدیقی کوڈ {{CODE}} ہے۔ یہ {{MINUTES}} منٹ کے لیے کارآمد ہے۔',
    updated_at: now
  };
  const announcement_bars = [
    {
      id: 1,
      title: 'Admissions Open — Winter / Spring 2026–2027 Batches',
      title_ur: 'داخلے جاری ہیں — ونٹر / اسپرنگ بیچز',
      message: 'Admissions Open in Mian Channu & Worldwide Online (Day, Night & Evening). Apply now for verified Static ID & lab seats.',
      message_ur: 'میاں چنوں کیمپس اور آن لائن کلاسز میں داخلے جاری ہیں۔ اپنا تصدیق شدہ اسٹیٹک آئی ڈی حاصل کرنے کے لیے اپلائی کریں۔',
      cta_text: 'Apply Now',
      cta_text_ur: 'ابھی اپلائی کریں',
      cta_url: '/admissions-registration/AdmissionsRegistration.html',
      icon_name: 'campaign',
      bg_color: '#14213D',
      text_color: '#FFFFFF',
      font_size_px: 13,
      scrolling_enabled: false,
      scroll_speed_sec: 20,
      audiences: ['ALL', 'PUBLIC', 'STUDENT', 'AGENT'],
      page_scope: 'ALL',
      priority: 10,
      starts_at: null,
      ends_at: null,
      is_active: 1,
      is_archived: 0,
      created_at: now,
      updated_at: now
    }
  ];
  const promotions = [
    {
      id: 1,
      promo_code: 'GRAPES10',
      title: '10% Tuition Fee Concession Offer',
      title_ur: 'ٹیوشن فیس پر 10% رعایت کی آفر',
      promo_type: 'COURSE_DISCOUNT',
      discount_kind: 'PERCENT',
      discount_value: 10,
      max_discount_pkr: 3000,
      min_spend_pkr: 5000,
      target_scope: 'ALL',
      eligible_role: 'STUDENT',
      usage_limit: 500,
      per_user_limit: 1,
      used_count: 0,
      banner_text: 'Use code GRAPES10 at checkout for 10% instant tuition concession.',
      starts_at: null,
      ends_at: null,
      is_active: 1,
      created_at: now,
      updated_at: now
    }
  ];
  const popup_messages = [];
  const admin_roles = [
    {
      role_key: 'SUPER_ADMIN',
      display_name: 'Super Administrator',
      description: 'Full unrestricted control over backups, migrations, security, RBAC, finance, campaigns, and configuration.',
      permissions: ['*'],
      is_system: true
    },
    {
      role_key: 'ADMISSIONS_OFFICER',
      display_name: 'Admissions Officer',
      description: 'Verify CNIC/Bay-Form identities, manage student/agent applications, and moderate courses/batches.',
      permissions: ['admissions', 'users', 'courses', 'faculty', 'dashboard'],
      is_system: true
    },
    {
      role_key: 'FINANCE_MANAGER',
      display_name: 'Finance & Billing Manager',
      description: 'Approve deposits, manage wallets, service billing, agent payouts, promotions, and exports.',
      permissions: ['finance', 'services', 'promotions', 'exports', 'dashboard'],
      is_system: true
    },
    {
      role_key: 'SUPPORT_LEAD',
      display_name: 'Support & Campaigns Lead',
      description: 'Handle Live Chat, Support Tickets, announcements, popups, and WhatsApp/chatbot FAQs.',
      permissions: ['support', 'chat', 'campaigns', 'dashboard'],
      is_system: true
    }
  ];
  const dashboard_configs = {
    STUDENT: {
      tabs: site_config.portal_navigation.student_tabs,
      widgets: {
        show_wallet_cards: true,
        show_progress_card: true,
        show_advance_enroll: true,
        show_notifications: true,
        show_referral_widget: true
      },
      quick_actions: ['fee_checkout', 'live_chat', 'services']
    },
    AGENT: {
      tabs: site_config.portal_navigation.agent_tabs,
      widgets: {
        show_commission_cards: true,
        show_target_progress: true,
        show_referral_link: true,
        show_notifications: true
      },
      quick_actions: ['copy_referral', 'withdraw', 'live_chat']
    },
    FACULTY: {
      tabs: [
        { key: 'overview', label: 'Teaching Overview', label_ur: 'تدریسی جائزہ', enabled: true },
        { key: 'health', label: 'Account Health & Rating', label_ur: 'اکاؤنٹ ہیلتھ اور ریٹنگ', enabled: true },
        { key: 'modules', label: 'Modules & Assignments', label_ur: 'ماڈیولز اور اسائنمنٹس', enabled: true },
        { key: 'appeals', label: 'Warnings & Appeals', label_ur: 'وارننگز اور اپیلیں', enabled: true },
        { key: 'profile', label: 'Profile & Security', label_ur: 'پروفائل اور سیکیورٹی', enabled: true }
      ],
      widgets: {
        show_health_gauge: true,
        show_rating_breakdown: true,
        show_warnings_panel: true
      },
      quick_actions: ['upload_module', 'file_appeal']
    }
  };

  const hero_settings = {
    autoplay: true,
    interval_seconds: 7,
    show_indicators: true,
    fallback_title: 'Build Real Digital, E-Commerce & Software Skills',
    fallback_subtitle: 'Train in Amazon, Shopify, Web Development, Python, SEO, and IT Foundations with flexible Online (Day/Night) and Physical (Day/Evening) batches. Verified Student & Agent Static IDs issued upon admission approval.',
    updated_at: now
  };

  const hero_slides = [
    {
      id: 1,
      slug: 'main-campus-hero',
      badge_text: site_config.hero_badge,
      badge_text_ur: 'میاں چنوں • پریکٹیکل آئی ٹی اور ای کامرس ٹریننگ',
      title: site_config.hero_title,
      title_ur: 'حقیقی ڈیجیٹل، ای کامرس اور سافٹ ویئر اسکلز سیکھیں',
      subtitle: site_config.hero_subtitle,
      subtitle_ur: 'آن لائن (دن/رات) اور فزیکل (دن/شام) بیچز کے ساتھ ایمازون، شاپ فائی، ویب ڈویلپمنٹ، پائتھون اور آئی ٹی کورسز کی عملی تربیت حاصل کریں۔',
      primary_cta_label: site_config.hero_primary_cta,
      primary_cta_label_ur: 'داخلہ فارم شروع کریں',
      primary_cta_url: '../admissions-registration/AdmissionsRegistration.html',
      secondary_cta_label: site_config.hero_secondary_cta,
      secondary_cta_label_ur: '20 کورسز دیکھیں',
      secondary_cta_url: '#courses',
      caption_text: site_config.hero_caption,
      media_type: 'IMAGE',
      desktop_media_url: '/assets/images/campus_lab.jpg',
      mobile_media_url: '/assets/images/campus_lab.jpg',
      overlay_opacity: 0.25,
      alignment: 'LEFT',
      sort_order: 1,
      status: 'PUBLISHED',
      is_active: 1,
      is_archived: 0,
      updated_by: 1,
      created_at: now,
      updated_at: now
    }
  ];
  const hero_versions = [];
  const media_access_grants = [];
  const media_ratings = [];
  const media_comments = [];
  const media_access_logs = [];
  const audit_annotations = [];
  const admin_ui_preferences = {};

  return {
    system_settings,
    site_config,
    integrations,
    schema_migrations,
    backup_history,
    backup_schedule,
    system_update_logs,
    maintenance_mode,
    api_config,
    api_keys,
    api_usage_logs,
    refresh_tokens,
    user_devices,
    email_settings,
    email_logs,
    otp_settings,
    announcement_bars,
    promotions,
    popup_messages,
    admin_roles,
    dashboard_configs,
    hero_settings,
    hero_slides,
    hero_versions,
    users,
    password_resets,
    identity_documents,
    courses,
    course_packages,
    course_reviews,
    enrollments,
    lectures,
    lecture_progress,
    course_modules_assignments,
    assignment_submissions,
    agent_profiles,
    target_packages,
    agent_target_subscriptions,
    referral_codes,
    payment_methods,
    transactions,
    upcoming_batches,
    announcements_policies,
    faculty_directory,
    certificates,
    media_library,
    media_access_grants,
    media_ratings,
    media_comments,
    media_access_logs,
    employers,
    job_opportunities,
    job_applications,
    job_interviews,
    support_tickets,
    notifications,
    audit_logs,
    audit_annotations,
    admin_ui_preferences,
    newsletter_subscribers,
    contact_inquiries,
    otp_challenges: [],
    attendance_records,
    leave_requests,
    quizzes,
    quiz_attempts,
    weekly_fee_schedules,
    commission_vesting_entries,
    seminars_events,
    seminar_registrations,
    scholarship_applications,
    marketing_leads,
    institutional_partners,
    grievances_appeals,
    policy_registry,
    policy_acceptances,
    risk_flags,
    teacher_performance_settings,
    teacher_performance,
    teacher_feedback,
    teacher_health_history,
    teacher_warnings,
    teacher_suspensions,
    teacher_improvement_plans,
    teacher_status_history,
    teacher_audit_logs,
    teacher_appeals,
    teacher_appeal_attachments,
    teacher_appeal_comments,
    teacher_appeal_history,
    teacher_appeal_reviews,
    services_catalog,
    service_subscriptions,
    service_billing_transactions,
    wallet_ledger,
    outstanding_obligations,
    billing_job_runs,
    chat_conversations,
    chat_messages,
    chatbot_faqs,
    system_activity_logs,
    counters: {
      user: 6,
      doc: 3,
      course: courses.length + 1,
      package: pkgId,
      review: 2,
      enrollment: 4,
      lecture: 3,
      progress: 2,
      module: 3,
      submission: 2,
      subscription: 2,
      targetPackage: 4,
      referral: 3,
      paymentMethod: 4,
      tx: 3,
      batch: 4,
      announcement: 4,
      faculty: 3,
      cert: 2,
      media: 3,
      mediaGrant: 1,
      mediaRating: 1,
      mediaComment: 1,
      mediaAccessLog: 1,
      heroSlide: 2,
      heroVersion: 1,
      employer: 3,
      job: 5,
      jobApp: 1,
      jobInterview: 1,
      ticket: 2,
      ticketMsg: 2,
      notification: 3,
      audit: 2,
      auditAnnotation: 1,
      reset: 1,
      newsletter: 1,
      contact: 1,
      attendance: 3,
      leaveRequest: 2,
      quiz: 3,
      quizAttempt: 1,
      weeklyFee: 3,
      commissionVesting: 3,
      seminar: 2,
      seminarReg: 2,
      scholarship: 1,
      lead: 2,
      partner: 2,
      grievance: 1,
      policyAccept: 1,
      riskFlag: 1,
      teacherFeedback: 1,
      teacherHealthHist: 1,
      teacherWarning: 1,
      teacherSuspension: 1,
      teacherPlan: 1,
      teacherStatusHist: 1,
      teacherAudit: 1,
      teacherAppeal: 1,
      teacherAppealAttach: 1,
      teacherAppealComment: 1,
      teacherAppealHist: 1,
      teacherAppealReview: 1,
      service: 5,
      serviceSub: 1,
      serviceTx: 1,
      ledger: 2,
      obligation: 1,
      billingRun: 1,
      chatConv: 1,
      chatMsg: 1,
      chatbotFaq: 16,
      activityLog: 2,
      migration: 3,
      backup: 1,
      updateLog: 1,
      apiKey: 1,
      apiLog: 1,
      refreshToken: 1,
      userDevice: 1,
      emailLog: 1,
      announcementBar: 2,
      promotion: 2,
      popupMessage: 1
    }
  };
}

export const db = createInitialStore();

const CMS_DATA_DIR = path.resolve(process.cwd(), 'data');
const CMS_STATE_FILE = safeResolveInDir(CMS_DATA_DIR, 'cms-state.json');

export function applySnapshotToDb(raw) {
  if (!raw || typeof raw !== 'object') return;
  try {
    if (raw.system_settings && typeof raw.system_settings === 'object') {
      for (const [k, v] of Object.entries(raw.system_settings)) {
        if (typeof v === 'string' && /^[0-9]+(\.[0-9]+)?$/.test(v)) {
          db.system_settings.set(k, v);
        }
      }
    }
    if (raw.site_config && typeof raw.site_config === 'object') {
      const defaultNav = db.site_config.portal_navigation;
      const defaultHelpDesk = db.site_config.admission_help_desk;
      Object.assign(db.site_config, raw.site_config);
      if (raw.site_config.admission_help_desk && typeof raw.site_config.admission_help_desk === 'object') {
        db.site_config.admission_help_desk = {
          enabled: raw.site_config.admission_help_desk.enabled !== undefined ? Boolean(raw.site_config.admission_help_desk.enabled) : Boolean(defaultHelpDesk.enabled),
          title: typeof raw.site_config.admission_help_desk.title === 'string' ? raw.site_config.admission_help_desk.title : defaultHelpDesk.title,
          subtitle: typeof raw.site_config.admission_help_desk.subtitle === 'string' ? raw.site_config.admission_help_desk.subtitle : defaultHelpDesk.subtitle,
          items: Array.isArray(raw.site_config.admission_help_desk.items) ? raw.site_config.admission_help_desk.items : defaultHelpDesk.items
        };
      } else {
        db.site_config.admission_help_desk = defaultHelpDesk;
      }
      if (raw.site_config.ad_placements && typeof raw.site_config.ad_placements === 'object') {
        db.site_config.ad_placements = {
          header: { ...db.site_config.ad_placements.header, ...(raw.site_config.ad_placements.header || {}) },
          infeed: { ...db.site_config.ad_placements.infeed, ...(raw.site_config.ad_placements.infeed || {}) },
          footer: { ...db.site_config.ad_placements.footer, ...(raw.site_config.ad_placements.footer || {}) }
        };
      }
      if (raw.site_config.portal_navigation && typeof raw.site_config.portal_navigation === 'object') {
        const mergeTabs = (defaults, incoming) => {
          const map = new Map((Array.isArray(incoming) ? incoming : []).map((t) => [t?.key, t]));
          return defaults.map((d) => {
            const ov = map.get(d.key);
            return ov ? { ...d, label: ov.label || d.label, label_ur: ov.label_ur ?? d.label_ur, enabled: ov.enabled !== undefined ? Boolean(ov.enabled) : d.enabled } : d;
          });
        };
        db.site_config.portal_navigation = {
          student_tabs: mergeTabs(defaultNav.student_tabs, raw.site_config.portal_navigation.student_tabs),
          agent_tabs: mergeTabs(defaultNav.agent_tabs, raw.site_config.portal_navigation.agent_tabs)
        };
      } else {
        db.site_config.portal_navigation = defaultNav;
      }
    }
    if (raw.integrations && typeof raw.integrations === 'object') {
      Object.assign(db.integrations, raw.integrations);
    }

    const arrayTables = [
      'users',
      'password_resets',
      'identity_documents',
      'course_reviews',
      'enrollments',
      'lectures',
      'lecture_progress',
      'course_modules_assignments',
      'assignment_submissions',
      'agent_profiles',
      'target_packages',
      'agent_target_subscriptions',
      'referral_codes',
      'payment_methods',
      'transactions',
      'upcoming_batches',
      'announcements_policies',
      'faculty_directory',
      'certificates',
      'media_library',
      'job_opportunities',
      'job_applications',
      'support_tickets',
      'notifications',
      'audit_logs',
      'newsletter_subscribers',
      'contact_inquiries',
      'attendance_records',
      'leave_requests',
      'quizzes',
      'quiz_attempts',
      'weekly_fee_schedules',
      'commission_vesting_entries',
      'seminars_events',
      'seminar_registrations',
      'scholarship_applications',
      'marketing_leads',
      'institutional_partners',
      'grievances_appeals',
      'policy_acceptances',
      'risk_flags',
      'teacher_performance',
      'teacher_feedback',
      'teacher_health_history',
      'teacher_warnings',
      'teacher_suspensions',
      'teacher_improvement_plans',
      'teacher_status_history',
      'teacher_audit_logs',
      'teacher_appeals',
      'teacher_appeal_attachments',
      'teacher_appeal_comments',
      'teacher_appeal_history',
      'teacher_appeal_reviews',
      'services_catalog',
      'service_subscriptions',
      'service_billing_transactions',
      'wallet_ledger',
      'outstanding_obligations',
      'billing_job_runs',
      'chat_conversations',
      'chat_messages',
      'chatbot_faqs',
      'system_activity_logs',
      'schema_migrations',
      'backup_history',
      'system_update_logs',
      'api_keys',
      'api_usage_logs',
      'refresh_tokens',
      'user_devices',
      'email_logs',
      'announcement_bars',
      'promotions',
      'popup_messages',
      'admin_roles',
      'hero_slides',
      'hero_versions',
      'media_access_grants',
      'media_ratings',
      'media_comments',
      'media_access_logs',
      'employers',
      'job_interviews',
      'audit_annotations'
    ];
    for (const tbl of arrayTables) {
      if (Array.isArray(raw[tbl])) {
        if (tbl === 'chatbot_faqs' && raw[tbl].length === 0) continue;
        if (tbl === 'services_catalog' && raw[tbl].length === 0) continue;
        if (tbl === 'admin_roles' && raw[tbl].length === 0) continue;
        if (tbl === 'schema_migrations' && raw[tbl].length === 0) continue;
        if (tbl === 'hero_slides' && raw[tbl].length === 0) continue;
        db[tbl] = raw[tbl];
      }
    }
    if (raw.hero_settings && typeof raw.hero_settings === 'object') {
      db.hero_settings = { ...db.hero_settings, ...raw.hero_settings };
    }
    if (raw.admin_ui_preferences && typeof raw.admin_ui_preferences === 'object') {
      db.admin_ui_preferences = { ...db.admin_ui_preferences, ...raw.admin_ui_preferences };
    }
    if (raw.backup_schedule && typeof raw.backup_schedule === 'object') {
      db.backup_schedule = { ...db.backup_schedule, ...raw.backup_schedule };
    }
    if (raw.maintenance_mode && typeof raw.maintenance_mode === 'object') {
      db.maintenance_mode = { ...db.maintenance_mode, ...raw.maintenance_mode };
    }
    if (raw.api_config && typeof raw.api_config === 'object') {
      db.api_config = { ...db.api_config, ...raw.api_config };
    }
    if (raw.email_settings && typeof raw.email_settings === 'object') {
      db.email_settings = { ...db.email_settings, ...raw.email_settings };
    }
    if (raw.otp_settings && typeof raw.otp_settings === 'object') {
      db.otp_settings = {
        ...db.otp_settings,
        ...raw.otp_settings,
        flows: { ...db.otp_settings.flows, ...(raw.otp_settings.flows || {}) },
        channels: { ...db.otp_settings.channels, ...(raw.otp_settings.channels || {}) }
      };
    }
    if (raw.dashboard_configs && typeof raw.dashboard_configs === 'object') {
      for (const roleKey of ['STUDENT', 'AGENT', 'FACULTY']) {
        if (raw.dashboard_configs[roleKey] && typeof raw.dashboard_configs[roleKey] === 'object') {
          db.dashboard_configs[roleKey] = {
            ...db.dashboard_configs[roleKey],
            ...raw.dashboard_configs[roleKey],
            widgets: {
              ...db.dashboard_configs[roleKey].widgets,
              ...(raw.dashboard_configs[roleKey].widgets || {})
            }
          };
        }
      }
    }
    if (raw.teacher_performance_settings && typeof raw.teacher_performance_settings === 'object') {
      const defSet = db.teacher_performance_settings;
      db.teacher_performance_settings = {
        ...defSet,
        ...raw.teacher_performance_settings,
        rules_enabled: {
          ...defSet.rules_enabled,
          ...(raw.teacher_performance_settings.rules_enabled || {})
        },
        per_teacher_overrides: {
          ...(raw.teacher_performance_settings.per_teacher_overrides || {})
        }
      };
    }
    if (Array.isArray(raw.policy_registry) && raw.policy_registry.length) {
      const defaultsByCode = new Map(db.policy_registry.map((p) => [p.code, p]));
      const merged = new Map(db.policy_registry.map((p) => [p.code, p]));
      for (const p of raw.policy_registry) {
        if (p && p.code) {
          merged.set(p.code, { ...(defaultsByCode.get(p.code) || {}), ...p });
        }
      }
      db.policy_registry = Array.from(merged.values());
    }
    db.payment_methods = (db.payment_methods || []).map((pm, idx) => ({
      method_type: 'BANK',
      provider_name: pm.title || '',
      account_title: '',
      account_number: '',
      instructions: '',
      qr_code_url: '',
      supported_for: 'ALL',
      sort_order: idx + 1,
      ...pm
    }));
    db.users = (db.users || []).map((u) => ({
      whatsapp: u.phone || '',
      two_factor_enabled: false,
      two_factor_channel: 'EMAIL',
      otp_verified_channels: { email: Boolean(u.password_hash), phone: Boolean(u.password_hash), whatsapp: Boolean(u.password_hash) },
      service_credits: 0,
      prepaid_fee_pkr: 0,
      guardian_name: '',
      guardian_phone: '',
      is_minor: false,
      hold_status: 'NONE',
      hold_reason: '',
      is_gov_teacher: false,
      gov_permission_confirmed: false,
      teacher_account_status: u.teacher_account_status || 'ACTIVE',
      assigned_course_ids: Array.isArray(u.assigned_course_ids) ? u.assigned_course_ids : (u.id === 2 ? [1, 16, 19] : []),
      admin_role_key: u.admin_role_key || (u.id === 1 ? 'SUPER_ADMIN' : (u.role === 'ADMIN' ? 'ADMIN_STAFF' : null)),
      admission_bonus_awarded: Boolean(u.admission_bonus_awarded),
      fee_commission_awarded: Boolean(u.fee_commission_awarded),
      ...u
    }));
    db.assignment_submissions = (db.assignment_submissions || []).map((s) => ({
      file_url: '',
      submission_note: '',
      ...s
    }));
    if (raw.system_settings && !raw.system_settings.agent_min_withdrawal_credits && raw.system_settings.min_withdrawal_credits) {
      db.system_settings.set('agent_min_withdrawal_credits', raw.system_settings.min_withdrawal_credits);
    }

    if (raw.admin_profile && typeof raw.admin_profile === 'object') {
      const admin = db.users.find((u) => u.role === 'ADMIN');
      if (admin) {
        if (typeof raw.admin_profile.full_name === 'string' && raw.admin_profile.full_name.trim()) {
          admin.full_name = raw.admin_profile.full_name.trim();
        }
        if (typeof raw.admin_profile.dp_url === 'string') admin.dp_url = raw.admin_profile.dp_url;
        if (typeof raw.admin_profile.short_bio === 'string') admin.short_bio = raw.admin_profile.short_bio;
        if (typeof raw.admin_profile.phone === 'string' && raw.admin_profile.phone.trim()) {
          admin.phone = raw.admin_profile.phone.trim();
        }
      }
    }
    if (Array.isArray(raw.courses) && raw.courses.length) {
      const defaultsById = new Map(db.courses.map((c) => [c.id, c]));
      db.courses = raw.courses.map((c) => {
        const def = defaultsById.get(c.id) || {};
        const rawThumb = String(c.thumbnail_url || '');
        const cleanThumb = !rawThumb || rawThumb.includes('lh3.googleusercontent.com')
          ? (def.thumbnail_url || '/assets/images/course_programming_it.jpg')
          : rawThumb;
        return {
          ...def,
          ...c,
          thumbnail_url: cleanThumb,
          feature_video_url: typeof c.feature_video_url === 'string' ? c.feature_video_url : (def.feature_video_url || ''),
          policy_video_url: typeof c.policy_video_url === 'string' ? c.policy_video_url : (def.policy_video_url || ''),
          benefits: Array.isArray(c.benefits) ? c.benefits : (def.benefits || []),
          benefits_ur: Array.isArray(c.benefits_ur) ? c.benefits_ur : (def.benefits_ur || []),
          target_audience: typeof c.target_audience === 'string' ? c.target_audience : (def.target_audience || ''),
          target_audience_ur: typeof c.target_audience_ur === 'string' ? c.target_audience_ur : (def.target_audience_ur || '')
        };
      });
    }
    db.media_library = (db.media_library || []).map((m) => {
      const fu = String(m.file_url || '');
      if (fu.includes('lh3.googleusercontent.com')) {
        return { ...m, file_url: '/assets/images/campus_lab.jpg' };
      }
      return m;
    });
    if (Array.isArray(raw.course_packages) && raw.course_packages.length) {
      const pkgDefaultsById = new Map(db.course_packages.map((p) => [p.id, p]));
      db.course_packages = raw.course_packages.map((p) => {
        const def = pkgDefaultsById.get(p.id) || {};
        return {
          ...def,
          ...p,
          features: Array.isArray(p.features) ? p.features : (def.features || []),
          features_ur: Array.isArray(p.features_ur) ? p.features_ur : (def.features_ur || [])
        };
      });
    }
    if (raw.counters && typeof raw.counters === 'object') {
      for (const [k, v] of Object.entries(raw.counters)) {
        const n = Number(v);
        if (Number.isFinite(n) && n > (db.counters[k] || 0)) {
          db.counters[k] = n;
        }
      }
    }
    const maxNext = (arr, cur) => (Array.isArray(arr) && arr.length ? Math.max(cur || 1, ...arr.map((x) => (Number(x.id) || 0) + 1)) : cur || 1);
    db.counters.user = maxNext(db.users, db.counters.user);
    db.counters.doc = maxNext(db.identity_documents, db.counters.doc);
    db.counters.course = maxNext(db.courses, db.counters.course);
    db.counters.package = maxNext(db.course_packages, db.counters.package);
    db.counters.review = maxNext(db.course_reviews, db.counters.review);
    db.counters.enrollment = maxNext(db.enrollments, db.counters.enrollment);
    db.counters.lecture = maxNext(db.lectures, db.counters.lecture);
    db.counters.progress = maxNext(db.lecture_progress, db.counters.progress);
    db.counters.module = maxNext(db.course_modules_assignments, db.counters.module);
    db.counters.submission = maxNext(db.assignment_submissions, db.counters.submission);
    db.counters.subscription = maxNext(db.agent_target_subscriptions, db.counters.subscription);
    db.counters.targetPackage = maxNext(db.target_packages, db.counters.targetPackage);
    db.counters.referral = maxNext(db.referral_codes, db.counters.referral);
    db.counters.paymentMethod = maxNext(db.payment_methods, db.counters.paymentMethod);
    db.counters.tx = maxNext(db.transactions, db.counters.tx);
    db.counters.batch = maxNext(db.upcoming_batches, db.counters.batch);
    db.counters.announcement = maxNext(db.announcements_policies, db.counters.announcement);
    db.counters.faculty = maxNext(db.faculty_directory, db.counters.faculty);
    db.counters.cert = maxNext(db.certificates, db.counters.cert);
    db.counters.media = maxNext(db.media_library, db.counters.media);
    db.counters.job = maxNext(db.job_opportunities, db.counters.job);
    db.counters.jobApp = maxNext(db.job_applications, db.counters.jobApp);
    db.counters.ticket = maxNext(db.support_tickets, db.counters.ticket);
    db.counters.notification = maxNext(db.notifications, db.counters.notification);
    db.counters.audit = maxNext(db.audit_logs, db.counters.audit);
    db.counters.reset = maxNext(db.password_resets, db.counters.reset);
    db.counters.newsletter = maxNext(db.newsletter_subscribers, db.counters.newsletter);
    db.counters.contact = maxNext(db.contact_inquiries, db.counters.contact);
    db.counters.attendance = maxNext(db.attendance_records, db.counters.attendance);
    db.counters.leaveRequest = maxNext(db.leave_requests, db.counters.leaveRequest);
    db.counters.quiz = maxNext(db.quizzes, db.counters.quiz);
    db.counters.quizAttempt = maxNext(db.quiz_attempts, db.counters.quizAttempt);
    db.counters.weeklyFee = maxNext(db.weekly_fee_schedules, db.counters.weeklyFee);
    db.counters.commissionVesting = maxNext(db.commission_vesting_entries, db.counters.commissionVesting);
    db.counters.seminar = maxNext(db.seminars_events, db.counters.seminar);
    db.counters.seminarReg = maxNext(db.seminar_registrations, db.counters.seminarReg);
    db.counters.scholarship = maxNext(db.scholarship_applications, db.counters.scholarship);
    db.counters.lead = maxNext(db.marketing_leads, db.counters.lead);
    db.counters.partner = maxNext(db.institutional_partners, db.counters.partner);
    db.counters.grievance = maxNext(db.grievances_appeals, db.counters.grievance);
    db.counters.policyAccept = maxNext(db.policy_acceptances, db.counters.policyAccept);
    db.counters.riskFlag = maxNext(db.risk_flags, db.counters.riskFlag);
    db.counters.teacherFeedback = maxNext(db.teacher_feedback, db.counters.teacherFeedback);
    db.counters.teacherHealthHist = maxNext(db.teacher_health_history, db.counters.teacherHealthHist);
    db.counters.teacherWarning = maxNext(db.teacher_warnings, db.counters.teacherWarning);
    db.counters.teacherSuspension = maxNext(db.teacher_suspensions, db.counters.teacherSuspension);
    db.counters.teacherPlan = maxNext(db.teacher_improvement_plans, db.counters.teacherPlan);
    db.counters.teacherStatusHist = maxNext(db.teacher_status_history, db.counters.teacherStatusHist);
    db.counters.teacherAudit = maxNext(db.teacher_audit_logs, db.counters.teacherAudit);
    db.counters.teacherAppeal = maxNext(db.teacher_appeals, db.counters.teacherAppeal);
    db.counters.teacherAppealAttach = maxNext(db.teacher_appeal_attachments, db.counters.teacherAppealAttach);
    db.counters.teacherAppealComment = maxNext(db.teacher_appeal_comments, db.counters.teacherAppealComment);
    db.counters.teacherAppealHist = maxNext(db.teacher_appeal_history, db.counters.teacherAppealHist);
    db.counters.teacherAppealReview = maxNext(db.teacher_appeal_reviews, db.counters.teacherAppealReview);
    db.counters.service = maxNext(db.services_catalog, db.counters.service);
    db.counters.serviceSub = maxNext(db.service_subscriptions, db.counters.serviceSub);
    db.counters.serviceTx = maxNext(db.service_billing_transactions, db.counters.serviceTx);
    db.counters.ledger = maxNext(db.wallet_ledger, db.counters.ledger);
    db.counters.obligation = maxNext(db.outstanding_obligations, db.counters.obligation);
    db.counters.billingRun = maxNext(db.billing_job_runs, db.counters.billingRun);
    db.counters.chatConv = maxNext(db.chat_conversations, db.counters.chatConv);
    db.counters.chatMsg = maxNext(db.chat_messages, db.counters.chatMsg);
    db.counters.chatbotFaq = maxNext(db.chatbot_faqs, db.counters.chatbotFaq);
    db.counters.activityLog = maxNext(db.system_activity_logs, db.counters.activityLog);
    db.counters.migration = maxNext(db.schema_migrations, db.counters.migration);
    db.counters.backup = maxNext(db.backup_history, db.counters.backup);
    db.counters.updateLog = maxNext(db.system_update_logs, db.counters.updateLog);
    db.counters.apiKey = maxNext(db.api_keys, db.counters.apiKey);
    db.counters.apiLog = maxNext(db.api_usage_logs, db.counters.apiLog);
    db.counters.refreshToken = maxNext(db.refresh_tokens, db.counters.refreshToken);
    db.counters.userDevice = maxNext(db.user_devices, db.counters.userDevice);
    db.counters.emailLog = maxNext(db.email_logs, db.counters.emailLog);
    db.counters.announcementBar = maxNext(db.announcement_bars, db.counters.announcementBar);
    db.counters.promotion = maxNext(db.promotions, db.counters.promotion);
    db.counters.popupMessage = maxNext(db.popup_messages, db.counters.popupMessage);
    db.counters.heroSlide = maxNext(db.hero_slides, db.counters.heroSlide);
    db.counters.heroVersion = maxNext(db.hero_versions, db.counters.heroVersion);
    db.counters.mediaGrant = maxNext(db.media_access_grants, db.counters.mediaGrant);
    db.counters.mediaRating = maxNext(db.media_ratings, db.counters.mediaRating);
    db.counters.mediaComment = maxNext(db.media_comments, db.counters.mediaComment);
    db.counters.mediaAccessLog = maxNext(db.media_access_logs, db.counters.mediaAccessLog);
    db.counters.employer = maxNext(db.employers, db.counters.employer);
    db.counters.jobInterview = maxNext(db.job_interviews, db.counters.jobInterview);
    db.counters.auditAnnotation = maxNext(db.audit_annotations, db.counters.auditAnnotation);
    db.weekly_fee_schedules = (db.weekly_fee_schedules || []).map((w) => ({
      prepaid_weeks: 0,
      billing_hold: false,
      outstanding_pkr: 0,
      grace_period_days: 3,
      partial_collection_enabled: true,
      last_billed_period_key: '',
      ...w
    }));
  } catch {
    // Ignore corrupt state file and continue with clean seeded defaults
  }
}

function hydratePersistedCmsState() {
  if (!CMS_STATE_FILE || !fs.existsSync(CMS_STATE_FILE)) return;
  try {
    const raw = JSON.parse(fs.readFileSync(CMS_STATE_FILE, 'utf8'));
    applySnapshotToDb(raw);
  } catch {
    // Ignore corrupt state file and continue with clean seeded defaults
  }
}

hydratePersistedCmsState();

let pendingMysqlWrite = Promise.resolve();

export function buildSnapshotPayload() {
  const admin = db.users.find((u) => u.role === 'ADMIN');
  return {
    system_settings: Object.fromEntries(db.system_settings.entries()),
    site_config: db.site_config,
    integrations: db.integrations,
    admin_profile: admin ? {
      full_name: admin.full_name,
      dp_url: admin.dp_url || '',
      short_bio: admin.short_bio || '',
      phone: admin.phone || ''
    } : null,
    users: db.users,
    password_resets: db.password_resets.slice(-100),
    identity_documents: db.identity_documents,
    courses: db.courses,
    course_packages: db.course_packages,
    course_reviews: db.course_reviews,
    enrollments: db.enrollments,
    lectures: db.lectures,
    lecture_progress: db.lecture_progress,
    course_modules_assignments: db.course_modules_assignments,
    assignment_submissions: db.assignment_submissions,
    agent_profiles: db.agent_profiles,
    target_packages: db.target_packages,
    agent_target_subscriptions: db.agent_target_subscriptions,
    referral_codes: db.referral_codes,
    payment_methods: db.payment_methods,
    transactions: db.transactions,
    upcoming_batches: db.upcoming_batches,
    announcements_policies: db.announcements_policies,
    faculty_directory: db.faculty_directory,
    certificates: db.certificates,
    media_library: db.media_library,
    job_opportunities: db.job_opportunities,
    job_applications: db.job_applications,
    support_tickets: db.support_tickets,
    notifications: db.notifications,
    audit_logs: db.audit_logs.slice(0, 200),
    newsletter_subscribers: db.newsletter_subscribers,
    contact_inquiries: db.contact_inquiries,
    attendance_records: db.attendance_records,
    leave_requests: db.leave_requests,
    quizzes: db.quizzes,
    quiz_attempts: db.quiz_attempts,
    weekly_fee_schedules: db.weekly_fee_schedules,
    commission_vesting_entries: db.commission_vesting_entries,
    seminars_events: db.seminars_events,
    seminar_registrations: db.seminar_registrations,
    scholarship_applications: db.scholarship_applications,
    marketing_leads: db.marketing_leads,
    institutional_partners: db.institutional_partners,
    grievances_appeals: db.grievances_appeals,
    policy_registry: db.policy_registry,
    policy_acceptances: db.policy_acceptances,
    risk_flags: db.risk_flags,
    teacher_performance_settings: db.teacher_performance_settings,
    teacher_performance: db.teacher_performance,
    teacher_feedback: db.teacher_feedback,
    teacher_health_history: db.teacher_health_history,
    teacher_warnings: db.teacher_warnings,
    teacher_suspensions: db.teacher_suspensions,
    teacher_improvement_plans: db.teacher_improvement_plans,
    teacher_status_history: db.teacher_status_history,
    teacher_audit_logs: db.teacher_audit_logs,
    teacher_appeals: db.teacher_appeals,
    teacher_appeal_attachments: db.teacher_appeal_attachments,
    teacher_appeal_comments: db.teacher_appeal_comments,
    teacher_appeal_history: db.teacher_appeal_history,
    teacher_appeal_reviews: db.teacher_appeal_reviews,
    services_catalog: db.services_catalog,
    service_subscriptions: db.service_subscriptions,
    service_billing_transactions: db.service_billing_transactions,
    wallet_ledger: db.wallet_ledger.slice(0, 500),
    outstanding_obligations: db.outstanding_obligations,
    billing_job_runs: db.billing_job_runs.slice(0, 100),
    chat_conversations: db.chat_conversations,
    chat_messages: db.chat_messages.slice(0, 1500),
    chatbot_faqs: db.chatbot_faqs,
    system_activity_logs: db.system_activity_logs.slice(0, 300),
    schema_migrations: db.schema_migrations,
    backup_history: db.backup_history.slice(0, 200),
    backup_schedule: db.backup_schedule,
    system_update_logs: db.system_update_logs.slice(0, 150),
    maintenance_mode: db.maintenance_mode,
    api_config: db.api_config,
    api_keys: db.api_keys,
    api_usage_logs: db.api_usage_logs.slice(0, 500),
    refresh_tokens: db.refresh_tokens.slice(-400),
    user_devices: db.user_devices.slice(-400),
    email_settings: db.email_settings,
    email_logs: db.email_logs.slice(0, 300),
    otp_settings: db.otp_settings,
    announcement_bars: db.announcement_bars,
    promotions: db.promotions,
    popup_messages: db.popup_messages,
    admin_roles: db.admin_roles,
    dashboard_configs: db.dashboard_configs,
    hero_settings: db.hero_settings,
    hero_slides: db.hero_slides,
    hero_versions: db.hero_versions.slice(0, 40),
    media_access_grants: db.media_access_grants,
    media_ratings: db.media_ratings,
    media_comments: db.media_comments,
    media_access_logs: db.media_access_logs.slice(0, 600),
    employers: db.employers,
    job_interviews: db.job_interviews,
    audit_annotations: db.audit_annotations,
    admin_ui_preferences: db.admin_ui_preferences,
    counters: db.counters
  };
}

export function persistCmsState() {
  if (!CMS_STATE_FILE) return;
  try {
    fs.mkdirSync(CMS_DATA_DIR, { recursive: true });
    const snapshot = buildSnapshotPayload();
    const tmpFile = `${CMS_STATE_FILE}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(snapshot, null, 2), 'utf8');
    fs.renameSync(tmpFile, CMS_STATE_FILE);
    if (isMysqlConfigured()) {
      pendingMysqlWrite = pendingMysqlWrite
        .then(() => persistSnapshotToMysql(snapshot))
        .catch(() => false);
    }
  } catch {
    // Non-fatal in read-only containers
  }
}

// Relational Integrity Helpers (Foreign Key + Atomic Credit Ledger Enforcement)
export function findUserById(id) {
  return db.users.find((u) => u.id === Number(id)) || null;
}

export function findUserByEmailOrStaticId(identifier) {
  const norm = String(identifier || '').trim().toLowerCase();
  if (!norm) return null;
  return db.users.find(
    (u) => u.email.toLowerCase() === norm || (u.static_id && u.static_id.toLowerCase() === norm)
  ) || null;
}

export function findCourseById(id) {
  return db.courses.find((c) => c.id === Number(id)) || null;
}

export function findPackageById(id) {
  return db.course_packages.find((p) => p.id === Number(id)) || null;
}

export function getCreditRatePkr() {
  const val = Number.parseInt(db.system_settings.get('credit_rate_pkr') || '10', 10);
  return Number.isFinite(val) && val > 0 ? val : 10;
}

export function nextStaticIdForRole(role) {
  const prefix = role === 'AGENT' ? 'TGI-AGT-' : role === 'FACULTY' ? 'TGI-FAC-' : role === 'ADMIN' ? 'TGI-ADM-' : 'TGI-STU-';
  let seq = 1050;
  const existing = new Set(db.users.map((u) => u.static_id).filter(Boolean));
  while (existing.has(`${prefix}${seq}`)) {
    seq += 1;
  }
  return `${prefix}${seq}`;
}

export function appendAuditLog({ actorId, action, targetTable, targetId, details, ipAddress }) {
  db.audit_logs.unshift({
    id: db.counters.audit++,
    actor_id: actorId || null,
    action: String(action),
    target_table: String(targetTable),
    target_id: String(targetId || ''),
    details_json: JSON.stringify(details || {}),
    ip_address: String(ipAddress || 'unknown'),
    created_at: new Date().toISOString()
  });
}

// Atomic credit adjustment enforcing FK user existence and non-negative wallet balance
export function atomicAdjustUserCredits({
  userId,
  delta,
  txType,
  amountPkr = 0,
  paymentMethodId = null,
  courseId = null,
  packageId = null,
  enrollmentId = null,
  txReference = null,
  receiptPath = null,
  status = 'VERIFIED',
  reviewedBy = null
}) {
  const user = findUserById(userId);
  if (!user) throw new Error('FK_VIOLATION: user_id does not exist');
  if (paymentMethodId !== null && !db.payment_methods.some((pm) => pm.id === Number(paymentMethodId))) {
    throw new Error('FK_VIOLATION: payment_method_id does not exist');
  }
  if (courseId !== null && !findCourseById(courseId)) {
    throw new Error('FK_VIOLATION: course_id does not exist');
  }
  if (packageId !== null && !findPackageById(packageId)) {
    throw new Error('FK_VIOLATION: package_id does not exist');
  }
  const nextBalance = user.credit_balance + delta;
  if (nextBalance < 0) {
    throw new Error('INSUFFICIENT_CREDITS: Credit balance cannot become negative');
  }
  if (status === 'VERIFIED') {
    user.credit_balance = nextBalance;
    user.updated_at = new Date().toISOString();
  }
  const tx = {
    id: db.counters.tx++,
    tx_code: `TX-${9040 + db.counters.tx}`,
    user_id: user.id,
    tx_type: txType,
    payment_method_id: paymentMethodId,
    course_id: courseId !== null ? Number(courseId) : null,
    package_id: packageId !== null ? Number(packageId) : null,
    enrollment_id: enrollmentId !== null ? Number(enrollmentId) : null,
    amount_pkr: amountPkr,
    credits_delta: delta,
    tx_reference: txReference,
    receipt_path: receiptPath,
    status,
    reviewed_by: reviewedBy,
    created_at: new Date().toISOString()
  };
  db.transactions.unshift(tx);
  return { user, tx };
}

export function atomicCreateEnrollment({
  studentId,
  courseId,
  packageId,
  batchId = null,
  studyMode = 'ONLINE',
  shiftSlot = 'DAY',
  status = 'PENDING_FEE'
}) {
  const student = findUserById(studentId);
  if (!student) throw new Error('FK_VIOLATION: student_id does not exist');
  const course = findCourseById(courseId);
  if (!course) throw new Error('FK_VIOLATION: course_id does not exist');
  const pkg = findPackageById(packageId);
  if (!pkg || pkg.course_id !== course.id) {
    throw new Error('FK_VIOLATION: package_id does not belong to course_id');
  }
  if (batchId !== null && !db.upcoming_batches.some((b) => b.id === Number(batchId))) {
    throw new Error('FK_VIOLATION: batch_id does not exist');
  }
  const enr = {
    id: db.counters.enrollment++,
    student_id: student.id,
    course_id: course.id,
    package_id: pkg.id,
    batch_id: batchId !== null ? Number(batchId) : null,
    study_mode: studyMode === 'PHYSICAL' ? 'PHYSICAL' : 'ONLINE',
    shift_slot: ['DAY', 'NIGHT', 'EVENING'].includes(shiftSlot) ? shiftSlot : 'DAY',
    status,
    enrolled_at: new Date().toISOString()
  };
  db.enrollments.push(enr);
  return enr;
}

export function unlinkBatchReferences(batchId) {
  const id = Number(batchId);
  for (const enr of db.enrollments) {
    if (enr.batch_id === id) enr.batch_id = null;
  }
}

export function deleteJobCascade(jobId) {
  const id = Number(jobId);
  db.job_applications = db.job_applications.filter((a) => a.job_id !== id);
}

export function deleteModuleCascade(moduleId) {
  const id = Number(moduleId);
  db.assignment_submissions = db.assignment_submissions.filter((s) => s.module_id !== id);
}

export function recalculateCourseRating(courseId) {
  const course = findCourseById(courseId);
  if (!course) return;
  const published = db.course_reviews.filter((r) => r.course_id === course.id && r.is_published);
  if (!published.length) return;
  const avg = published.reduce((sum, r) => sum + Number(r.rating || 5), 0) / published.length;
  course.rating = Math.round(avg * 10) / 10;
  course.review_count = Math.max(course.review_count || 0, published.length);
}

export function claimAccountPassword(identifier, password) {
  const user = findUserByEmailOrStaticId(identifier);
  if (!user) return { ok: false, error: 'Account not found.' };
  if (user.password_hash) return { ok: false, error: 'Account password has already been claimed.' };
  user.password_hash = hashPassword(password);
  user.updated_at = new Date().toISOString();
  return { ok: true, user };
}

export function recomputeWeeklyFeeSchedule(schedule, studentUser = null) {
  if (!schedule) return null;
  const student = studentUser || findUserById(schedule.student_id);
  const enr = db.enrollments.find((e) => e.id === Number(schedule.enrollment_id));
  const frozen = Boolean(enr && enr.status === 'PAUSED');
  schedule.frozen_on_pause = frozen;
  const remainingPkr = Math.max(0, Number(schedule.total_fee_pkr || 0) - Number(schedule.paid_pkr || 0));
  const prepaid = Number(student?.prepaid_fee_pkr || 0);
  const weeklyAmt = Math.max(100, Number(schedule.weekly_installment_pkr || 0));
  schedule.low_balance_alert = !frozen && remainingPkr > 0 && prepaid < weeklyAmt;
  if (remainingPkr === 0) {
    schedule.billing_hold = false;
    schedule.outstanding_pkr = 0;
    schedule.status = 'PAID_IN_FULL';
  } else if (frozen) {
    schedule.status = 'FROZEN_ON_PAUSE';
  } else if (schedule.billing_hold || Number(schedule.outstanding_pkr || 0) > 0) {
    schedule.status = 'BILLING_HOLD';
  } else {
    schedule.status = 'ACTIVE';
  }
  schedule.updated_at = new Date().toISOString();
  return schedule;
}

export function flagRiskAnomaly({ userId, riskType, severity = 'MEDIUM', reason, evidence = '' }) {
  const item = {
    id: db.counters.riskFlag++,
    user_id: Number(userId),
    risk_type: String(riskType || 'ANOMALY'),
    severity: ['LOW', 'MEDIUM', 'HIGH'].includes(severity) ? severity : 'MEDIUM',
    reason: String(reason || ''),
    evidence: String(evidence || ''),
    status: 'OPEN',
    created_at: new Date().toISOString()
  };
  db.risk_flags.unshift(item);
  return item;
}

export function checkReferralAntiFraud({ referrerUser, applicantPhone, applicantEmail, applicantDocHash }) {
  if (!referrerUser) return { flagged: false, reasons: [] };
  const reasons = [];
  const normPhone = (v) => String(v || '').replace(/\D+/g, '').slice(-10);
  if (applicantPhone && normPhone(referrerUser.phone) && normPhone(applicantPhone) === normPhone(referrerUser.phone)) {
    reasons.push('SELF_REFERRAL_SAME_PHONE');
  }
  if (applicantEmail && referrerUser.email && applicantEmail.trim().toLowerCase() === referrerUser.email.trim().toLowerCase()) {
    reasons.push('SELF_REFERRAL_SAME_EMAIL');
  }
  if (applicantDocHash) {
    const refDoc = db.identity_documents.find((d) => d.user_id === referrerUser.id && d.doc_number_hash);
    if (refDoc && refDoc.doc_number_hash === applicantDocHash) {
      reasons.push('SELF_REFERRAL_SAME_CNIC');
    }
  }
  return { flagged: reasons.length > 0, reasons };
}

export function getAgentVestingBreakdown(agentId) {
  const entries = (db.commission_vesting_entries || []).filter((e) => e.agent_id === Number(agentId));
  let pending_unvested = 0;
  let withdrawable = 0;
  let paid = 0;
  let on_hold = 0;
  let reversed = 0;
  for (const e of entries) {
    const cr = Number(e.amount_credits || 0);
    if (e.status === 'PENDING_UNVESTED') pending_unvested += cr;
    else if (e.status === 'WITHDRAWABLE') withdrawable += cr;
    else if (e.status === 'PAID') paid += cr;
    else if (e.status === 'ON_HOLD') on_hold += cr;
    else if (e.status === 'REVERSED') reversed += cr;
  }
  return {
    lifetime_earned: pending_unvested + withdrawable + paid,
    pending_unvested,
    withdrawable,
    paid,
    on_hold,
    reversed,
    entries
  };
}

// ─── REALTIME HOOKS, LEDGER, NOTIFICATION & ACTIVITY LOGGING ─────────────────

const realtimeHooks = {
  onNotify: null,
  onActivity: null
};

export function registerRealtimeHooks({ onNotify, onActivity } = {}) {
  if (typeof onNotify === 'function') realtimeHooks.onNotify = onNotify;
  if (typeof onActivity === 'function') realtimeHooks.onActivity = onActivity;
}

export function recordWalletLedger({
  userId,
  accountBucket = 'CREDIT_WALLET',
  direction = 'DEBIT',
  amountPkr = 0,
  creditsDelta = 0,
  category = 'GENERAL',
  referenceKey = '',
  note = ''
}) {
  const user = findUserById(userId);
  if (!user) return null;
  const entry = {
    id: db.counters.ledger++,
    ledger_code: `LED-${1000 + db.counters.ledger}`,
    user_id: user.id,
    account_bucket: String(accountBucket),
    direction: direction === 'CREDIT' ? 'CREDIT' : 'DEBIT',
    amount_pkr: Math.round(Number(amountPkr || 0)),
    credits_delta: Math.round(Number(creditsDelta || 0)),
    balance_after_pkr: Math.round(Number(user.prepaid_fee_pkr || 0)),
    balance_after_credits: Math.round(Number(user.credit_balance || 0)),
    balance_after_service_credits: Math.round(Number(user.service_credits || 0)),
    category: String(category),
    reference_key: String(referenceKey || ''),
    note: String(note || ''),
    created_at: new Date().toISOString()
  };
  db.wallet_ledger.unshift(entry);
  return entry;
}

export function pushUnifiedNotification({
  userId,
  notifType = 'SYSTEM',
  title,
  titleUr = '',
  message,
  messageUr = '',
  actionTab = '',
  requiresAction = false,
  createdBy = null
}) {
  const item = {
    id: db.counters.notification++,
    user_id: Number(userId),
    notif_type: String(notifType || 'SYSTEM'),
    title: String(title || 'Institute Update'),
    title_ur: String(titleUr || ''),
    message: String(message || ''),
    message_ur: String(messageUr || ''),
    action_tab: String(actionTab || ''),
    requires_action: requiresAction ? 1 : 0,
    is_read: 0,
    created_by: createdBy || null,
    created_at: new Date().toISOString()
  };
  db.notifications.unshift(item);
  if (realtimeHooks.onNotify) {
    try {
      realtimeHooks.onNotify(item);
    } catch {}
  }
  return item;
}

export function recordSystemActivity({
  actorId = null,
  actorName = 'System',
  actorRole = 'SYSTEM',
  eventType = 'ACTIVITY',
  summary = '',
  metadata = {}
}) {
  const item = {
    id: db.counters.activityLog++,
    actor_id: actorId ? Number(actorId) : null,
    actor_name: String(actorName || 'System'),
    actor_role: String(actorRole || 'SYSTEM'),
    event_type: String(eventType || 'ACTIVITY'),
    summary: String(summary || ''),
    metadata: metadata && typeof metadata === 'object' ? metadata : {},
    created_at: new Date().toISOString()
  };
  db.system_activity_logs.unshift(item);
  if (db.system_activity_logs.length > 400) {
    db.system_activity_logs.length = 400;
  }
  if (realtimeHooks.onActivity) {
    try {
      realtimeHooks.onActivity(item);
    } catch {}
  }
  return item;
}

