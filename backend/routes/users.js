'use strict';

const express   = require('express');
const router    = express.Router();
const validator = require('validator');
const log       = require('../lib/logger');
const { hashPasswordBcrypt, safeUser } = require('../lib/auth-utils');
const { userStore } = require('../lib/stores');
const { authMiddleware, superAdminOnly } = require('../middleware/auth');
const { securityLog, SUPERADMIN_USERNAME } = require('./auth');

const PASSWORD_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]{8,}$/;

// POST /api/users  (superadmin only)
router.post('/', authMiddleware, superAdminOnly, async (req, res) => {
    try {
        const { username, password, role, email, firstName, lastName, phoneNumber } = req.body || {};
        if (!username || !password || !role) {
            return res.status(400).json({ error: 'İstifadəçi adı, şifrə və rol tələb olunur' });
        }
        if (!PASSWORD_REGEX.test(password)) {
            return res.status(400).json({ error: 'Şifrə ən azı 8 simvoldan ibarət olmalı, böyük hərf, kiçik hərf, rəqəm və xüsusi simvol ehtiva etməlidir' });
        }
        if (email && !validator.isEmail(String(email))) {
            return res.status(400).json({ error: 'Yanlış e-poçt formatı' });
        }
        if (phoneNumber && !/^\+?[0-9\s\-().]{7,20}$/.test(String(phoneNumber))) {
            return res.status(400).json({ error: 'Yanlış telefon nömrəsi formatı' });
        }
        if (userStore.findOneCI('username', username)) {
            return res.status(400).json({ error: 'Bu istifadəçi adı artıq istifadə olunub' });
        }

        const passwordHash = await hashPasswordBcrypt(password);
        const user = userStore.insertOne({ username, passwordHash, role, email: email || '', firstName: firstName || '', lastName: lastName || '', phoneNumber: phoneNumber || '', isActive: true, blocked: false, lastLogin: null });

        securityLog('USER_CREATE', { username, role, by: req.user?.username, ip: req.ip });
        log.info('User created:', username);
        res.status(201).json({ message: 'İstifadəçi uğurla yaradıldı', user: safeUser(user) });
    } catch (e) {
        log.error('Create user error:', e);
        res.status(500).json({ error: 'Server xətası', details: process.env.NODE_ENV === 'development' ? e.message : undefined });
    }
});

// GET /api/users  (admin+)
router.get('/', authMiddleware, (req, res) => {
    try {
        const role = req.user.role.toLowerCase();
        if (role === 'user') return res.status(403).json({ error: 'Bu əməliyyat üçün icazəniz yoxdur' });

        let users = role === 'superadmin'
            ? userStore.find({})
            : userStore.find(doc => doc.role !== 'superadmin');

        users = users.map(u => safeUser(u))
            .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
        res.json(users);
    } catch (e) {
        log.error('List users error:', e);
        res.status(500).json({ error: 'Server xətası' });
    }
});

// PATCH /api/users/:username  (superadmin only)
router.patch('/:username', authMiddleware, superAdminOnly, (req, res) => {
    try {
        const { username } = req.params;
        const { role, blocked } = req.body;

        if (username.toLowerCase() === SUPERADMIN_USERNAME.toLowerCase()) {
            return res.status(403).json({ error: `'${SUPERADMIN_USERNAME}' istifadəçisi mühafizə olunub` });
        }
        if (role !== undefined && req.user.username.toLowerCase() === username.toLowerCase()) {
            return res.status(403).json({ error: 'Öz rolunuzu dəyişdirə bilməzsiniz' });
        }

        const update = {};
        if (blocked !== undefined) update.blocked = blocked;
        if (role    !== undefined) update.role    = role;

        const updated = userStore.updateOneCI('username', username, update);
        if (!updated) return res.status(404).json({ error: 'İstifadəçi tapılmadı' });

        if (role    !== undefined) securityLog('ROLE_CHANGE',  { target: username, newRole: role, by: req.user?.username, ip: req.ip });
        if (blocked !== undefined) securityLog('BLOCK_CHANGE', { target: username, blocked, by: req.user?.username, ip: req.ip });

        res.json(safeUser(updated));
    } catch (e) {
        log.error('Update user error:', e);
        res.status(500).json({ error: 'Server xətası' });
    }
});

// PATCH /api/users/:username/password  (superadmin only)
router.patch('/:username/password', authMiddleware, superAdminOnly, async (req, res) => {
    try {
        const { username } = req.params;
        const { newPassword } = req.body || {};

        if (!newPassword || !PASSWORD_REGEX.test(newPassword)) {
            return res.status(400).json({ error: 'Şifrə ən azı 8 simvoldan ibarət olmalı, böyük hərf, kiçik hərf, rəqəm və xüsusi simvol ehtiva etməlidir' });
        }
        if (username.toLowerCase() === SUPERADMIN_USERNAME.toLowerCase()) {
            return res.status(403).json({ error: `'${SUPERADMIN_USERNAME}' istifadəçisinin şifrəsi bu üsulla dəyişdirilə bilməz` });
        }

        const user = userStore.findOneCI('username', username);
        if (!user) return res.status(404).json({ error: 'İstifadəçi tapılmadı' });

        const passwordHash = await hashPasswordBcrypt(newPassword);
        userStore.updateById(user._id, { passwordHash, salt: null });
        securityLog('PASSWORD_CHANGE', { target: username, by: req.user?.username, ip: req.ip });

        res.json({ message: 'Şifrə uğurla dəyişdirildi' });
    } catch (e) {
        log.error('Change password error:', e);
        res.status(500).json({ error: 'Server xətası' });
    }
});

// DELETE /api/users/:username  (superadmin only)
router.delete('/:username', authMiddleware, superAdminOnly, (req, res) => {
    try {
        const { username } = req.params;
        if (username.toLowerCase() === SUPERADMIN_USERNAME.toLowerCase()) {
            return res.status(403).json({ error: 'Bu istifadəçi mühafizə olunub və silinə bilməz' });
        }
        const result = userStore.deleteOneCI('username', username);
        if (result.deletedCount === 0) return res.status(404).json({ error: 'İstifadəçi tapılmadı' });

        securityLog('USER_DELETE', { target: username, by: req.user?.username, ip: req.ip });
        res.json({ message: 'İstifadəçi uğurla silindi' });
    } catch (e) {
        log.error('Delete user error:', e);
        res.status(500).json({ error: 'Server xətası' });
    }
});

module.exports = router;
