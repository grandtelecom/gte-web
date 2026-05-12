/**
 * ApiClient — httpOnly cookie əsasında auth.
 * localStorage token istifadə edilmir; bütün auth server-side cookie ilə idarə olunur.
 */
class ApiClient {
    constructor(baseUrl) {
        if (!baseUrl) baseUrl = (typeof window !== 'undefined' && window.CONFIG?.API_BASE_URL) ? window.CONFIG.API_BASE_URL : '/api';
        if (!baseUrl.endsWith('/api')) {
            baseUrl = baseUrl.endsWith('/') ? `${baseUrl}api` : `${baseUrl}/api`;
        }
        this.baseUrl = baseUrl.replace(/\/+$/, '');
    }

    _getCsrf() {
        try {
            const m = document.cookie.match(/(?:^|;\s*)csrf_token=([^;]+)/);
            return m ? decodeURIComponent(m[1]) : '';
        } catch (_) { return ''; }
    }

    _buildHeaders(extra = {}) {
        return {
            'Accept':           'application/json',
            'Content-Type':     'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            ...extra,
        };
    }

    async _fetch(endpoint, options = {}) {
        if (!endpoint.startsWith('/')) endpoint = '/' + endpoint;
        const method  = (options.method || 'GET').toUpperCase();
        const headers = this._buildHeaders(options.headers || {});

        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
            const csrf = this._getCsrf();
            if (csrf) headers['X-CSRF-Token'] = csrf;
        }

        const controller = new AbortController();
        const timeoutMs  = (typeof window !== 'undefined' && window.CONFIG?.API?.TIMEOUT_MS) || 10000;
        const tid = setTimeout(() => controller.abort(), timeoutMs);

        try {
            const res = await fetch(`${this.baseUrl}${endpoint}`, {
                ...options, method, headers,
                credentials: 'include',
                mode:        'cors',
                signal:      controller.signal,
            });
            clearTimeout(tid);
            return res;
        } catch (e) {
            clearTimeout(tid);
            throw e;
        }
    }

    async _parse(res) {
        if (res.status === 204) return {};
        try { return await res.json(); } catch (_) { return {}; }
    }

    async request(endpoint, options = {}) {
        const res = await this._fetch(endpoint, options);
        if (res.ok) return this._parse(res);

        let errData = {};
        try { errData = await res.json(); } catch (_) {}
        const msg = errData.error || errData.message || `HTTP ${res.status}`;

        if (res.status === 401) throw Object.assign(new Error(msg), { status: 401, code: errData.code });
        if (res.status === 403) throw Object.assign(new Error(msg), { status: 403 });
        if (res.status === 429) throw Object.assign(new Error('Çox sayda sorğu. Bir az gözləyin.'), { status: 429 });
        throw Object.assign(new Error(msg), { status: res.status });
    }

    async get(endpoint, params = {}) {
        const keys = Object.keys(params);
        if (keys.length) {
            const q = new URLSearchParams();
            keys.forEach(k => { if (params[k] != null) q.append(k, params[k]); });
            endpoint = `${endpoint}?${q.toString()}`;
        }
        return this.request(endpoint, { method: 'GET' });
    }

    async post(endpoint, data = {}) {
        return this.request(endpoint, { method: 'POST', body: JSON.stringify(data) });
    }

    async put(endpoint, data = {}) {
        return this.request(endpoint, { method: 'PUT', body: JSON.stringify(data) });
    }

    async patch(endpoint, data = {}) {
        return this.request(endpoint, { method: 'PATCH', body: JSON.stringify(data) });
    }

    async delete(endpoint) {
        return this.request(endpoint, { method: 'DELETE' });
    }

    // Multipart form-data (fayl yükləmə)
    async upload(endpoint, formData) {
        const headers = {};
        const csrf = this._getCsrf();
        if (csrf) headers['X-CSRF-Token'] = csrf;
        const res = await fetch(`${this.baseUrl}${endpoint}`, {
            method: 'POST', headers, credentials: 'include', mode: 'cors', body: formData,
        });
        if (res.ok) return this._parse(res);
        let errData = {};
        try { errData = await res.json(); } catch (_) {}
        throw new Error(errData.error || errData.message || `HTTP ${res.status}`);
    }
}

if (typeof window !== 'undefined') {
    window.ApiClient = ApiClient;
}

export default ApiClient;
