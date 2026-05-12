'use strict';

const log          = require('../lib/logger');
const { verifyToken } = require('../lib/auth-utils');
const { userStore, sessionStore } = require('../lib/stores');

const isProd = process.env.NODE_ENV === 'production';

// Aktiv tokenlərin in-memory cache-i (server restart-da sessionStore-dan bərpa olunur)
const activeTokens = new Map();
// Eyni tokeni paralel yazmaqdan qoruyur
const _sessionWriteLocks = new Set();

const MAX_SESSIONS_PER_USER = 5;

function getAuthCookieOptions(maxAgeMs) {
    return {
        httpOnly: true,
        secure: isProd,
        sameSite: isProd ? 'strict' : 'lax',
        maxAge: maxAgeMs,
        path: '/'
    };
}

function getTokenFromRequest(req) {
    const cookieToken = req.cookies && req.cookies.auth_token;
    if (cookieToken) return cookieToken;
    const auth = req.headers.authorization;
    if (auth && auth.startsWith('Bearer ')) return auth.split(' ')[1];
    return null;
}

function pruneUserSessions(userId) {
    try {
        const sessions = sessionStore.find(s => s.userId === userId)
            .sort((a, b) => (a.expiresAt || 0) - (b.expiresAt || 0));
        if (sessions.length >= MAX_SESSIONS_PER_USER) {
            sessions.slice(0, sessions.length - MAX_SESSIONS_PER_USER + 1).forEach(s => {
                activeTokens.delete(s.token);
                try { sessionStore.deleteOne({ token: s.token }); } catch (_) {}
            });
        }
    } catch (e) { log.warn('pruneUserSessions xəta:', e?.message); }
}

function cleanExpiredSessions() {
    const now = Date.now();
    let cleaned = 0;
    for (const [token, data] of activeTokens) {
        if (data.expiresAt < now) { activeTokens.delete(token); cleaned++; }
    }
    try {
        sessionStore.find({}).filter(s => s.expiresAt <= now).forEach(s => {
            try { sessionStore.deleteOne({ token: s.token }); } catch (_) {}
            cleaned++;
        });
    } catch (_) {}
    if (cleaned > 0) log.info(`Session cleanup: ${cleaned} expired session(s) removed`);
}

// Startup: sessionStore-dan aktiv sessionları in-memory cache-ə bərpa et
function restoreActiveSessions() {
    try {
        const now = Date.now();
        const sessions = sessionStore.find({}).filter(s => s.expiresAt > now);
        sessions.forEach(s => {
            activeTokens.set(s.token, {
                userId: s.userId, username: s.username, role: s.role,
                firstName: s.firstName, lastName: s.lastName, email: s.email,
                phoneNumber: s.phoneNumber, isActive: s.isActive,
                createdAt: s.createdAt || now, expiresAt: s.expiresAt, lastLogin: s.lastLogin
            });
        });
        if (sessions.length) log.info(`Restored ${sessions.length} active session(s) from store`);
    } catch (e) { log.warn('Session restore failed:', e?.message); }
}

async function authMiddleware(req, res, next) {
    try {
        const token = getTokenFromRequest(req);
        if (!token) {
            return res.status(401).json({ success: false, error: 'Giriş tələb olunur', code: 'AUTH_REQUIRED' });
        }
        if (!verifyToken(token)) {
            return res.status(401).json({ success: false, error: 'Yanlış token', code: 'INVALID_TOKEN_FORMAT' });
        }

        let tokenData = activeTokens.get(token);
        if (!tokenData) {
            try {
                const doc = sessionStore.findOne({ token });
                if (doc) {
                    tokenData = {
                        userId: doc.userId, username: doc.username, role: doc.role,
                        firstName: doc.firstName, lastName: doc.lastName, email: doc.email,
                        phoneNumber: doc.phoneNumber, isActive: doc.isActive,
                        expiresAt: doc.expiresAt, lastLogin: doc.lastLogin
                    };
                    activeTokens.set(token, tokenData);
                }
            } catch (e) { log.warn('Session lookup failed:', e?.message); }
        }

        if (!tokenData) {
            return res.status(401).json({ success: false, error: 'Yanlış token', code: 'INVALID_TOKEN' });
        }

        const now = Date.now();
        if (tokenData.expiresAt < now) {
            activeTokens.delete(token);
            try { sessionStore.deleteOne({ token }); } catch (_) {}
            return res.status(401).json({ success: false, error: 'Session müddəti bitib, yenidən daxil olun', code: 'TOKEN_EXPIRED' });
        }

        // Sliding expiration — capped at 7-day absolute max from original login
        const absoluteMax = (tokenData.createdAt || now) + 7 * 24 * 60 * 60 * 1000;
        const slidingExpiry = now + 24 * 60 * 60 * 1000;
        const newExpiry = Math.min(slidingExpiry, absoluteMax);
        tokenData.expiresAt = newExpiry;
        activeTokens.set(token, tokenData);
        if (!_sessionWriteLocks.has(token)) {
            _sessionWriteLocks.add(token);
            setImmediate(() => {
                try { sessionStore.updateOne({ token }, { expiresAt: newExpiry }); } catch (_) {}
                _sessionWriteLocks.delete(token);
            });
        }

        req.user = tokenData;

        // Superadmin: userStore-dan real data oxu
        if (tokenData.role === 'superadmin') {
            const userId = tokenData.userId || tokenData.id;
            const superUser = userStore.findById(userId) || userStore.find(u => u.role === 'superadmin')[0];
            req.user = superUser
                ? { id: superUser._id, username: superUser.username, role: 'superadmin', firstName: superUser.firstName || 'Super', lastName: superUser.lastName || 'Admin', email: superUser.email || '', phoneNumber: superUser.phoneNumber || '', isActive: superUser.isActive }
                : { id: userId, username: tokenData.username, role: 'superadmin', firstName: tokenData.firstName || 'Super', lastName: tokenData.lastName || 'Admin', email: tokenData.email || '', phoneNumber: tokenData.phoneNumber || '', isActive: true };
            return next();
        }

        const userId = tokenData.userId || tokenData.id;
        const user = userStore.findById(userId);
        if (!user || user.blocked) {
            activeTokens.delete(token);
            return res.status(401).json({ error: 'İstifadəçi tapılmadı və ya bloklanıb' });
        }
        req.user = { id: user._id, username: user.username, role: user.role, firstName: user.firstName, lastName: user.lastName, email: user.email, phoneNumber: user.phoneNumber, isActive: user.isActive };
        next();
    } catch (e) {
        log.error('Auth middleware error:', e);
        res.status(500).json({ error: 'Server xətası' });
    }
}

const superAdminOnly = (req, res, next) => {
    if (req.user.role !== 'superadmin') {
        return res.status(403).json({ error: 'Bu əməliyyat üçün icazəniz yoxdur' });
    }
    next();
};

const adminOrSuper = (req, res, next) => {
    const role = (req.user && req.user.role || '').toLowerCase();
    if (role === 'admin' || role === 'superadmin') return next();
    return res.status(403).json({ error: 'Bu əməliyyat üçün icazəniz yoxdur' });
};

module.exports = {
    authMiddleware,
    superAdminOnly,
    adminOrSuper,
    getAuthCookieOptions,
    getTokenFromRequest,
    pruneUserSessions,
    cleanExpiredSessions,
    restoreActiveSessions,
    activeTokens,
};
