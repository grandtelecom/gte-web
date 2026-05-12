'use strict';

require('dotenv').config();

const express    = require('express');
const helmet     = require('helmet');
const cors       = require('cors');
const cookieParser = require('cookie-parser');
const rateLimit  = require('express-rate-limit');
const path       = require('path');
const fs         = require('fs-extra');

const log        = require('./lib/logger');
const { userStore } = require('./lib/stores');
const { hashPasswordBcrypt } = require('./lib/auth-utils');
const { authMiddleware, cleanExpiredSessions, restoreActiveSessions } = require('./middleware/auth');
const { csrfMiddleware } = require('./middleware/csrf');
const { router: authRouter, loginHandler, handleLogout, SUPERADMIN_USERNAME } = require('./routes/auth');
const contentRouter  = require('./routes/content');
const usersRouter    = require('./routes/users');
const uploadRouter   = require('./routes/upload');
const messagesRouter = require('./routes/messages');

// ── Produksiyada TOKEN_SECRET mütləq təyin edilməlidir ──────────────────────
if (process.env.NODE_ENV === 'production' && !process.env.TOKEN_SECRET) {
    log.error('CRITICAL: TOKEN_SECRET environment variable is not set! Exiting.');
    process.exit(1);
}

// ── Produksiyada SUPERADMIN_PASSWORD mütləq env-dən gəlməlidir ─────────────
if (process.env.NODE_ENV === 'production' && !process.env.SUPERADMIN_PASSWORD) {
    log.error('CRITICAL: SUPERADMIN_PASSWORD environment variable is not set! Exiting.');
    process.exit(1);
}

const isProd = process.env.NODE_ENV === 'production';
const PORT   = process.env.PORT || 3001;

// ── CORS — strict origin check (no startsWith/wildcard) ────────────────────
const envAllowed  = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
const devDefaults = [
    'http://localhost:3000', 'http://127.0.0.1:3000',
    'http://localhost:3001', 'http://127.0.0.1:3001',
    'http://localhost:5173', 'http://127.0.0.1:5173',
    'http://localhost:5500', 'http://127.0.0.1:5500',
    'http://localhost:8080', 'http://127.0.0.1:8080',
];
const allowedOrigins = isProd ? new Set(envAllowed) : new Set([...envAllowed, ...devDefaults]);

const corsOptions = {
    origin(origin, callback) {
        if (!origin) return callback(null, true); // same-origin requests
        if (allowedOrigins.has(origin)) return callback(null, true);
        log.info('CORS blocked for origin:', origin);
        callback(new Error('CORS not allowed for this origin'));
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Cache-Control', 'Pragma', 'Expires', 'Accept', 'Accept-Language', 'X-CSRF-Token'],
    credentials: true,
    optionsSuccessStatus: 204,
};

// ── App ─────────────────────────────────────────────────────────────────────
const app = express();

app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            defaultSrc:     ["'self'"],
            scriptSrc:      ["'self'", "'unsafe-inline'", 'cdnjs.cloudflare.com', 'cdn.jsdelivr.net'],
            styleSrc:       ["'self'", "'unsafe-inline'", 'cdnjs.cloudflare.com', 'cdn.jsdelivr.net', 'fonts.googleapis.com'],
            fontSrc:        ["'self'", 'fonts.gstatic.com', 'cdnjs.cloudflare.com'],
            imgSrc:         ["'self'", 'data:', 'blob:'],
            connectSrc:     ["'self'"],
            frameSrc:       ["'none'"],
            objectSrc:      ["'none'"],
            upgradeInsecureRequests: isProd ? [] : null,
        },
    },
    crossOriginEmbedderPolicy: false,
    hsts: isProd ? { maxAge: 31536000, includeSubDomains: true, preload: true } : false,
}));

app.use(cors(corsOptions));
app.options('*', cors(corsOptions));
app.use(express.json());
app.use(cookieParser());

// /uploads qorunmuş — auth tələb olunur
app.use('/uploads', authMiddleware, express.static(path.join(__dirname, 'uploads')));

// ── Rate limiting ───────────────────────────────────────────────────────────
const globalLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, max: 200,
    standardHeaders: true, legacyHeaders: false,
    message: { error: 'Çox sayda sorğu. Bir müddət sonra cəhd edin.' }
});
const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, max: 10,
    standardHeaders: true, legacyHeaders: false,
    message: { error: 'Çox sayda giriş cəhdi. 15 dəqiqə sonra cəhd edin.' }
});

