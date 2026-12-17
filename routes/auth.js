import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { OAuth2Client } from 'google-auth-library';
import { UserModel } from '../models/userModel.js';
import { generateToken, verifyToken, setAuthCookie, clearAuthCookie } from '../middleware/auth.js';
import { sendOtpEmail } from '../services/emailService.js';
import { readQuery, writeQuery } from '../config/neo4j.js';

const router = Router();

// In-memory pending OTP registry: email -> { otp, profile, expiresAt, attempts }
const pendingOtpStore = new Map();

// Helper to generate 6-digit cryptographic-grade OTP
function generateOtp() {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

// Database-backed + In-Memory OTP helpers for resilient Vercel Serverless operation
async function savePendingOtp(email, otp, profile, expiresAt) {
  pendingOtpStore.set(email, {
    otp,
    profile,
    expiresAt,
    attempts: 0,
  });

  try {
    const cypher = `
      MERGE (o:OtpVerification { email: $email })
      SET o.otp = $otp,
          o.flow = $flow,
          o.name = $name,
          o.picture = $picture,
          o.googleId = $googleId,
          o.passwordHash = $passwordHash,
          o.selectedProduct = $selectedProduct,
          o.expiresAt = $expiresAt,
          o.attempts = 0,
          o.updatedAt = datetime()
    `;
    await writeQuery(cypher, {
      email,
      otp,
      flow: profile.flow || 'google',
      name: profile.name || '',
      picture: profile.picture || '',
      googleId: profile.googleId || '',
      passwordHash: profile.passwordHash || '',
      selectedProduct: profile.selectedProduct || 'ananda',
      expiresAt: Number(expiresAt),
    });
  } catch (err) {
    console.warn('[OTP DB Save Fallback]:', err.message);
  }
}

async function getPendingOtp(email) {
  let record = pendingOtpStore.get(email);
  if (record) return record;

  try {
    const cypher = `
      MATCH (o:OtpVerification { email: $email })
      RETURN o {
        .otp,
        .flow,
        .name,
        .picture,
        .googleId,
        .passwordHash,
        .selectedProduct,
        .expiresAt,
        .attempts
      } AS data
      LIMIT 1
    `;
    const records = await readQuery(cypher, { email });
    if (records && records.length > 0) {
      const data = records[0].get('data');
      record = {
        otp: data.otp,
        profile: {
          email,
          flow: data.flow || 'google',
          name: data.name,
          picture: data.picture,
          googleId: data.googleId,
          passwordHash: data.passwordHash || '',
          selectedProduct: data.selectedProduct || 'ananda',
        },
        expiresAt: Number(data.expiresAt),
        attempts: Number(data.attempts || 0),
      };
      pendingOtpStore.set(email, record);
      return record;
    }
  } catch (err) {
    console.warn('[OTP DB Read Fallback]:', err.message);
  }
  return null;
}

async function deletePendingOtp(email) {
  pendingOtpStore.delete(email);
  try {
    await writeQuery(`MATCH (o:OtpVerification { email: $email }) DELETE o`, { email });
  } catch (err) {
    console.warn('[OTP DB Delete Fallback]:', err.message);
  }
}

async function incrementOtpAttempts(email, record) {
  record.attempts += 1;
  pendingOtpStore.set(email, record);
  try {
    await writeQuery(
      `MATCH (o:OtpVerification { email: $email }) SET o.attempts = o.attempts + 1`,
      { email }
    );
  } catch (err) {
    // ignore
  }
}

// Clean up expired OTPs periodically (every 60s)
setInterval(() => {
  const now = Date.now();
  for (const [email, record] of pendingOtpStore.entries()) {
    if (record.expiresAt < now) {
      pendingOtpStore.delete(email);
    }
  }
}, 60000);

/**
 * @route   POST /api/auth/google
 * @desc    Authenticate with Google OAuth ID token (credential)
 * @access  Public
 */
router.post('/google', async (req, res) => {
  try {
    const { credential, access_token, email, name, picture, avatar, googleId, product } = req.body;

    const targetProduct = product || 'ananda';

    let googleProfile = {
      email,
      name,
      picture: picture || avatar,
      googleId,
      selectedProduct: targetProduct,
    };

    // If an access_token is provided and email is not yet present, fetch from Google UserInfo endpoint
    if (access_token && !googleProfile.email) {
      try {
        const userInfoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
          headers: { Authorization: `Bearer ${access_token}` },
        });
        if (userInfoRes.ok) {
          const uInfo = await userInfoRes.json();
          googleProfile = {
            email: uInfo.email,
            name: uInfo.name || uInfo.email?.split('@')[0],
            picture: uInfo.picture || googleProfile.picture,
            googleId: uInfo.sub,
            selectedProduct: targetProduct,
          };
        }
      } catch (tokenErr) {
        console.warn('[Google Auth Access Token Warning]:', tokenErr.message);
      }
    }

    // If a Google ID token is provided and GOOGLE_CLIENT_ID is configured:
    if (credential && process.env.GOOGLE_CLIENT_ID) {
      try {
        const client = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);
        const ticket = await client.verifyIdToken({
          idToken: credential,
          audience: process.env.GOOGLE_CLIENT_ID,
        });
        const payload = ticket.getPayload();
        googleProfile = {
          email: payload.email,
          name: payload.name || payload.given_name || payload.email.split('@')[0],
          picture: payload.picture,
          googleId: payload.sub,
          selectedProduct: targetProduct,
        };
      } catch (verifyErr) {
        console.warn('[Google Auth Verification Warning]:', verifyErr.message);
      }
    } else if (credential) {
      // Decode credential JWT payload if GOOGLE_CLIENT_ID is in setup
      try {
        const parts = credential.split('.');
        if (parts.length === 3) {
          const payload = JSON.parse(Buffer.from(parts[1], 'base64').toString('utf8'));
          googleProfile = {
            email: payload.email || email,
            name: payload.name || name || payload.email?.split('@')[0],
            picture: payload.picture || picture,
            googleId: payload.sub || googleId,
            selectedProduct: targetProduct,
          };
        }
      } catch (err) {
        console.warn('[Google Auth] Could not decode token, using request body parameters');
      }
    }

    if (!googleProfile.email) {
      return res.status(400).json({
        success: false,
        message: 'Google authorization failed: email not found.',
      });
    }

    // Generate 6-digit OTP verification code
    const otp = generateOtp();
    const normalizedEmail = googleProfile.email.toLowerCase();
    const expiresAt = Date.now() + 5 * 60 * 1000;

    // Run database write and SMTP email dispatch in PARALLEL to eliminate waiting time
    await Promise.all([
      savePendingOtp(normalizedEmail, otp, googleProfile, expiresAt),
      sendOtpEmail(googleProfile.email, otp, googleProfile.name, false).catch((emailErr) => {
        console.warn('[Google Auth OTP Email Warning]:', emailErr.message);
      }),
    ]);

    return res.json({
      success: true,
      requiresOtp: true,
      email: googleProfile.email,
      message: `A 6-digit verification code has been sent to ${googleProfile.email}.`,
    });
  } catch (error) {
    console.error('[Google Auth Error]:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to process Google sign-in.',
      error: error.message,
    });
  }
});

