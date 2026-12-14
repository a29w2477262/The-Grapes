import { db, findUserById, appendAuditLog } from './db.js';
import { parseCookies, verifySessionToken, sanitizeText } from './security.js';

const COOKIE_NAME = 'tgi_session';

export const RBAC_PERMISSION_CATALOG = {
  dashboard: ['view', 'manage'],
  students: ['view', 'create', 'edit', 'delete', 'restore', 'export'],
  teachers: ['view', 'create', 'edit', 'delete', 'restore', 'approve'],
  agents: ['view', 'create', 'edit', 'delete', 'restore', 'approve'],
  others: ['view', 'create', 'edit', 'delete', 'restore'],
  jobs: ['view', 'create', 'edit', 'delete', 'restore', 'approve'],
  employers: ['view', 'create', 'edit', 'delete', 'restore'],
  candidates: ['view', 'edit', 'approve', 'export'],
  interviews: ['view', 'create', 'edit', 'delete'],
  courses: ['view', 'create', 'edit', 'delete', 'restore'],
  services: ['view', 'create', 'edit', 'delete', 'restore', 'manage'],
  hero: ['view', 'create', 'edit', 'delete', 'restore', 'manage'],
  media: ['view', 'create', 'edit', 'delete', 'restore', 'approve', 'manage'],
  lectures: ['view', 'create', 'edit', 'delete', 'restore', 'manage'],
  seminars: ['view', 'create', 'edit', 'delete', 'restore'],
  scholarships: ['view', 'edit', 'approve', 'delete', 'restore'],
  crm: ['view', 'create', 'edit', 'delete', 'restore'],
  policies: ['view', 'create', 'edit', 'delete', 'restore', 'manage'],
  promotions: ['view', 'create', 'edit', 'delete', 'restore'],
  campaigns: ['view', 'create', 'edit', 'delete', 'restore'],
  history: ['view', 'edit', 'export'],
  finance: ['view', 'create', 'edit', 'approve', 'export'],
  support: ['view', 'reply', 'edit', 'delete'],
  chat: ['view', 'reply', 'manage'],
  mobile_api: ['view', 'create', 'edit', 'delete', 'manage'],
  email_otp: ['view', 'edit', 'manage'],
  rbac: ['view', 'create', 'edit', 'delete', 'manage'],
  backups: ['view', 'create', 'delete', 'manage'],
  updates: ['view', 'manage'],
  admissions: ['view', 'approve', 'edit', 'delete'],
  users: ['view', 'create', 'edit', 'delete', 'restore'],
  faculty: ['view', 'create', 'edit', 'approve'],
  exports: ['view', 'export']
};

const PERM_ALIAS_MAP = {
  admissions: ['students', 'agents', 'others'],
  users: ['students', 'teachers', 'agents', 'others'],
  faculty: ['teachers'],
  security_rbac: ['rbac', 'history'],
  campaigns: ['announcements', 'popups', 'hero'],
  courses: ['lectures', 'batches'],
  media: ['lectures'],
  jobs: ['employers', 'candidates', 'interviews']
};

export function getAuthUserFromRequest(req) {
  const cookies = parseCookies(req.headers.cookie);
  let token = cookies[COOKIE_NAME];
  if (!token) {
    const auth = req.get('authorization') || '';
    if (auth.startsWith('Bearer ')) token = auth.slice(7).trim();
  }
  const payload = verifySessionToken(token);
  if (!payload || !payload.uid || payload.typ) return null;
  const user = findUserById(payload.uid);
  if (!user || user.status !== 'ACTIVE') return null;
  return user;
}

export function getAdminRoleObject(user) {
  if (!user || user.role !== 'ADMIN') return null;
  const roleKey = user.admin_role_key || (user.id === 1 ? 'SUPER_ADMIN' : 'SUPER_ADMIN');
  return (db.admin_roles || []).find((r) => r.role_key === roleKey) || null;
}

