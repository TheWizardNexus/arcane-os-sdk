import Is from 'strong-type';
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';

const is = new Is(false);

function throwIfAborted(signal) {
    if (!signal?.aborted) return;
    const error = signal.reason instanceof Error ? signal.reason : new Error('Operation cancelled.');
    error.code = error.code || 'ARCANE_CANCELLED';
    throw error;
}

async function emit(onEvent, event) {
    if (is.function(onEvent)) await onEvent(event);
}

async function fetchDistributionFile(urls, signal) {
    let lastError;
    for (let index = 0; index < urls.length; index += 1) {
        const url = urls[index];
        throwIfAborted(signal);
        let response;
        try {
            response = await fetch(url, {signal});
        } catch (error) {
            if (signal.aborted) throw error;
            lastError = error;
            if (index + 1 < urls.length) continue;
            throw error;
        }
        const content = new Uint8Array(await response.arrayBuffer());
        throwIfAborted(signal);
        if (response.ok) return {url, content};
        const error = new Error(`Browser decision distribution returned HTTP ${response.status} ${response.statusText}.`);
        error.code = 'ARCANE_DECISION_DISTRIBUTION_DOWNLOAD_FAILED';
        error.response = {
            url: response.url || url,
            status: response.status,
            statusText: response.statusText,
            headers: [...response.headers],
            content
        };
        lastError = error;
        if (index + 1 < urls.length) continue;
        throw error;
    }
    throw lastError;
}

export async function materializeBrowserDecisions(destination, signal, onEvent) {
    const transformers = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.0/';
    const onnx = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.0-dev.20260914-8d85527a0/';
    const onnxCommit = '8d85527a010e294a26b274749f74294b2a32cec5';
    const onnxSource = `https://cdn.jsdelivr.net/gh/microsoft/onnxruntime@${onnxCommit}/`;
    const onnxRawSource = `https://raw.githubusercontent.com/microsoft/onnxruntime/${onnxCommit}/`;
    const files = [
        {name: 'transformers.min.js', urls: [`${transformers}dist/transformers.min.js`]},
        {name: 'ort-wasm-simd-threaded.asyncify.mjs', urls: [`${onnx}dist/ort-wasm-simd-threaded.asyncify.mjs`]},
        {name: 'ort-wasm-simd-threaded.asyncify.wasm', urls: [`${onnx}dist/ort-wasm-simd-threaded.asyncify.wasm`]},
        {name: 'TRANSFORMERS-LICENSE', urls: [`${transformers}LICENSE`]},
        // onnxruntime-web's npm tarball omits a LICENSE file (package.json: MIT,
        // __commit.txt: 8d85527a...); fetch the MIT LICENSE from that upstream commit.
        {name: 'ONNX-RUNTIME-LICENSE', urls: [`${onnxSource}LICENSE`, `${onnxRawSource}LICENSE`]}
    ];
    const controller = new AbortController();
    function cancelDistribution() {
        controller.abort(signal.reason);
    }
    signal?.addEventListener('abort', cancelDistribution, {once: true});
    if (signal?.aborted) cancelDistribution();
    let completed = 0;
    try {
        throwIfAborted(controller.signal);
        await emit(
            onEvent,
            {type: 'workspace.decisions.started', completed, total: files.length}
        );
        throwIfAborted(controller.signal);
        await mkdir(destination, {recursive: true});
        async function acquireDistributionFile(file) {
            try {
                const {url, content} = await fetchDistributionFile(file.urls, controller.signal);
                throwIfAborted(controller.signal);
                // Upstream distribution content is opaque, including its own
                // imports and license text. No SDK source rewriting applies.
                await writeFile(path.join(destination, file.name), content);
                throwIfAborted(controller.signal);
                completed += 1;
                await emit(
                    onEvent,
                    {type: 'workspace.decisions.progress', file: file.name, url, completed, total: files.length}
                );
            } catch (error) {
                controller.abort(error);
                throw error;
            }
        }
        // One fixed distribution, acquired once for the selected projection or
        // package; no model/app/architecture multiplier or installation script.
        const outcomes = await Promise.allSettled(files.map(acquireDistributionFile));
        const failures = new Set();
        for (const outcome of outcomes) {
            if (outcome.status === 'rejected') failures.add(outcome.reason);
        }
        if (failures.size === 1) throw [...failures][0];
        if (failures.size > 1) {
            throw new AggregateError([...failures], 'Browser decision distribution acquisition failed.');
        }
        throwIfAborted(controller.signal);
    } finally {
        signal?.removeEventListener('abort', cancelDistribution);
    }
    return {
        transformersVersion: '4.3.0',
        onnxRuntimeVersion: '1.31.0-dev.20260914-8d85527a0',
        files: files.map(function distributionFilename(file) { return file.name; })
    };
}