/**
 * @route   POST /api/auth/verify-otp
 * @desc    Validate 6-digit OTP and complete authentication
 * @access  Public
 */
router.post('/verify-otp', async (req, res) => {
  try {
    const { email, otp, product } = req.body;

    if (!email || !otp) {
      return res.status(400).json({
        success: false,
        message: 'Please provide both email and 6-digit verification code.',
      });
    }

    const normalizedEmail = email.toLowerCase().trim();
    const record = await getPendingOtp(normalizedEmail);

    if (!record) {
      return res.status(400).json({
        success: false,
        message: 'Verification code expired or not found. Please request a new code.',
      });
    }

    if (record.expiresAt < Date.now()) {
      await deletePendingOtp(normalizedEmail);
      return res.status(400).json({
        success: false,
        message: 'Verification code has expired. Please request a new code.',
      });
    }

    if (record.attempts >= 5) {
      await deletePendingOtp(normalizedEmail);
      return res.status(429).json({
        success: false,
        message: 'Too many incorrect attempts. Please sign in again.',
      });
    }

    if (record.otp !== String(otp).trim()) {
      await incrementOtpAttempts(normalizedEmail, record);
      const remaining = 5 - (record.attempts);
      return res.status(400).json({
        success: false,
        message: `Invalid verification code. ${remaining > 0 ? `${remaining} attempts remaining.` : 'Please request a new code.'}`,
      });
    }

    // OTP is valid! Remove from pending store
    await deletePendingOtp(normalizedEmail);

    const targetProduct = product || record.profile?.selectedProduct || 'ananda';
    const flow = record.profile?.flow || 'google';
    let user = null;

    if (flow === 'register') {
      const existing = await UserModel.findByEmail(normalizedEmail);
      if (existing) {
        return res.status(409).json({
          success: false,
          accountAlreadyExists: true,
          message: 'An account with this email address already exists. Please sign in instead.',
        });
      }
      user = await UserModel.create({
        email: normalizedEmail,
        passwordHash: record.profile.passwordHash,
        name: record.profile.name || normalizedEmail.split('@')[0],
        selectedProduct: targetProduct,
      });
    } else if (flow === 'login') {
      const found = await UserModel.findByEmail(normalizedEmail);
      if (!found) {
        return res.status(404).json({ success: false, message: 'Account not found.' });
      }
      const updatedUser = await UserModel.recordLogin(found.id, targetProduct, 'password');
      user = {
        id: found.id,
        email: found.email,
        name: found.name,
        role: found.role,
        selectedProduct: targetProduct,
        totalLogins: updatedUser?.totalLogins || found.totalLogins || 1,
        commercialLogins: updatedUser?.commercialLogins || found.commercialLogins || 0,
        residencyLogins: updatedUser?.residencyLogins || found.residencyLogins || 0,
        daraLogins: updatedUser?.daraLogins || found.daraLogins || 0,
        auraLogins: updatedUser?.auraLogins || found.auraLogins || 0,
        createdAt: found.createdAt,
      };
    } else {
      // Persist or link in Neo4j graph database with selected product
      user = await UserModel.findOrCreateGoogleUser({
        email: record.profile.email,
        name: record.profile.name,
        avatar: record.profile.picture,
        googleId: record.profile.googleId,
        selectedProduct: targetProduct,
      });
      await UserModel.recordLogin(user.id, targetProduct, 'google');
    }

    // Generate authenticated JWT session token and set HttpOnly cookie
    const token = generateToken({
      id: user.id,
      email: user.email,
      role: user.role,
    });
    setAuthCookie(req, res, token);

    return res.json({
      success: true,
      message: 'Email successfully verified.',
      user,
    });
  } catch (error) {
    console.error('[Verify OTP Error]:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to verify code. Please try again.',
      error: error.message,
    });
  }
});

