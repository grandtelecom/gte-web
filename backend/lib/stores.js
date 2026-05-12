'use strict';

const path      = require('path');
const fs        = require('fs-extra');
const JsonStore = require('./store');

const DATA_DIR = path.join(__dirname, '..', 'data');
fs.ensureDirSync(DATA_DIR);

const contentStore = new JsonStore(path.join(DATA_DIR, 'content.json'),  { uniqueKeys: ['section'] });
const userStore    = new JsonStore(path.join(DATA_DIR, 'users.json'),    { uniqueKeys: ['username'] });
const sessionStore = new JsonStore(path.join(DATA_DIR, 'sessions.json'), { uniqueKeys: ['token'] });

module.exports = { contentStore, userStore, sessionStore, DATA_DIR };
