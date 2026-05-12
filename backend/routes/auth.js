'use strict';

const express = require('express');
const router  = express.Router();
const log     = require('../lib/logger');
const { generateToken, hashPasswordBcrypt, verifyPassword, safeUser } = require('../lib/auth-utils');
const { userStore, sessionStore } = require('../lib/stores');
const { authMiddleware, getAuthCookieOptions, getTokenFromRequest, pruneUserSessions, activeTokens } = require('../middleware/auth');
const { generateCsrfToken, getCsrfCookieOptions } = require('../middleware/csrf');
const fs   = require('fs-extra');
const path = require('path');

const isProd = process.env.NODE_ENV === 'production';

const SUPERADMIN_USERNAME = process.env.SUPERADMIN_USERNAME || 'superadmin';
const SUPERADMIN_ALIASES  = new Set([
    (SUPERADMIN_USERNAME || '').toLowerCase(),
    'superadmin',
]);

const SECURITY_LOG_FILE = path.join(__dirname, '..', 'data', 'security.log');

// Per-username brute-force lockout: 5 failures → 15 min block
const _failMap = new Map(); // username → { count, lockedUntil }
const LOCKOUT_MAX   = 5;
const LOCKOUT_MS    = 15 * 60 * 1000;

function checkLockout(username) {
    const entry = _failMap.get(username);
    if (!entry) return false;
    if (entry.lockedUntil && Date.now() < entry.lockedUntil) return true;
    if (entry.lockedUntil && Date.now() >= entry.lockedUntil) _failMap.delete(username);
    return false;
}

function recordFailure(username) {
    const entry = _failMap.get(username) || { count: 0, lockedUntil: null };
    entry.count++;
    if (entry.count >= LOCKOUT_MAX) entry.lockedUntil = Date.now() + LOCKOUT_MS;
    _failMap.set(username, entry);
}

function clearFailures(username) {
    _failMap.delete(username);
}

function securityLog(event, details = {}) {
    try {
        fs.appendFileSync(SECURITY_LOG_FILE,
            JSON.stringify({ ts: new Date().toISOString(), event, ...details }) + '\n', 'utf8');
    } catch (_) {}
}

async function loginHandler(req, res) {
    try {
        const { username, password, remember } = req.body || {};
        if (!username || !password) {
            return res.status(400).json({ success: false, error: 'İstifadəçi adı və şifrə tələb olunur', code: 'MISSING_CREDENTIALS' });
        }

        const normalizedUsername = username.trim().toLowerCase();
        log.info('Login attempt for user:', normalizedUsername);

        if (checkLockout(normalizedUsername)) {
            securityLog('LOGIN_LOCKED', { username: normalizedUsername, ip: req.ip });
            return res.status(429).json({ success: false, error: 'Çox sayda uğursuz cəhd. 15 dəqiqə sonra yenidən cəhd edin.', code: 'ACCOUNT_LOCKED' });
        }

        let user = userStore.findOneCI('username', normalizedUsername);
        if (!user && SUPERADMIN_ALIASES.has(normalizedUsername)) {
            user = userStore.find(u => u.role === 'superadmin')[0] || null;
        }

        if (!user) {
            recordFailure(normalizedUsername);
            securityLog('LOGIN_FAIL', { username: normalizedUsername, reason: 'user_not_found', ip: req.ip });
            return res.status(401).json({ success: false, error: 'Yanlış istifadəçi adı və ya şifrə', code: 'INVALID_CREDENTIALS' });
        }

        if (user.blocked) {
            return res.status(403).json({ success: false, error: 'Hesabınız bloklanıb. Zəhmət olmasa administratorla əlaqə saxlayın.', code: 'ACCOUNT_BLOCKED' });
        }

        const isValid = await verifyPassword(user, password);
        if (!isValid) {
            recordFailure(normalizedUsername);
            securityLog('LOGIN_FAIL', { username: normalizedUsername, reason: 'wrong_password', ip: req.ip });
            return res.status(401).json({ success: false, error: 'Yanlış istifadəçi adı və ya şifrə', code: 'INVALID_CREDENTIALS' });
        }

        clearFailures(normalizedUsername);

        // PBKDF2 → bcrypt avtomatik miqrasiya
        if (!String(user.passwordHash || '').startsWith('$2')) {
            hashPasswordBcrypt(password)
                .then(newHash => {
                    userStore.updateById(user._id, { passwordHash: newHash, salt: null });
                    securityLog('PBKDF2_MIGRATED', { username: user.username });
                    log.info(`[PBKDF2] ${user.username} bcrypt-ə miqrasiya edildi`);
                })
                .catch(e => log.warn('PBKDF2→bcrypt miqrasiya uğursuz:', e?.message));
        }

        const lastLogin = new Date();
        userStore.updateById(user._id, { lastLogin: lastLogin.toISOString() });

        const token = generateToken();
        const tokenExpiry = remember
            ? Date.now() + 30 * 24 * 60 * 60 * 1000
            : Date.now() + 24 * 60 * 60 * 1000;

        const sessionPayload = {
            userId: user._id, username: user.username.toLowerCase(), role: user.role,
            firstName: user.firstName, lastName: user.lastName, email: user.email,
            phoneNumber: user.phoneNumber, isActive: user.isActive,
            createdAt: Date.now(), expiresAt: tokenExpiry, lastLogin: lastLogin.toISOString()
        };

        pruneUserSessions(user._id);
        activeTokens.set(token, sessionPayload);
        try { sessionStore.insertOne({ token, ...sessionPayload }); } catch (e) { log.warn('Session create failed:', e?.message); }

        log.info('Uğurlu giriş:', normalizedUsername);
        securityLog('LOGIN_OK', { username: normalizedUsername, role: user.role, ip: req.ip });

        const cookieMaxAge = tokenExpiry - Date.now();
        res.cookie('auth_token', token, getAuthCookieOptions(cookieMaxAge));
        res.cookie('csrf_token', generateCsrfToken(), getCsrfCookieOptions());

        return res.json({
            success: true,
            token,
            user: {
                _id: user._id, username: user.username, role: user.role,
                firstName: user.firstName, lastName: user.lastName,
                email: user.email, phoneNumber: user.phoneNumber,
                isActive: user.isActive, lastLogin: lastLogin.toISOString()
            },
            expiresIn: cookieMaxAge
        });
    } catch (e) {
        log.error('Login error:', e);
        res.status(500).json({ success: false, error: 'Daxili server xətası', code: 'INTERNAL_SERVER_ERROR' });
    }
}