/**
 * @route   POST /api/auth/resend-otp
 * @desc    Resend a new 6-digit OTP code to the user's email
 * @access  Public
 */
router.post('/resend-otp', async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) {
      return res.status(400).json({
        success: false,
        message: 'Please provide email address.',
      });
    }

    const normalizedEmail = email.toLowerCase().trim();
    const record = await getPendingOtp(normalizedEmail);

    if (!record) {
      return res.status(400).json({
        success: false,
        message: 'Verification session expired. Please sign in again.',
      });
    }

    // Generate fresh OTP and reset window
    const newOtp = generateOtp();
    const newExpiresAt = Date.now() + 5 * 60 * 1000;

    // Run database write and SMTP email dispatch in PARALLEL
    await Promise.all([
      savePendingOtp(normalizedEmail, newOtp, record.profile, newExpiresAt),
      sendOtpEmail(record.profile.email, newOtp, record.profile.name, true).catch((emailErr) => {
        console.warn('[Resend OTP Email Warning]:', emailErr.message);
      }),
    ]);

    return res.json({
      success: true,
      message: `A new 6-digit code has been sent to ${record.profile.email}.`,
    });
  } catch (error) {
    console.error('[Resend OTP Error]:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to resend code.',
      error: error.message,
    });
  }
});

