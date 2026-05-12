'use strict';

const crypto  = require('crypto');
const bcrypt  = require('bcryptjs');
const log     = require('./logger');

// TOKEN_SECRET: produksiyada mütləq env-dən gəlməlidir
function getSecret() {
    if (process.env.TOKEN_SECRET) return process.env.TOKEN_SECRET;
    if (process.env.NODE_ENV === 'production') {
        log.error('CRITICAL: TOKEN_SECRET environment variable is not set! Exiting.');
        process.exit(1);
    }
    return 'dev-only-insecure-secret';
}

function generateToken() {
    const token = crypto.randomBytes(32).toString('hex');
    const timestamp = Date.now();
    const data = `${token}:${timestamp}`;
    const sig = crypto.createHmac('sha256', getSecret()).update(data).digest('hex');
    return `${token}.${timestamp}.${sig}`;
}

function verifyToken(token) {
    try {
        const [tokenPart, timestamp, sig] = token.split('.');
        if (!tokenPart || !timestamp || !sig) return false;
        if (Date.now() - parseInt(timestamp, 10) > 24 * 60 * 60 * 1000) return false;
        const expected = crypto.createHmac('sha256', getSecret())
            .update(`${tokenPart}:${timestamp}`)
            .digest('hex');
        return sig === expected;
    } catch (_) {
        return false;
    }
}

// Legacy PBKDF2 (köhnə hashlar üçün)
function hashPasswordPbkdf2(password, salt) {
    return crypto.pbkdf2Sync(password, salt || '', 1000, 64, 'sha512').toString('hex');
}

async function hashPasswordBcrypt(password) {
    const rounds = parseInt(process.env.BCRYPT_ROUNDS || '12', 10);
    return bcrypt.hash(password, rounds);
}

async function verifyPassword(user, password) {
    if (!user || !user.passwordHash) return false;
    if (String(user.passwordHash).startsWith('$2')) {
        try { return await bcrypt.compare(password, user.passwordHash); } catch (_) { return false; }
    }
    try { return hashPasswordPbkdf2(password, user.salt || '') === user.passwordHash; } catch (_) { return false; }
}

function safeUser(doc) {
    if (!doc) return null;
    const { passwordHash, salt, __v, ...safe } = doc;
    return safe;
}

module.exports = {
    generateToken,
    verifyToken,
    hashPasswordBcrypt,
    verifyPassword,
    safeUser,
};
