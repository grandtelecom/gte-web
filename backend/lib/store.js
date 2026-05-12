'use strict';

const fs   = require('fs-extra');
const path = require('path');
const crypto = require('crypto');
const log  = require('./logger');

class JsonStore {
    constructor(filePath, opts = {}) {
        this.filePath   = filePath;
        this.uniqueKeys = opts.uniqueKeys || [];
        this._data      = [];
        this._load();
    }

    _load() {
        try {
            if (fs.existsSync(this.filePath)) {
                const raw = fs.readFileSync(this.filePath, 'utf8');
                try {
                    this._data = JSON.parse(raw);
                    if (!Array.isArray(this._data)) this._data = [];
                } catch (_) {
                    log.warn(`JsonStore: ${this.filePath} zədəlidir, .tmp yedəkdən bərpa cəhdi...`);
                    const tmp = this.filePath + '.tmp';
                    if (fs.existsSync(tmp)) {
                        try {
                            this._data = JSON.parse(fs.readFileSync(tmp, 'utf8'));
                            if (!Array.isArray(this._data)) this._data = [];
                            this._save();
                            log.info(`JsonStore: ${path.basename(this.filePath)} .tmp yedəkdən bərpa edildi`);
                        } catch (_2) {
                            log.error(`JsonStore: ${this.filePath} .tmp yedəyi də oxunmadı, boş başlanır`);
                            this._data = [];
                        }
                    } else {
                        log.error(`JsonStore: ${this.filePath} üçün .tmp yedək yoxdur, boş başlanır`);
                        this._data = [];
                    }
                }
            } else {
                this._data = [];
                this._save();
            }
        } catch (e) {
            log.warn(`JsonStore: ${this.filePath} oxunarkən xəta:`, e.message);
            this._data = [];
        }
    }

    _save() {
        try {
            const tmp = this.filePath + '.tmp';
            fs.writeFileSync(tmp, JSON.stringify(this._data, null, 2), 'utf8');
            fs.renameSync(tmp, this.filePath);
        } catch (e) {
            log.error(`JsonStore: ${this.filePath} yazılarkən xəta:`, e.message);
            throw e;
        }
    }

    _genId() { return crypto.randomUUID(); }

    _safeKey(k) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') throw new Error(`Forbidden key: ${k}`);
        return k;
    }

    _match(doc, filter) {
        for (const [k, v] of Object.entries(filter)) {
            this._safeKey(k);
            if (doc[k] !== v) return false;
        }
        return true;
    }

    find(filterOrFn) {
        if (typeof filterOrFn === 'function') return this._data.filter(filterOrFn);
        if (!filterOrFn || Object.keys(filterOrFn).length === 0) return [...this._data];
        return this._data.filter(doc => this._match(doc, filterOrFn));
    }

    findOne(filterOrFn) {
        if (typeof filterOrFn === 'function') return this._data.find(filterOrFn) || null;
        if (!filterOrFn || Object.keys(filterOrFn).length === 0) return this._data[0] || null;
        return this._data.find(doc => this._match(doc, filterOrFn)) || null;
    }

    findOneCI(key, value) {
        const lower = (value || '').toLowerCase();
        return this._data.find(doc => (doc[key] || '').toLowerCase() === lower) || null;
    }

    findById(id) {
        return this._data.find(doc => doc._id === id || doc._id === String(id)) || null;
    }

    insertOne(doc) {
        for (const k of Object.keys(doc)) this._safeKey(k);
        if (!doc._id) doc._id = this._genId();
        if (!doc.createdAt) doc.createdAt = new Date().toISOString();
        doc.updatedAt = new Date().toISOString();
        for (const key of this.uniqueKeys) {
            if (doc[key] !== undefined) {
                const existing = this._data.find(d => d[key] === doc[key]);
                if (existing) throw new Error(`Duplicate key: ${key}=${doc[key]}`);
            }
        }
        this._data.push(doc);
        this._save();
        return { ...doc };
    }

    updateOne(filter, update) {
        const doc = typeof filter === 'function'
            ? this._data.find(filter)
            : this._data.find(d => this._match(d, filter));
        if (!doc) return { matchedCount: 0, modifiedCount: 0 };
        Object.assign(doc, update, { updatedAt: new Date().toISOString() });
        this._save();
        return { matchedCount: 1, modifiedCount: 1 };
    }

    updateById(id, update) {
        const doc = this.findById(id);
        if (!doc) return null;
        Object.assign(doc, update, { updatedAt: new Date().toISOString() });
        this._save();
        return { ...doc };
    }

    updateOneCI(key, value, update) {
        const lower = (value || '').toLowerCase();
        const doc = this._data.find(d => (d[key] || '').toLowerCase() === lower);
        if (!doc) return null;
        Object.assign(doc, update, { updatedAt: new Date().toISOString() });
        this._save();
        return { ...doc };
    }

    deleteOne(filter) {
        const idx = this._data.findIndex(doc => this._match(doc, filter));
        if (idx === -1) return { deletedCount: 0 };
        this._data.splice(idx, 1);
        this._save();
        return { deletedCount: 1 };
    }

    deleteOneCI(key, value) {
        const lower = (value || '').toLowerCase();
        const idx = this._data.findIndex(doc => (doc[key] || '').toLowerCase() === lower);
        if (idx === -1) return { deletedCount: 0 };
        this._data.splice(idx, 1);
        this._save();
        return { deletedCount: 1 };
    }

    upsert(filter, data) {
        const existing = this.findOne(filter);
        if (existing) {
            existing.data = data;
            existing.updatedAt = new Date().toISOString();
            this._save();
            return { ...existing };
        }
        const doc = {
            ...filter,
            data,
            _id: this._genId(),
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
        };
        this._data.push(doc);
        this._save();
        return { ...doc };
    }
}

module.exports = JsonStore;
