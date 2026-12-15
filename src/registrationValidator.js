import { db, findCourseById } from './db.js';
import {
  sanitizeText,
  isValidEmail,
  isValidPhone,
  safePositiveInt,
  sha256,
  verifySessionToken,
  getHostSecurityProfile
} from './security.js';
import { isOtpRequiredForFlow } from './emailOtpService.js';

function normalizePhoneDigits(raw) {
  return String(raw || '').replace(/\D+/g, '').slice(-10);
}

export function resolveReferralOrPromo(refCodeRaw, role) {
  const refCode = sanitizeText(refCodeRaw, 40).toUpperCase();
  if (!refCode) {
    return { provided: false, valid: true, referredByUserId: null, referredByCodeId: null, matchedPromo: null, matchedPartner: null };
  }

  const nowMs = Date.now();
  const promo = (db.referral_codes || []).find((c) => String(c.code || '').toUpperCase() === refCode);
  if (promo) {
    if (!promo.is_active) {
      return { provided: true, valid: false, error: 'This referral/signup code has been deactivated by administrator.' };
    }
    if (promo.expires_at && Date.parse(promo.expires_at) < nowMs) {
      return { provided: true, valid: false, error: 'This referral/signup code has expired.' };
    }
    if (Number(promo.used_count || 0) >= Number(promo.max_uses || 0)) {
      return { provided: true, valid: false, error: 'This referral/signup code has reached its maximum usage limit.' };
    }
    if (promo.eligible_role !== 'BOTH' && promo.eligible_role !== role) {
      return { provided: true, valid: false, error: `Code ${refCode} is only eligible for ${promo.eligible_role} applications.` };
    }
    return { provided: true, valid: true, referredByUserId: null, referredByCodeId: promo.id, matchedPromo: promo, matchedPartner: null };
  }

  const partner = (db.institutional_partners || []).find((p) => String(p.promo_code || '').toUpperCase() === refCode);
  if (partner) {
    if (partner.status !== 'ACTIVE') {
      return { provided: true, valid: false, error: 'This institutional partner promo code is currently inactive.' };
    }
    return { provided: true, valid: true, referredByUserId: null, referredByCodeId: null, matchedPromo: null, matchedPartner: partner };
  }

  const refUser = (db.users || []).find(
    (u) => u.static_id && u.static_id.toUpperCase() === refCode && (u.role === 'AGENT' || u.role === 'STUDENT')
  );
  if (refUser) {
    if (refUser.status !== 'ACTIVE') {
      return { provided: true, valid: false, error: 'Referrer Static ID is currently inactive or suspended.' };
    }
    return { provided: true, valid: true, referredByUserId: refUser.id, referredByCodeId: null, matchedPromo: null, matchedPartner: null };
  }

  return { provided: true, valid: false, error: `Invalid referral or promo code "${refCode}". Clear the field or enter a valid active code.` };
}

