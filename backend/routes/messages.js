'use strict';

const express = require('express');
const router  = express.Router();
const path    = require('path');
const fs      = require('fs-extra');

const { authMiddleware } = require('../middleware/auth');

let adminOrSuper;
try { ({ adminOrSuper } = require('../middleware/auth')); }
catch (_) {
    adminOrSuper = (req, res, next) => {
        if (req.user && ['admin','superadmin'].includes(req.user.role)) return next();
        res.status(403).json({ error: 'Giriş qadağandır' });
    };
}

const MESSAGES_FILE = path.join(__dirname, '../data/messages.json');

function load() {
    try {
        if (fs.existsSync(MESSAGES_FILE)) return JSON.parse(fs.readFileSync(MESSAGES_FILE, 'utf8'));
    } catch (_) {}
    return [];
}

function save(msgs) {
    fs.ensureDirSync(path.dirname(MESSAGES_FILE));
    fs.writeFileSync(MESSAGES_FILE, JSON.stringify(msgs, null, 2), 'utf8');
}

/* ── Public: submit contact message ─────────────────────────────────────── */
router.post('/', (req, res) => {
    const { name, email, phone, subject, message } = req.body || {};

    if (!name  || !String(name).trim())    return res.status(400).json({ error: 'Ad tələb olunur' });
    if (!email || !String(email).trim())   return res.status(400).json({ error: 'E-mail tələb olunur' });
    if (!message || !String(message).trim()) return res.status(400).json({ error: 'Mesaj tələb olunur' });

    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRe.test(email.trim())) return res.status(400).json({ error: 'Düzgün e-mail daxil edin' });

    const msgs = load();
    msgs.unshift({
        id:        Date.now().toString(),
        name:      String(name).trim(),
        email:     String(email).trim(),
        phone:     phone ? String(phone).trim() : '',
        subject:   subject || 'other',
        message:   String(message).trim(),
        createdAt: new Date().toISOString(),
        read:      false,
    });

    if (msgs.length > 1000) msgs.splice(1000);
    save(msgs);

    res.json({ success: true, message: 'Mesajınız qəbul edildi. Tezliklə əlaqə saxlayacağıq!' });
});

/* ── Admin: list all messages ────────────────────────────────────────────── */
router.get('/', authMiddleware, adminOrSuper, (req, res) => {
    const msgs = load();
    res.json({ messages: msgs, total: msgs.length, unread: msgs.filter(m => !m.read).length });
});

/* ── Admin: mark read ────────────────────────────────────────────────────── */
router.patch('/:id/read', authMiddleware, adminOrSuper, (req, res) => {
    const msgs = load();
    const idx  = msgs.findIndex(m => m.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'Mesaj tapılmadı' });
    msgs[idx].read = true;
    save(msgs);
    res.json({ success: true });
});

/* ── Admin: delete ───────────────────────────────────────────────────────── */
router.delete('/:id', authMiddleware, adminOrSuper, (req, res) => {
    const msgs     = load();
    const filtered = msgs.filter(m => m.id !== req.params.id);
    if (filtered.length === msgs.length) return res.status(404).json({ error: 'Mesaj tapılmadı' });
    save(filtered);
    res.json({ success: true });
});

module.exports = router;