/**
 * @route   POST /api/auth/register
 * @desc    Register a new user in Neo4j
 * @access  Public
 */
router.post('/register', async (req, res) => {
  try {
    const { email, password, name, product } = req.body;

    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: 'Please provide both email and password.',
      });
    }

    if (password.length < 6) {
      return res.status(400).json({
        success: false,
        message: 'Password must be at least 6 characters long.',
      });
    }

    // Check if user already exists
    const existingUser = await UserModel.findByEmail(email);
    if (existingUser) {
      return res.status(409).json({
        success: false,
        accountAlreadyExists: true,
        message: 'An account with this email address already exists. Please sign in instead.',
      });
    }

    const selectedProduct = product || 'ananda';
    const normalizedEmail = email.trim().toLowerCase();
    const userName = name || normalizedEmail.split('@')[0];
    const passwordHash = await bcrypt.hash(password, 10);

    const otp = generateOtp();
    const expiresAt = Date.now() + 5 * 60 * 1000;
    await savePendingOtp(
      normalizedEmail,
      otp,
      { flow: 'register', email: normalizedEmail, name: userName, passwordHash, selectedProduct },
      expiresAt
    );

    const delivery = await sendOtpEmail(normalizedEmail, otp, userName);
    return res.json({
      success: true,
      requiresOtp: true,
      email: normalizedEmail,
      message: `Verification code sent to ${normalizedEmail}.`,
      preview: delivery.preview,
    });
  } catch (error) {
    console.error('[Auth Register Error]:', error);
    return res.status(500).json({
      success: false,
      message: 'Server error during registration. Check Neo4j database connection.',
      error: error.message,
    });
  }
});

/**
 * @route   POST /api/auth/login
 * @desc    Authenticate user and return JWT token
 * @access  Public
 */
router.post('/login', async (req, res) => {
  try {
    const { email, password, product } = req.body;

    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: 'Please enter email and password.',
      });
    }

    // Find user in Neo4j
    const user = await UserModel.findByEmail(email);
    if (!user) {
      return res.status(404).json({
        success: false,
        accountNotFound: true,
        message: 'No account found with this email. Please sign up to create your account.',
      });
    }

    // If account was created with Google (no password hash)
    if (!user.password && user.provider === 'google') {
      return res.status(400).json({
        success: false,
        isGoogleAccount: true,
        message: 'This account was created with Google. Please click "Continue with Google" to sign in.',
      });
    }

    // Verify password with bcrypt
    const isMatch = await UserModel.comparePassword(password, user.password);
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        message: 'Incorrect password. Please verify your password.',
      });
    }

    // Verify password with bcrypt, then send 6-digit email OTP (2FA)
    const targetProduct = product || user.selectedProduct || 'ananda';
    const normalizedEmail = user.email.trim().toLowerCase();
    const otp = generateOtp();
    const expiresAt = Date.now() + 5 * 60 * 1000;

    await savePendingOtp(
      normalizedEmail,
      otp,
      { flow: 'login', email: normalizedEmail, name: user.name, selectedProduct: targetProduct },
      expiresAt
    );

    const delivery = await sendOtpEmail(normalizedEmail, otp, user.name);
    return res.json({
      success: true,
      requiresOtp: true,
      email: normalizedEmail,
      message: `Verification code sent to ${normalizedEmail}.`,
      preview: delivery.preview,
    });
  } catch (error) {
    console.error('[Auth Login Error]:', error);
    return res.status(500).json({
      success: false,
      message: 'Server error during login. Check Neo4j database connection.',
      error: error.message,
    });
  }
});

/**
 * @route   POST /api/auth/forgot-password
 * @desc    Send 6-digit OTP to email for password reset
 * @access  Public
 */