app.use((req, res, next) => {
    if (req.path === '/api/health' || req.path === '/health') return next();
    globalLimiter(req, res, next);
});
app.use('/api/login', authLimiter);

// ── CSRF — login/logout/verify/me exempt; refresh requires CSRF ────────────
const CSRF_EXEMPT = new Set(['/api/login', '/api/logout', '/api/auth/logout', '/api/auth/verify', '/api/auth/me', '/api/messages']);
app.use((req, res, next) => {
    if (CSRF_EXEMPT.has(req.path)) return next();
    return csrfMiddleware(req, res, next);
});

// ── Routes ──────────────────────────────────────────────────────────────────
app.get('/api/health', (req, res) => res.json({ status: 'ok', time: new Date().toISOString() }));

app.use('/api/auth',         authRouter);
app.post('/api/login',       authLimiter, loginHandler);        // legacy endpoint alias
app.post('/api/logout',      authMiddleware, handleLogout);     // legacy endpoint alias
app.post('/api/auth/logout', authMiddleware, handleLogout);

app.use('/api/content',  contentRouter);
app.use('/api/users',    usersRouter);
app.use('/api/upload',   uploadRouter);
app.use('/api/messages', messagesRouter);

// ── Static frontend ─────────────────────────────────────────────────────────
const publicDir = path.join(__dirname, '..');
app.use(express.static(publicDir));

// SPA fallback
app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(publicDir, 'index.html'));
});

// 404 for unknown API routes
app.use((req, res, next) => {
    if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Marşrut tapılmadı' });
    next();
});

// Centralized error handler
app.use((err, req, res, next) => {  // eslint-disable-line no-unused-vars
    log.error('Unhandled error:', err);
    res.status(err.status || 500).json({ error: err.message || 'Server xətası' });
});

// ── Startup ─────────────────────────────────────────────────────────────────
async function initializeSuperadmin() {
    const existing = userStore.find(u => u.role === 'superadmin');
    if (existing.length > 0) {
        log.info(`Superadmin mövcuddur: ${existing[0].username}`);
        return;
    }

    const password = process.env.SUPERADMIN_PASSWORD;
    if (!password) {
        if (isProd) {
            log.error('CRITICAL: SUPERADMIN_PASSWORD not set, cannot create superadmin. Exiting.');
            process.exit(1);
        }
        log.warn('SUPERADMIN_PASSWORD not set in dev mode — skipping superadmin creation. Set it in .env to initialize.');
        return;
    }

    const passwordHash = await hashPasswordBcrypt(password);
    userStore.insertOne({
        username: SUPERADMIN_USERNAME.toLowerCase(),
        passwordHash,
        role: 'superadmin',
        firstName: 'Super',
        lastName:  'Admin',
        email:     process.env.SUPERADMIN_EMAIL || 'superadmin@grandtelecom.az',
        phoneNumber: '',
        isActive: true,
        blocked:  false,
        lastLogin: null,
    });
    log.info(`Superadmin yaradıldı: ${SUPERADMIN_USERNAME}`);
}

function initializeContent() {
    const { contentStore } = require('./lib/stores');
    try {
        if (!contentStore.findOne({ section: 'about' })) {
            contentStore.upsert({ section: 'about' }, {
                title: 'Haqqımızda',
                content: 'Biz rabitə xidmətləri təqdim edən aparıcı şirkətik.',
                mission: '',
                vision:  '',
            });
        }
        log.info('Content initialized');
    } catch (e) { log.error('Error initializing content:', e); }
}

function auditPbkdf2Users() {
    try {
        const legacy = userStore.find({}).filter(u => u.passwordHash && !String(u.passwordHash).startsWith('$2'));
        if (legacy.length > 0) {
            log.warn(`[PBKDF2 AUDIT] ${legacy.length} istifadəçi köhnə PBKDF2 hash istifadə edir: ${legacy.map(u => u.username).join(', ')}`);
        } else {
            log.info('[PBKDF2 AUDIT] Bütün istifadəçilər bcrypt hash istifadə edir.');
        }
    } catch (e) { log.warn('PBKDF2 audit xəta:', e?.message); }
}

if (require.main === module) {
    restoreActiveSessions();
    cleanExpiredSessions();
    setInterval(cleanExpiredSessions, 15 * 60 * 1000);

    initializeSuperadmin()
        .then(() => {
            initializeContent();
            auditPbkdf2Users();
            app.listen(PORT, () => log.info(`Server is running on http://localhost:${PORT}`));
        })
        .catch(err => {
            log.error('Startup xətası:', err);
            process.exit(1);
        });
}

module.exports = app;
