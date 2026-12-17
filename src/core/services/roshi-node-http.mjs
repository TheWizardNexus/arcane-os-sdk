import {readFileSync} from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import Is from 'strong-type';

const is = new Is(false);

function loadOptionalCaBundle(caCertPath, env = process.env) {
    const paths = [];
    if (is.string(caCertPath) && caCertPath.trim()) {
        paths.push(caCertPath.trim());
    }
    if (is.string(env.ROSHI_CA_CERT) && env.ROSHI_CA_CERT.trim()) {
        paths.push(env.ROSHI_CA_CERT.trim());
    }
    const home = env.HOME || env.USERPROFILE || os.homedir();
    paths.push(path.join(home, '.roshi-server-manager-mcp', 'certs', 'roshi-local-ca.crt'));

    const extraPems = [];
    for (const candidate of paths) {
        try {
            const content = readFileSync(candidate, 'utf8').trim();
            if (content) extraPems.push(content);
        } catch {
            // Optional CA file missing or unreadable; fall back cleanly to system trust.
        }
    }
    if (extraPems.length === 0) return undefined;
    return [...tls.rootCertificates, ...extraPems];
}

/**
 * Perform an HTTP/HTTPS JSON request from Node Core, trusting OS root certificates
 * plus Roshi's local CA certificate if installed on disk. Never weakens TLS verification.
 * @param {string} targetUrl
 * @param {{ method?: string, body?: unknown, token?: string, headers?: Record<string, string>, timeoutMs?: number, caCertPath?: string, signal?: AbortSignal }} [options]
 * @returns {Promise<{ ok: boolean, status: number, data: any, rawText: string }>}
 */
export function roshiNodeRequestJson(targetUrl, {
    method = 'GET',
    body,
    token,
    headers = {},
    timeoutMs = 5000,
    caCertPath,
    signal
} = {}) {
    if (signal?.aborted) {
        const abortErr = signal.reason instanceof Error ? signal.reason : new Error('Request cancelled.');
        abortErr.name = 'AbortError';
        abortErr.code = abortErr.code || 'ARCANE_AI_REQUEST_ABORTED';
        return Promise.reject(abortErr);
    }

    const parsed = new URL(targetUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return Promise.reject(new TypeError(`Unsupported URL protocol: ${parsed.protocol}`));
    }

    const requestHeaders = {
        Accept: 'application/json',
        ...headers
    };
    if (is.string(token) && token.trim() && !requestHeaders.Authorization && !requestHeaders.authorization) {
        requestHeaders.Authorization = `Bearer ${token.trim()}`;
    }

    let serializedBody = null;
    if (body !== undefined && body !== null) {
        serializedBody = is.string(body) ? body : JSON.stringify(body);
        if (!requestHeaders['Content-Type'] && !requestHeaders['content-type']) {
            requestHeaders['Content-Type'] = 'application/json';
        }
        requestHeaders['Content-Length'] = String(Buffer.byteLength(serializedBody, 'utf8'));
    }

    const isHttps = parsed.protocol === 'https:';
    const ca = isHttps ? loadOptionalCaBundle(caCertPath) : undefined;
    const transport = isHttps ? https : http;

    return new Promise(function awaitHttpResponse(resolve, reject) {
        let settled = false;
        let timer = null;
        let req;

        function cleanup() {
            if (timer !== null) clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
        }

        function failRequest(error) {
            if (settled) return;
            settled = true;
            cleanup();
            reject(error);
        }

        function onAbort() {
            const abortErr = signal.reason instanceof Error ? signal.reason : new Error('Request cancelled.');
            abortErr.name = 'AbortError';
            abortErr.code = abortErr.code || 'ARCANE_AI_REQUEST_ABORTED';
            req?.destroy(abortErr);
            failRequest(abortErr);
        }

        signal?.addEventListener('abort', onAbort, {once: true});

        req = transport.request(
            parsed,
            {
                method,
                headers: requestHeaders,
                ...(isHttps && ca ? {ca} : {}),
                ...(isHttps ? {rejectUnauthorized: true} : {})
            },
            function handleIncoming(res) {
                const chunks = [];
                res.on('data', function collectChunk(chunk) { chunks.push(chunk); });
                res.on('end', function completeBody() {
                    if (settled) return;
                    settled = true;
                    cleanup();
                    const rawText = Buffer.concat(chunks).toString('utf8');
                    let data = null;
                    if (rawText) {
                        try {
                            data = JSON.parse(rawText);
                        } catch {
                            data = rawText;
                        }
                    }
                    const statusCode = res.statusCode ?? 0;
                    resolve({
                        ok: statusCode >= 200 && statusCode < 300,
                        status: statusCode,
                        data,
                        rawText
                    });
                });
                res.on('error', failRequest);
            }
        );

        req.on('error', failRequest);

        if (is.finite(timeoutMs) && timeoutMs > 0) {
            timer = setTimeout(function timeoutRequest() {
                const err = new Error(`Timed out connecting to ${parsed.origin} after ${timeoutMs}ms.`);
                err.code = 'ROSHI_TIMEOUT';
                req.destroy(err);
                failRequest(err);
            }, timeoutMs);
            if (is.function(timer?.unref)) timer.unref();
        }

        if (serializedBody !== null) {
            req.write(serializedBody);
        }
        req.end();
    });
}
