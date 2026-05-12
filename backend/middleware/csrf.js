'use strict';

const crypto = require('crypto');

const isProd = process.env.NODE_ENV === 'production';

function generateCsrfToken() {
    return crypto.randomBytes(32).toString('hex');
}

function getCsrfCookieOptions() {
    return {
        httpOnly: false,  // JS oxumalıdır (patchFetch üçün)
        secure: isProd,
        sameSite: isProd ? 'strict' : 'lax',
        maxAge: 24 * 60 * 60 * 1000,
        path: '/'
    };
}

// POST/PUT/PATCH/DELETE: header == cookie yoxlanır
function csrfMiddleware(req, res, next) {
    if (/^(GET|HEAD|OPTIONS)$/i.test(req.method)) return next();
    const cookieVal = req.cookies && req.cookies.csrf_token;
    const headerVal = req.headers['x-csrf-token'];
    if (!cookieVal || !headerVal || cookieVal !== headerVal) {
        return res.status(403).json({ error: 'CSRF yoxlaması uğursuz oldu', code: 'CSRF_INVALID' });
    }
    next();
}

module.exports = { generateCsrfToken, getCsrfCookieOptions, csrfMiddleware };