export function getAdminEffectivePermissions(user) {
  if (!user || user.role !== 'ADMIN') return [];
  const roleObj = getAdminRoleObject(user);
  if (!roleObj) {
    return user.id === 1 ? ['*'] : [];
  }
  return Array.isArray(roleObj.permissions) ? roleObj.permissions : [];
}

export function hasAdminPermission(user, permKey, action = null) {
  if (!user || user.role !== 'ADMIN') return false;
  const perms = getAdminEffectivePermissions(user);
  if (perms.includes('*')) return true;

  const target = String(permKey || '').trim();
  if (!target) return true;
  if (target === '*') return false;

  const checkDirect = (moduleName) => {
    if (perms.includes(moduleName) || perms.includes(`${moduleName}:*`)) return true;
    if (action && perms.includes(`${moduleName}:${action}`)) return true;
    return false;
  };

  if (checkDirect(target)) return true;

  // Backward-compatible coarse permissions (e.g., having 'users' satisfies 'students', etc.)
  for (const [parentKey, children] of Object.entries(PERM_ALIAS_MAP)) {
    if (children.includes(target) && checkDirect(parentKey)) return true;
  }
  return false;
}

export function requireAdminAuth(req, res, next) {
  const user = getAuthUserFromRequest(req);
  if (!user || user.role !== 'ADMIN') {
    return res.status(user ? 403 : 401).json({
      success: false,
      message: user ? 'Administrator access required.' : 'Authentication required.',
      data: null,
      errors: [user ? 'FORBIDDEN_ADMIN_ONLY' : 'UNAUTHORIZED']
    });
  }
  req.user = user;
  return next();
}

export function requireAdminPermission(permKey, action = null) {
  return (req, res, next) => {
    const user = getAuthUserFromRequest(req);
    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required.',
        data: null,
        errors: ['UNAUTHORIZED']
      });
    }
    if (user.role !== 'ADMIN' || !hasAdminPermission(user, permKey, action)) {
      appendAuditLog({
        actorId: user.id,
        action: 'RBAC_ACCESS_DENIED',
        targetTable: 'rbac',
        targetId: action ? `${permKey}:${action}` : permKey,
        details: { role: user.role, admin_role_key: user.admin_role_key || null, path: req.originalUrl },
        ipAddress: req.ip || 'unknown'
      });
      return res.status(403).json({
        success: false,
        message: `Permission "${action ? `${permKey}:${action}` : permKey}" is required for this operation.`,
        data: null,
        errors: ['FORBIDDEN_RBAC']
      });
    }
    req.user = user;
    return next();
  };
}

export function validatePrivilegeSafety({ actor, targetUser, nextRoleKey, nextPermissions }) {
  if (!actor || actor.role !== 'ADMIN') {
    return 'Only active administrators may change RBAC permissions.';
  }
  const isSuper = hasAdminPermission(actor, '*');
  if (!isSuper) {
    return 'Only Super Administrators can modify role definitions or admin role assignments.';
  }
  if (targetUser && targetUser.id === 1 && nextRoleKey && nextRoleKey !== 'SUPER_ADMIN') {
    return 'Principal Super Administrator account cannot be downgraded.';
  }
  if (targetUser && actor.id === targetUser.id && nextRoleKey && nextRoleKey !== (actor.admin_role_key || 'SUPER_ADMIN')) {
    return 'Administrators cannot alter their own assigned role to prevent self-escalation or lockout.';
  }
  if (Array.isArray(nextPermissions)) {
    const validModules = new Set(['*', ...Object.keys(RBAC_PERMISSION_CATALOG), 'security_rbac', 'announcements', 'popups', 'batches', 'lectures']);
    for (const p of nextPermissions) {
      const clean = sanitizeText(p, 60);
      const [mod] = clean.split(':');
      if (!validModules.has(mod)) {
        return `Unknown permission module: ${clean}`;
      }
    }
  }
  return null;
}
