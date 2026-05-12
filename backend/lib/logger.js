'use strict';

const log = {
    _fmt(level, args) {
        const ts = new Date().toISOString().replace('T', ' ').slice(0, 23);
        return [`[${ts}] [${level}]`, ...args];
    },
    info:  (...a) => console.log(...log._fmt('INFO ', a)),
    warn:  (...a) => console.warn(...log._fmt('WARN ', a)),
    error: (...a) => console.error(...log._fmt('ERROR', a)),
    debug: (...a) => { if (process.env.DEBUG) console.log(...log._fmt('DEBUG', a)); },
};

module.exports = log;
