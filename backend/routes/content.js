'use strict';

const express = require('express');
const router  = express.Router();
const log     = require('../lib/logger');
const { contentStore } = require('../lib/stores');
const { authMiddleware, adminOrSuper } = require('../middleware/auth');

const ALLOWED_SECTIONS = ['homepage', 'campaigns', 'tariffs', 'about', 'contact'];

const SECTION_SCHEMA = {
    homepage:  new Set(['hero', 'alert']),
    campaigns: new Set(['title', 'subtitle', 'items']),
    tariffs:   new Set(['title', 'subtitle', 'plans']),
    about:     new Set(['title', 'content', 'mission', 'vision', 'values', 'values_text']),
    contact:   new Set(['address', 'phone', 'phones', 'email', 'hours']),
};

function validatePayload(section, payload) {
    const allowed = SECTION_SCHEMA[section];
    if (!allowed) return null;
    const unknown = Object.keys(payload).filter(k => !allowed.has(k));
    if (unknown.length > 0) return `İcazəsiz sahələr: ${unknown.join(', ')}`;
    if (JSON.stringify(payload).length > 100 * 1024) return 'Payload həcmi 100KB limitini keçir';
    return null;
}

const DEFAULTS = {
    homepage:  { hero: { title: 'Grand Telecom - Sürətli İnternet Həllləri', subtitle: 'Yüksək keyfiyyətli internet və rabitə xidmətləri', description: 'Azərbaycanda ən sürətli və etibarlı internet xidməti təqdim edirik.', button_text: 'Tariflərə bax', background_image: '' }, alert: null },
    campaigns: { title: 'Kampaniyalarımız', subtitle: 'Sizə təklif etdiyimiz kampaniyalar', items: [] },
    contact:   { phone: '+994 12 555 00 00', email: 'info@grandtelecom.az', address: 'Bakı şəhəri', hours: 'Hər gün 09:00-18:00' },
};

// GET /api/content/:section  (public)
router.get('/:section', (req, res) => {
    try {
        const section = (req.params.section || '').trim().toLowerCase();
        if (!section) return res.status(400).json({ error: 'Bölmə adı tələb olunur' });
        if (!ALLOWED_SECTIONS.includes(section)) return res.status(400).json({ error: 'Naməlum bölmə adı' });

        let content = contentStore.findOne({ section });
        if (!content) {
            content = { section, data: DEFAULTS[section] || {} };
        }
        return res.json(content.data || {});
    } catch (e) {
        log.error('Get content error:', e);
        res.status(500).json({ error: 'Server xətası' });
    }
});

function upsertHandler(req, res) {
    try {
        const section = (req.params.section || '').trim().toLowerCase();
        const payload = req.body || {};
        if (!section) return res.status(400).json({ error: 'Bölmə adı tələb olunur' });
        if (!ALLOWED_SECTIONS.includes(section)) return res.status(400).json({ error: 'Naməlum bölmə adı' });
        const err = validatePayload(section, payload);
        if (err) return res.status(422).json({ error: err });

        const updated = contentStore.upsert({ section }, payload);
        return res.json({ message: 'Məzmun yeniləndi', section, data: updated.data || {} });
    } catch (e) {
        log.error('Upsert content error:', e);
        res.status(500).json({ error: 'Server xətası' });
    }
}

router.put('/:section',  authMiddleware, adminOrSuper, upsertHandler);
router.post('/:section', authMiddleware, adminOrSuper, upsertHandler);

module.exports = router;
