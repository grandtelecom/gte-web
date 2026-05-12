'use strict';

const express = require('express');
const router  = express.Router();
const multer  = require('multer');
const path    = require('path');
const fs      = require('fs-extra');
const log     = require('../lib/logger');
const { authMiddleware } = require('../middleware/auth');

const uploadsDir = path.join(__dirname, '..', 'uploads');
fs.ensureDirSync(uploadsDir);

// SVG excluded: it can embed scripts; magic bytes are verified after save
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

// Magic byte signatures for each allowed MIME type
const MAGIC_BYTES = [
    { mime: 'image/jpeg', offset: 0, bytes: Buffer.from([0xFF, 0xD8, 0xFF]) },
    { mime: 'image/png',  offset: 0, bytes: Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) },
    { mime: 'image/gif',  offset: 0, bytes: Buffer.from([0x47, 0x49, 0x46, 0x38]) },
    { mime: 'image/webp', offset: 0, bytes: Buffer.from([0x52, 0x49, 0x46, 0x46]) },
];

function checkMagicBytes(filePath, declaredMime) {
    try {
        const fd = fs.openSync(filePath, 'r');
        const buf = Buffer.alloc(12);
        fs.readSync(fd, buf, 0, 12, 0);
        fs.closeSync(fd);
        const sig = MAGIC_BYTES.find(s => s.mime === declaredMime);
        if (!sig) return false;
        return buf.slice(sig.offset, sig.offset + sig.bytes.length).equals(sig.bytes);
    } catch (_) { return false; }
}

const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, uploadsDir),
    filename:    (req, file, cb) => {
        const suffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
        cb(null, file.fieldname + '-' + suffix + path.extname(file.originalname).toLowerCase());
    }
});

const upload = multer({
    storage,
    fileFilter: (req, file, cb) => {
        ALLOWED_MIME_TYPES.has(file.mimetype)
            ? cb(null, true)
            : cb(new Error('Yalnız şəkil faylları icazə verilir (JPEG, PNG, GIF, WebP)'), false);
    },
    limits: { fileSize: 5 * 1024 * 1024 }
});

async function handleUpload(req, res) {
    try {
        if (!req.file) return res.status(400).json({ error: 'Fayl göndərilməyib' });

        if (!checkMagicBytes(req.file.path, req.file.mimetype)) {
            fs.remove(req.file.path).catch(() => {});
            return res.status(400).json({ error: 'Faylın məzmunu elan edilmiş növlə uyğun gəlmir' });
        }

        const filePath = `/uploads/${req.file.filename}`;
        res.json({ url: filePath, filename: req.file.filename, path: filePath });
    } catch (e) {
        log.error('Upload error:', e);
        res.status(500).json({ error: 'Server xətası' });
    }
}

router.post('/',       authMiddleware, upload.single('image'), handleUpload);
router.post('/image',  authMiddleware, upload.single('image'), handleUpload);

module.exports = router;