router.post('/login', loginHandler);

// GET /api/auth/me
router.get('/me', authMiddleware, (req, res) => {
    try {
        const user = userStore.findById(req.user.id);
        if (!user) return res.status(404).json({ error: 'İstifadəçi tapılmadı' });
        res.json(safeUser(user));
    } catch (e) {
        log.error('Get user info error:', e);
        res.status(500).json({ error: 'Server xətası' });
    }
});

// GET /api/auth/verify
router.get('/verify', authMiddleware, (req, res) => {
    res.json({ ok: true, user: req.user });
});

// POST /api/auth/logout  (also aliased via /api/logout in server.js)
async function handleLogout(req, res) {
    try {
        const token = getTokenFromRequest(req);
        if (token) {
            activeTokens.delete(token);
            try { sessionStore.deleteOne({ token }); } catch (_) {}
        }
        res.clearCookie('auth_token', { httpOnly: true, secure: isProd, sameSite: isProd ? 'strict' : 'lax', path: '/' });
        res.clearCookie('csrf_token', { path: '/' });
        securityLog('LOGOUT', { username: req.user?.username, ip: req.ip });
        res.json({ message: 'Uğurla çıxış edildi' });
    } catch (e) {
        log.error('Logout error:', e);
        res.status(500).json({ error: 'Server xətası' });
    }
}

router.post('/logout', authMiddleware, handleLogout);

// POST /api/auth/refresh
router.post('/refresh', authMiddleware, (req, res) => {
    try {
        const auth = req.headers.authorization || '';
        const oldToken = auth.startsWith('Bearer ') ? auth.split(' ')[1]
            : (req.cookies && req.cookies.auth_token) || '';

        if (!oldToken) return res.status(401).json({ error: 'Token tapılmadı' });

        let existing = activeTokens.get(oldToken);
        if (!existing) {
            try {
                const doc = sessionStore.findOne({ token: oldToken });
                if (doc) {
                    existing = { userId: doc.userId, username: doc.username, role: doc.role, firstName: doc.firstName, lastName: doc.lastName, email: doc.email, phoneNumber: doc.phoneNumber, isActive: doc.isActive, expiresAt: doc.expiresAt, lastLogin: doc.lastLogin };
                    activeTokens.set(oldToken, existing);
                }
            } catch (e) { log.warn('Session lookup (refresh) failed:', e?.message); }
        }
        if (!existing) return res.status(401).json({ error: 'Yanlış token' });

        const newToken    = generateToken();
        const tokenExpiry = Date.now() + 24 * 60 * 60 * 1000;
        const newPayload  = {
            userId: existing.userId || existing.id || (req.user && (req.user.userId || req.user.id)),
            username: existing.username || req.user?.username || '',
            role: existing.role || req.user?.role || 'user',
            firstName: existing.firstName || req.user?.firstName || '',
            lastName: existing.lastName || req.user?.lastName || '',
            email: existing.email || req.user?.email || '',
            phoneNumber: existing.phoneNumber || req.user?.phoneNumber || '',
            isActive: existing.isActive !== undefined ? existing.isActive : (req.user?.isActive !== false),
            expiresAt: tokenExpiry,
            lastLogin: existing.lastLogin || new Date().toISOString()
        };

        activeTokens.set(newToken, newPayload);
        activeTokens.delete(oldToken);
        try {
            sessionStore.deleteOne({ token: oldToken });
            sessionStore.insertOne({ token: newToken, ...newPayload });
        } catch (e) { log.warn('Session rotate failed:', e?.message); }

        const cookieMaxAge = tokenExpiry - Date.now();
        res.cookie('auth_token', newToken, getAuthCookieOptions(cookieMaxAge));
        res.cookie('csrf_token', generateCsrfToken(), getCsrfCookieOptions());

        return res.json({
            success: true,
            token: newToken,
            user: { _id: newPayload.userId, username: (newPayload.username || '').toLowerCase(), role: newPayload.role, firstName: newPayload.firstName, lastName: newPayload.lastName, email: newPayload.email, phoneNumber: newPayload.phoneNumber, isActive: newPayload.isActive },
            expiresIn: cookieMaxAge
        });
    } catch (e) {
        log.error('Auth refresh error:', e);
        res.status(500).json({ error: 'Server xətası' });
    }
});

module.exports = { router, loginHandler, handleLogout, securityLog, SUPERADMIN_USERNAME, SUPERADMIN_ALIASES };
