import jwt from 'jsonwebtoken';

const JWT_SECRET = process.env.JWT_SECRET || 'uandwelabs_jwt_secret_key_2026_super_secure';
export const AUTH_COOKIE_NAME = 'uandwe_session';

function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        cookies[key] = decodeURIComponent(val);
      } catch {
        cookies[key] = val;
      }
    }
  }
  return cookies;
}

function getCookieOptions(req) {
  const isHttps =
    req?.secure ||
    req?.headers?.['x-forwarded-proto'] === 'https' ||
    process.env.NODE_ENV === 'production' ||
    process.env.VERCEL === '1';

  return {
    httpOnly: true,
    secure: Boolean(isHttps),
    sameSite: 'lax',
    path: '/',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  };
}

export function setAuthCookie(req, res, token) {
  res.cookie(AUTH_COOKIE_NAME, token, getCookieOptions(req));
}

export function clearAuthCookie(req, res) {
  const opts = getCookieOptions(req);
  res.clearCookie(AUTH_COOKIE_NAME, {
    httpOnly: opts.httpOnly,
    secure: opts.secure,
    sameSite: opts.sameSite,
    path: opts.path,
  });
}

/**
 * Middleware to verify JWT token from HttpOnly cookie or Authorization header
 */
export function verifyToken(req, res, next) {
  const cookies = parseCookies(req.headers.cookie);
  let token = cookies[AUTH_COOKIE_NAME];

  if (!token) {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.split(' ')[1];
    }
  }

  if (!token) {
    return res.status(401).json({
      success: false,
      message: 'Access denied. No authorization token provided.',
    });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    next();
  } catch (error) {
    return res.status(403).json({
      success: false,
      message: 'Invalid or expired token.',
      error: error.message,
    });
  }
}

/**
 * Optional JWT verification: attaches req.user if valid, otherwise continues anonymously
 */
export function optionalVerifyToken(req, res, next) {
  const cookies = parseCookies(req.headers.cookie);
  let token = cookies[AUTH_COOKIE_NAME];

  if (!token) {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.split(' ')[1];
    }
  }

  if (token) {
    try {
      req.user = jwt.verify(token, JWT_SECRET);
    } catch {
      req.user = null;
    }
  } else {
    req.user = null;
  }

  next();
}

const VALID_ADMIN_PASSCODES = (process.env.ADMIN_PASSCODES || 'uandwe2026,admin')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

/**
 * Admin Passcode Validation Middleware for Admin-only endpoints
 */
export function requireAdminPasscode(req, res, next) {
  const passcode =
    req.headers['x-admin-passcode'] ||
    req.body?.passcode ||
    req.query?.passcode;

  if (!passcode || !VALID_ADMIN_PASSCODES.includes(passcode.toString().trim())) {
    return res.status(401).json({
      success: false,
      message: 'Unauthorized: Valid Admin Passcode required.',
    });
  }

  next();
}

/**
 * Generate a JWT token for a user
 */
export function generateToken(payload) {
  return jwt.sign(payload, JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
  });
}