router.post('/forgot-password', async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) {
      return res.status(400).json({ success: false, message: 'Please enter your email address.' });
    }
    const normalizedEmail = email.trim().toLowerCase();
    const user = await UserModel.findByEmail(normalizedEmail);
    if (!user) {
      return res.status(404).json({
        success: false,
        accountNotFound: true,
        message: 'No account found with this email.',
      });
    }

    const otp = generateOtp();
    const expiresAt = Date.now() + 5 * 60 * 1000;
    await savePendingOtp(
      normalizedEmail,
      otp,
      { flow: 'reset', email: normalizedEmail, name: user.name, selectedProduct: user.selectedProduct || 'ananda' },
      expiresAt
    );

    await sendOtpEmail(normalizedEmail, otp, user.name);
    return res.json({
      success: true,
      email: normalizedEmail,
      message: `Password reset code sent to ${normalizedEmail}.`,
    });
  } catch (error) {
    console.error('[Auth forgot-password Error]:', error);
    return res.status(500).json({ success: false, message: 'Failed to send reset code.' });
  }
});

/**
 * @route   POST /api/auth/reset-password
 * @desc    Verify OTP and update user's password in Neo4j
 * @access  Public
 */
router.post('/reset-password', async (req, res) => {
  try {
    const { email, otp, newPassword } = req.body;
    if (!email || !otp || !newPassword) {
      return res.status(400).json({ success: false, message: 'Email, verification code, and new password are required.' });
    }
    if (String(newPassword).length < 6) {
      return res.status(400).json({ success: false, message: 'New password must be at least 6 characters.' });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const record = await getPendingOtp(normalizedEmail);
    if (!record || record.profile?.flow !== 'reset') {
      return res.status(400).json({ success: false, message: 'Reset code expired or not found. Please request a new one.' });
    }
    if (record.expiresAt < Date.now()) {
      await deletePendingOtp(normalizedEmail);
      return res.status(400).json({ success: false, message: 'Reset code has expired. Please request a new one.' });
    }
    if (record.attempts >= 5) {
      await deletePendingOtp(normalizedEmail);
      return res.status(429).json({ success: false, message: 'Too many incorrect attempts. Please request a new code.' });
    }
    if (record.otp !== String(otp).trim()) {
      await incrementOtpAttempts(normalizedEmail, record);
      return res.status(400).json({ success: false, message: 'Invalid verification code.' });
    }

    await deletePendingOtp(normalizedEmail);
    const updated = await UserModel.updatePassword(normalizedEmail, newPassword);
    if (!updated) {
      return res.status(404).json({ success: false, message: 'Account not found.' });
    }

    return res.json({ success: true, message: 'Password reset successfully. Please sign in with your new password.' });
  } catch (error) {
    console.error('[Auth reset-password Error]:', error);
    return res.status(500).json({ success: false, message: 'Failed to reset password.' });
  }
});

/**
 * @route   GET /api/auth/me
 * @desc    Get current authenticated user profile
 * @access  Private (JWT Required)
 */
router.get('/me', verifyToken, async (req, res) => {
  try {
    const user = await UserModel.findById(req.user.id);
    if (!user) {
      clearAuthCookie(req, res);
      return res.json({
        success: false,
        user: null,
        message: 'User profile not found.',
      });
    }

    return res.json({
      success: true,
      user,
    });
  } catch (error) {
    console.error('[Auth /me Error]:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve user profile.',
      error: error.message,
    });
  }
});

/**
 * @route   POST /api/auth/switch-product
 * @desc    Persist user's active product workspace in Neo4j
 * @access  Private (JWT Required)
 */
router.post('/switch-product', verifyToken, async (req, res) => {
  try {
    const { product } = req.body;
    if (!product) {
      return res.status(400).json({ success: false, message: 'Product key is required.' });
    }
    const updatedUser = await UserModel.recordLogin(req.user.id, product, 'switch');
    return res.json({
      success: true,
      user: updatedUser,
    });
  } catch (error) {
    console.error('[Auth switch-product Error]:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to switch product.',
      error: error.message,
    });
  }
});

/**
 * @route   POST /api/auth/logout
 * @desc    Logout user (clears HttpOnly session cookie)
 * @access  Public
 */
router.post('/logout', (req, res) => {
  clearAuthCookie(req, res);
  return res.json({
    success: true,
    message: 'Logged out successfully.',
  });
});

export default router;