export function validateRegistrationRequest(req, body = {}) {
  const fieldErrors = {};
  const rawRole = String(body?.role || 'STUDENT').trim().toUpperCase();
  if (!['STUDENT', 'AGENT'].includes(rawRole)) {
    fieldErrors.role = 'Role must be either STUDENT or AGENT.';
  }
  const role = rawRole === 'AGENT' ? 'AGENT' : 'STUDENT';

  const fullName = sanitizeText(body?.full_name, 120);
  const fatherName = sanitizeText(body?.father_name, 120);
  const gender = ['Male', 'Female', 'Other'].includes(body?.gender) ? body.gender : 'Male';
  const dob = sanitizeText(body?.dob, 20);
  const email = sanitizeText(body?.email, 160).toLowerCase();
  const phone = sanitizeText(body?.phone, 32);
  const whatsapp = sanitizeText(body?.whatsapp, 32) || phone;
  const address = sanitizeText(body?.address, 255);
  const city = sanitizeText(body?.city, 80);
  const province = sanitizeText(body?.province, 80);
  const country = sanitizeText(body?.country, 80);
  const password = typeof body?.password === 'string' ? body.password : '';
  const confirmPassword = body?.confirm_password !== undefined ? String(body.confirm_password) : null;
  const docType = body?.doc_type === 'BAY_FORM' ? 'BAY_FORM' : 'CNIC';
  const docNumber = sanitizeText(body?.doc_number, 32);
  const termsAccepted = body?.terms_accepted === true || body?.terms_accepted === 'true' || body?.terms_accepted === 1;
  const refCode = sanitizeText(body?.referral_code, 40).toUpperCase();

  if (!fullName || fullName.length < 2) {
    fieldErrors.full_name = 'Full name is required (minimum 2 characters).';
  }
  if (!fatherName || fatherName.length < 2) {
    fieldErrors.father_name = 'Father / Guardian name is required.';
  }
  if (!dob || !/^\d{4}-\d{2}-\d{2}$/.test(dob)) {
    fieldErrors.dob = 'Valid Date of Birth (YYYY-MM-DD) is required.';
  } else {
    const dobYear = Number(dob.slice(0, 4));
    const curYear = new Date().getUTCFullYear();
    if (dobYear < curYear - 95 || dobYear > curYear - 8) {
      fieldErrors.dob = 'Please enter a valid realistic Date of Birth.';
    }
  }
  if (!email || !isValidEmail(email)) {
    fieldErrors.email = 'Please enter a valid email address.';
  }
  if (!phone || !isValidPhone(phone) || normalizePhoneDigits(phone).length < 7) {
    fieldErrors.phone = 'Please enter a valid phone number.';
  }
  if (!whatsapp || !isValidPhone(whatsapp) || normalizePhoneDigits(whatsapp).length < 7) {
    fieldErrors.whatsapp = 'Please enter a valid WhatsApp number.';
  }
  if (!address || address.length < 4) {
    fieldErrors.address = 'Street / Home address is required.';
  }
  if (!country || country.length < 2) {
    fieldErrors.country = 'Please select or enter your country.';
  }
  if (!province || province.length < 1) {
    fieldErrors.province = 'Please select or enter your state / province.';
  }
  if (!city || city.length < 2) {
    fieldErrors.city = 'Please select or enter your city.';
  }
  if (!password || password.length < 6 || password.length > 128) {
    fieldErrors.password = 'Password must be between 6 and 128 characters.';
  }
  if (confirmPassword !== null && confirmPassword !== password) {
    fieldErrors.confirm_password = 'Password and Confirm Password do not match.';
  }

  const docDigits = docNumber.replace(/[^0-9A-Za-z]/g, '');
  if (!docDigits || docDigits.length < 7) {
    fieldErrors.doc_number = 'Valid CNIC or Bay-Form number is required.';
  }

  if (!termsAccepted) {
    fieldErrors.terms_accepted = 'You must confirm identity authenticity and accept the institute terms before submitting.';
  }

  if (role === 'STUDENT' && body?.course_id !== undefined && body?.course_id !== '') {
    const cid = safePositiveInt(body.course_id, 0, 9999);
    if (!cid || !findCourseById(cid)) {
      fieldErrors.course_id = 'Selected course was not found.';
    }
  }

  // Strict referral/promo code check (only fail if code was entered and invalid)
  const refCheck = resolveReferralOrPromo(refCode, role);
  if (!refCheck.valid) {
    fieldErrors.referral_code = refCheck.error;
  }

  if (Object.keys(fieldErrors).length > 0) {
    const firstMsg = Object.values(fieldErrors)[0];
    return { ok: false, status: 400, message: firstMsg, fieldErrors };
  }

  // Duplicate email or phone check
  if (db.users.some((u) => u.email.toLowerCase() === email)) {
    return {
      ok: false,
      status: 409,
      message: 'An application or account with this email already exists.',
      fieldErrors: { email: 'Email is already registered.' }
    };
  }
  const normDigits = normalizePhoneDigits(phone);
  if (normDigits && db.users.some((u) => normalizePhoneDigits(u.phone) === normDigits)) {
    return {
      ok: false,
      status: 409,
      message: 'An application or account with this phone number already exists.',
      fieldErrors: { phone: 'Phone number is already registered.' }
    };
  }

  // OTP policy verification
  const flowKey = role === 'AGENT' ? 'agent_registration' : 'student_registration';
  const otpRequired = isOtpRequiredForFlow(req, flowKey);
  const otpProofToken = sanitizeText(body?.otp_proof_token, 1200);
  const proof = otpProofToken ? verifySessionToken(otpProofToken) : null;
  const normPhone = phone.replace(/\s+/g, '');
  const normWa = whatsapp.replace(/\s+/g, '');
  const verifiedChannel = proof && proof.typ === 'SIGNUP_OTP_PROOF' ? String(proof.channel || '') : '';
  const otpVerified = Boolean(
    proof && proof.typ === 'SIGNUP_OTP_PROOF' && (
      (verifiedChannel === 'EMAIL' && proof.target === email)
      || (verifiedChannel === 'PHONE' && proof.target === normPhone)
      || (verifiedChannel === 'WHATSAPP' && proof.target === normWa)
      || (!verifiedChannel && proof.email === email && proof.phone === normPhone && proof.whatsapp === normWa)
    )
  );
  if (otpRequired && !otpVerified) {
    return {
      ok: false,
      status: 400,
      message: 'OTP verification is enabled for registration. Please verify your Email, SMS, or WhatsApp code first.',
      fieldErrors: { otp: 'OTP verification is required before submission.' },
      code: 'OTP_REQUIRED'
    };
  }
  if (otpProofToken && !otpVerified) {
    return {
      ok: false,
      status: 400,
      message: 'OTP verification expired or contact details changed. Please re-verify your selected OTP.',
      fieldErrors: { otp: 'OTP expired or contact details changed.' },
      code: 'OTP_REQUIRED'
    };
  }

  const secProfile = getHostSecurityProfile(req);
  const docHash = sha256(docDigits);

  return {
    ok: true,
    cleanData: {
      role,
      fullName,
      fatherName,
      gender,
      dob,
      email,
      phone,
      whatsapp,
      address,
      city,
      province,
      country,
      password,
      docType,
      docNumber,
      docHash,
      photoName: sanitizeText(body?.photo_name, 120) || 'applicant_photo.jpg',
      frontName: sanitizeText(body?.front_name, 120) || 'doc_front.jpg',
      backName: docType === 'CNIC' ? (sanitizeText(body?.back_name, 120) || 'doc_back.jpg') : null,
      refCheck,
      otpVerified,
      verifiedChannel,
      enableTwoFactor: body?.enable_two_factor !== undefined ? Boolean(body.enable_two_factor) : secProfile.is_hosted_domain,
      useSignupCredits: Boolean(body?.use_signup_credits),
      guardianName: sanitizeText(body?.guardian_name, 120),
      guardianPhone: sanitizeText(body?.guardian_phone, 32),
      isMinor: Boolean(body?.is_minor) || docType === 'BAY_FORM',
      otpSkippedLocal: !otpVerified && !otpRequired
    }
  };
}
