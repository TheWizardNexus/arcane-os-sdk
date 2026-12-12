export function createPwaWorkerScript(manifest, clientUrl = 'arcane/sdk/pwa.mjs') {
    return `(${installPwaWorker.toString()})(${JSON.stringify(manifest, null, 4)}, ${JSON.stringify(clientUrl)});\n`;
}

export function createPwaRetirementWorkerScript() {
    return `(${installPwaRetirementWorker.toString()})();\n`;
}

function installPwaRetirementWorker() {
    self.addEventListener(
        'install',
        function installRetiringWorker(event) {
            event.waitUntil(self.skipWaiting());
        }
    );
    self.addEventListener(
        'activate',
        function activateRetiringWorker(event) {
            event.waitUntil(self.registration.unregister());
        }
    );
}

function installPwaWorker(manifest, clientUrl) {
    const scope = self.registration.scope;
    const scopeOrigin = new URL(scope).origin;
    const cachePrefix = `arcane-pwa|${JSON.stringify([manifest.appId, scope])}|`;
    const cacheName = `${cachePrefix}resources`;
    const metaCacheName = `${cachePrefix}meta`;
    const generationPrefix = `${cachePrefix}generation|`;
    const metaUrl = cacheUrl('.arcane-pwa/meta');
    const manifestUrl = cacheUrl('arcane-offline.json');
    const refreshStateUrl = cacheUrl('.arcane-pwa/refresh-state');
    const protocolUrls = new Set([cacheUrl('arcane-pwa.mjs'), cacheUrl(clientUrl)]);
    const installationAssets = [...new Set(manifest.assets.map(cacheUrl))];
    const resourceJobs = new Map();
    const pendingChecks = new Set();
    const refreshJobs = new Map();
    const ownedUrls = new Set();
    const navigationAliases = new Map();
    const clientGenerations = new Map();
    const generationRecords = new Map();
    let currentManifest = manifest;
    let activeGeneration = null;
    let installedGeneration = null;
    let refreshGeneration = null;
    let refreshTask = null;
    let previousCaches = null;
    let manifestRestored = false;
    let lastChecked = null;
    let refreshState = null;
    let priorUrls = null;
    let changeSaved = null;
    let refreshStateWrite = Promise.resolve();
    let metaWrite = Promise.resolve();

    function cacheUrl(value) {
        const url = new URL(value, scope);
        // Fragments identify document positions; query variants remain distinct resources.
        url.hash = '';
        return url.href;
    }

    function manifestResources(value) {
        if (!Array.isArray(value.assets) || !value.navigationAliases || typeof value.navigationAliases !== 'object') {
            throw new TypeError('The PWA offline inventory requires assets and navigationAliases.');
        }
        const assets = value.assets.map(cacheUrl);
        const aliases = Object.entries(value.navigationAliases).map(
            function navigationAlias([alias, asset]) {
                return [cacheUrl(alias), new URL(asset, scope).href];
            }
        );
        return {value, assets, aliases};
    }

    function sameDeclaration(left, right) {
        return Boolean(left && right)
            && ['appVersion', 'sdkVersion', 'mode', 'revision'].every(
                function sameWorkerDeclaration(field) {
                    return left[field] === right[field];
                }
            );
    }

    function buildGenerationRecord(id, generationCacheName, inventory) {
        const record = {
            id,
            cacheName: generationCacheName,
            manifest: inventory.value,
            assets: inventory.assets,
            ownedUrls: new Set(inventory.assets),
            navigationAliases: new Map(inventory.aliases)
        };
        generationRecords.set(generationCacheName, record);
        return record;
    }

    function useManifest(inventory) {
        currentManifest = inventory.value;
        ownedUrls.clear();
        for (const asset of inventory.assets) {
            ownedUrls.add(asset);
        }
        navigationAliases.clear();
        for (const [alias, asset] of inventory.aliases) {
            navigationAliases.set(alias, asset);
        }
    }

    async function readManifest(response) {
        return manifestResources(await response.json());
    }

    function errorDetails(error) {
        if (!(error instanceof Error)) {
            return error;
        }
        const detail = {name: error.name, message: error.message, stack: error.stack};
        if ('cause' in error) {
            detail.cause = errorDetails(error.cause);
        }
        if ('errors' in error) {
            detail.errors = Array.from(error.errors, errorDetails);
        }
        if ('url' in error) {
            detail.url = error.url;
        }
        return detail;
    }

    async function reportFailure(error) {
        const clients = await self.clients.matchAll({type: 'window', includeUncontrolled: true});
        const message = {type: 'arcane.pwa.error', error: errorDetails(error)};
        for (const client of clients) {
            if (client.url.startsWith(scope)) {
                client.postMessage(message);
            }
        }
    }

    async function reportUpdate(result) {
        const clients = await self.clients.matchAll({type: 'window', includeUncontrolled: true});
        for (const client of clients) {
            if (client.url.startsWith(scope)) {
                client.postMessage({type: 'arcane.pwa.refreshed', ...result});
            }
        }
    }

    async function reportFailureAndReject(error) {
        try {
            await reportFailure(error);
        } catch (reportError) {
            console.error('PWA failure could not be sent to application clients.', reportError, error);
        }
        throw error;
    }

    function resourceError(url, cause) {
        const error = new Error(`PWA resource could not be cached: ${url}`, {cause});
        error.url = url;
        return error;
    }

    function generationSequenceFromName(name) {
        if (!name.startsWith(generationPrefix)) return 0;
        const remainder = name.slice(generationPrefix.length);
        const separator = remainder.indexOf('|');
        const parsed = Number.parseInt(separator < 0 ? remainder : remainder.slice(0, separator), 10);
        return Number.isInteger(parsed) && parsed > 0 ? parsed : 0;
    }

    async function readMetaRecord() {
        try {
            const metaCache = await caches.open(metaCacheName);
            const response = await metaCache.match(metaUrl);
            if (!response) return null;
            const value = await response.json();
            return value && typeof value === 'object' ? value : null;
        } catch {
            return null;
        }
    }

    async function saveMetaRecord(updater) {
        async function applyMetaUpdate() {
            const existing = await readMetaRecord();
            const next = await updater(existing ?? {nextSeq: 1, active: null, staged: null, clients: {}});
            if (!next) return;
            const metaCache = await caches.open(metaCacheName);
            await metaCache.put(metaUrl, new Response(JSON.stringify(next)));
        }
        metaWrite = metaWrite.then(applyMetaUpdate, applyMetaUpdate);
        return metaWrite;
    }

    async function allocateGeneration(targetManifest) {
        const meta = await readMetaRecord();
        const names = await caches.keys();
        let maxSeq = Number.isInteger(meta?.nextSeq) && meta.nextSeq > 0 ? meta.nextSeq - 1 : 0;
        for (const name of names) {
            maxSeq = Math.max(maxSeq, generationSequenceFromName(name));
        }
        const seq = maxSeq + 1;
        await saveMetaRecord(function advanceGenerationSeq(current) {
            return {
                ...current,
                nextSeq: Math.max(current.nextSeq ?? 1, seq + 1)
            };
        });
        const id = `${seq}|${targetManifest.mode}|${targetManifest.revision}|${targetManifest.appVersion}|${targetManifest.sdkVersion}`;
        return {
            id,
            cacheName: `${generationPrefix}${id}`
        };
    }

    async function loadPriorFallbackCaches(excludeCacheName = null) {
        previousCaches = null;
        const names = await caches.keys();
        const selected = [];
        if (activeGeneration?.cacheName && activeGeneration.cacheName !== excludeCacheName) {
            selected.push(activeGeneration.cacheName);
        }
        const historical = names.filter(
            function previousGeneration(name) {
                return name !== excludeCacheName
                    && name !== metaCacheName
                    && !selected.includes(name)
                    && (name.startsWith(generationPrefix) || name.startsWith(cachePrefix));
            }
        ).sort(function newestGenerationFirst(left, right) {
            const seqDiff = generationSequenceFromName(right) - generationSequenceFromName(left);
            if (seqDiff !== 0) return seqDiff;
            if (left === cacheName) return -1;
            if (right === cacheName) return 1;
            return left < right ? 1 : left > right ? -1 : 0;
        });
        const allNames = [...selected, ...historical];
        previousCaches = Promise.all(allNames.map(function openPriorCache(name) {
            return caches.open(name);
        }));
        return previousCaches;
    }

    async function findCarryForwardResponse(url, excludeCacheName = null) {
        const opened = await loadPriorFallbackCaches(excludeCacheName);
        for (const cache of opened) {
            const response = await cache.match(url);
            if (response) {
                return {cache, response};
            }
        }
        return {cache: null, response: null};
    }

    async function findLegacyCachedResource(url) {
        const names = await caches.keys();
        const ordered = names.filter(
            function legacyCacheCandidate(name) {
                return name.startsWith(cachePrefix) && name !== metaCacheName && !name.startsWith(generationPrefix);
            }
        ).sort(function prioritizeResources(left, right) {
            if (left === cacheName) return -1;
            if (right === cacheName) return 1;
            return 0;
        });
        for (const name of ordered) {
            const cache = await caches.open(name);
            const response = await cache.match(url);
            if (response) {
                return {cache, response, cacheName: name};
            }
        }
        return {cache: null, response: null, cacheName: null};
    }

    async function resolveGenerationByCacheName(targetCacheName) {
        if (!targetCacheName) return null;
        if (refreshGeneration?.cacheName === targetCacheName) return refreshGeneration;
        if (installedGeneration?.cacheName === targetCacheName) return installedGeneration;
        if (activeGeneration?.cacheName === targetCacheName) return activeGeneration;
        if (generationRecords.has(targetCacheName)) return generationRecords.get(targetCacheName);
        try {
            const cache = await caches.open(targetCacheName);
            const response = await cache.match(manifestUrl);
            if (response) {
                const inventory = await readManifest(response.clone());
                return buildGenerationRecord(
                    targetCacheName.startsWith(generationPrefix) ? targetCacheName.slice(generationPrefix.length) : targetCacheName,
                    targetCacheName,
                    inventory
                );
            }
        } catch {
            return null;
        }
        return {
            id: targetCacheName,
            cacheName: targetCacheName,
            manifest: currentManifest,
            ownedUrls,
            navigationAliases
        };
    }

    async function restoreClientPins(meta) {
        if (!meta?.clients || typeof meta.clients !== 'object') return;
        for (const [clientId, pinnedCacheName] of Object.entries(meta.clients)) {
            if (typeof pinnedCacheName !== 'string' || !pinnedCacheName) continue;
            clientGenerations.set(clientId, pinnedCacheName);
            await resolveGenerationByCacheName(pinnedCacheName);
        }
    }

    async function restoreManifest() {
        const meta = await readMetaRecord();
        await restoreClientPins(meta);
        if (meta?.active?.cacheName && meta?.active?.manifest) {
            const inventory = manifestResources(meta.active.manifest);
            activeGeneration = buildGenerationRecord(meta.active.id, meta.active.cacheName, inventory);
            if (sameDeclaration(inventory.value, manifest)) {
                useManifest(inventory);
            }
            return;
        }
        const legacy = await findLegacyCachedResource(manifestUrl);
        if (legacy.response) {
            const inventory = await readManifest(legacy.response.clone());
            activeGeneration = buildGenerationRecord('legacy', legacy.cacheName, inventory);
            if (sameDeclaration(inventory.value, manifest)) {
                useManifest(inventory);
            }
        }
    }

    function currentGeneration() {
        return refreshGeneration ?? installedGeneration ?? activeGeneration ?? {
            id: 'uninstalled',
            cacheName,
            manifest: currentManifest,
            assets: [...ownedUrls],
            ownedUrls,
            navigationAliases
        };
    }

    async function readPinnedGeneration(clientId) {
        if (!clientId) return null;
        if (clientGenerations.has(clientId)) {
            return resolveGenerationByCacheName(clientGenerations.get(clientId));
        }
        const meta = await readMetaRecord();
        const pinnedCacheName = meta?.clients?.[clientId];
        if (typeof pinnedCacheName !== 'string' || !pinnedCacheName) return null;
        clientGenerations.set(clientId, pinnedCacheName);
        return resolveGenerationByCacheName(pinnedCacheName);
    }

    async function pinClientGeneration(clientId, targetCacheName) {
        if (!clientId || !targetCacheName) return;
        clientGenerations.set(clientId, targetCacheName);
        await saveMetaRecord(function recordClientGenerationPin(current) {
            return {
                ...current,
                clients: {
                    ...(current.clients ?? {}),
                    [clientId]: targetCacheName
                }
            };
        }).catch(() => {});
    }

    async function generationHasAllAssets(targetCacheName, assets) {
        try {
            const cache = await caches.open(targetCacheName);
            for (const asset of assets) {
                if (!await cache.match(asset)) {
                    return false;
                }
            }
            return true;
        } catch {
            return false;
        }
    }

    useManifest(manifestResources(manifest));
    const restored = restoreManifest().catch(
        async function reportManifestRestoreFailure(error) {
            try {
                await reportFailure(error);
            } catch (reportError) {
                console.error('PWA manifest restore failure could not be reported.', reportError, error);
            }
        }
    ).finally(
        function manifestRestoreComplete() {
            manifestRestored = true;
        }
    );

    async function fetchResourceIntoGeneration(request, url, {
        targetCacheName,
        baseCacheName = null,
        validate = false,
        useFallbackCaches = false,
        migrateProtocols = false
    }) {
        const targetCache = await caches.open(targetCacheName);
        const alreadyInTarget = await targetCache.match(url);
        let priorResponse = null;
        if (baseCacheName && baseCacheName !== targetCacheName) {
            const baseCache = await caches.open(baseCacheName);
            priorResponse = await baseCache.match(url);
        }
        const carryResponse = !alreadyInTarget && !priorResponse && useFallbackCaches
            ? (await findCarryForwardResponse(url, targetCacheName)).response
            : null;
        const validatorSource = alreadyInTarget ?? priorResponse ?? carryResponse;
        const protocolMigration = Boolean(validatorSource) && !alreadyInTarget && protocolUrls.has(url)
            && (migrateProtocols || !priorResponse);
        if (alreadyInTarget && !validate && !protocolMigration) {
            return {
                response: alreadyInTarget,
                saved: Promise.resolve(),
                checked: false,
                error: null
            };
        }
        try {
            const headers = new Headers(request.headers);
            const modified = protocolMigration ? null : validatorSource?.headers.get('last-modified');
            headers.delete('if-none-match');
            if (modified) {
                headers.set('if-modified-since', modified);
            } else {
                headers.delete('if-modified-since');
            }
            // This conditional request owns validation; CacheStorage owns the durable body.
            const response = await fetch(new Request(request, {headers, cache: 'no-store'}));
            if (response.status === 304 && validatorSource) {
                return {
                    response: validatorSource,
                    saved: alreadyInTarget
                        ? Promise.resolve()
                        : targetCache.put(url, validatorSource.clone()),
                    checked: true,
                    error: null
                };
            }
            if (!response.ok) {
                throw new Error(`PWA resource returned HTTP ${response.status} ${response.statusText}: ${url}`);
            }
            if (url === manifestUrl) {
                // Parse the control document before replacing the last usable inventory.
                await readManifest(response.clone());
            }
            const compareSource = priorResponse ?? alreadyInTarget;
            const previousModified = Date.parse(compareSource?.headers.get('last-modified'));
            const nextModified = Date.parse(response.headers.get('last-modified'));
            const changed = Number.isFinite(previousModified) && Number.isFinite(nextModified)
                && previousModified !== nextModified;
            if (validate && priorUrls && changed) {
                // Keep the prior date before replacement so a failed later metadata write
                // cannot erase a completed resource change across worker termination.
                refreshState.previousModified ??= {};
                refreshState.previousModified[url] ??= previousModified;
                await saveRefreshState();
            }
            return {
                response,
                saved: targetCache.put(url, response.clone()),
                checked: true,
                modified: changed,
                error: null
            };
        } catch (cause) {
            const error = resourceError(url, cause);
            const usableFallback = alreadyInTarget ?? priorResponse;
            if (!usableFallback) {
                throw error;
            }
            return {response: usableFallback, saved: Promise.resolve(), checked: false, error};
        }
    }

    function resourceJob(request, url, validate = false, options = {}) {
        const targetCacheName = options.targetCacheName ?? currentGeneration().cacheName;
        const jobKey = `${targetCacheName}\n${url}`;
        if (resourceJobs.has(jobKey)) {
            return resourceJobs.get(jobKey);
        }
        const job = {
            result: fetchResourceIntoGeneration(request, url, {
                targetCacheName,
                baseCacheName: options.baseCacheName ?? null,
                validate,
                useFallbackCaches: options.useFallbackCaches === true,
                migrateProtocols: options.migrateProtocols === true
            }),
            done: null,
            checked: false
        };
        resourceJobs.set(jobKey, job);
        if (pendingChecks.has(url)) {
            refreshJobs.set(url, job);
        }
        job.done = job.result.then(
            async function finishResource(result) {
                job.checked = result.checked;
                try {
                    await result.saved;
                    if (!result.error && result.checked && priorUrls
                        && (result.modified || (url !== manifestUrl && !priorUrls.has(url)))) {
                        // Record only completed cache writes; a partial cycle may outlive this worker.
                        refreshState.changed = true;
                        changeSaved ??= saveRefreshState();
                        await changeSaved;
                    }
                    return result.error;
                } catch (cause) {
                    return resourceError(url, cause);
                }
            },
            function missingResource(error) {
                return error;
            }
        ).then(
            function releaseResource(error) {
                resourceJobs.delete(jobKey);
                pendingChecks.delete(url);
                if (refreshJobs.get(url) === job) {
                    // Retain cycle outcomes without retaining every completed response stream.
                    refreshJobs.set(url, {
                        result: Promise.resolve({checked: job.checked}),
                        done: Promise.resolve(error)
                    });
                }
                return error;
            }
        );
        return job;
    }

    function resourceResponse(result) {
        return result.response.clone();
    }

    async function populateResources(urls, validate = false, options = {}) {
        let nextAsset = 0;
        const failures = [];
        let allChecked = true;
        async function fetchAssets() {
            while (nextAsset < urls.length) {
                const url = urls[nextAsset++];
                let job = (validate ? refreshJobs.get(url) : null)
                    ?? resourceJob(new Request(url), url, validate, options);
                let error = await job.done;
                if (validate && !error && !(await job.result).checked) {
                    // A concurrent cache carry-forward is complete, but has not checked this file.
                    job = resourceJob(new Request(url), url, true, options);
                    error = await job.done;
                }
                if (error) {
                    failures.push(error);
                }
                if (error || !(await job.result).checked) {
                    allChecked = false;
                }
            }
        }
        const workers = [];
        for (let index = 0; index < Math.min(4, urls.length); index += 1) {
            workers.push(fetchAssets());
        }
        await Promise.all(workers);
        return {failures, allChecked};
    }

    async function populateCache() {
        await restored;
        const meta = await readMetaRecord();
        const reusable = [meta?.staged, meta?.active].find(function matchingInstalledGeneration(candidate) {
            return candidate?.cacheName?.startsWith(generationPrefix)
                && sameDeclaration(candidate.workerManifest ?? candidate.manifest, manifest)
                && manifest.mode !== 'development';
        });
        if (reusable && await generationHasAllAssets(reusable.cacheName, installationAssets)) {
            installedGeneration = buildGenerationRecord(
                reusable.id,
                reusable.cacheName,
                manifestResources(reusable.manifest)
            );
            lastChecked = Date.now();
            return;
        }
        const {id, cacheName: nextCacheName} = await allocateGeneration(manifest);
        const {failures, allChecked} = await populateResources(installationAssets, true, {
            targetCacheName: nextCacheName,
            baseCacheName: activeGeneration?.cacheName ?? null,
            useFallbackCaches: true,
            migrateProtocols: Boolean(activeGeneration && !sameDeclaration(activeGeneration.manifest, manifest))
        });
        if (failures.length > 0) {
            await caches.delete(nextCacheName).catch(() => false);
            throw new AggregateError(failures, 'The PWA resource generation could not be installed.');
        }
        let installedInventory = manifestResources(manifest);
        try {
            const nextCache = await caches.open(nextCacheName);
            const manifestResponse = await nextCache.match(manifestUrl);
            if (manifestResponse) {
                installedInventory = await readManifest(manifestResponse.clone());
            }
        } catch {
            // Retain the manifest bundled with this worker when the manifest URL is excluded.
        }
        installedGeneration = buildGenerationRecord(id, nextCacheName, installedInventory);
        const generationMetadata = {
            id: installedGeneration.id,
            cacheName: installedGeneration.cacheName,
            workerManifest: manifest,
            manifest: installedGeneration.manifest
        };
        if (!activeGeneration) {
            // Initial install commits immediately when no earlier generation serves open windows.
            activeGeneration = installedGeneration;
            await saveMetaRecord(function commitInitialGeneration(current) {
                return {
                    ...current,
                    active: generationMetadata,
                    staged: null
                };
            });
        } else {
            await saveMetaRecord(function recordStagedGeneration(current) {
                return {
                    ...current,
                    staged: generationMetadata
                };
            });
        }
        if (allChecked) {
            lastChecked = Date.now();
        }
    }

    async function pruneUnusedGenerations() {
        const keep = new Set([metaCacheName]);
        const meta = await readMetaRecord();
        if (activeGeneration?.cacheName) keep.add(activeGeneration.cacheName);
        if (installedGeneration?.cacheName) keep.add(installedGeneration.cacheName);
        if (refreshGeneration?.cacheName) keep.add(refreshGeneration.cacheName);
        if (meta?.staged?.cacheName) keep.add(meta.staged.cacheName);
        let liveClients = [];
        try {
            if (self.clients?.matchAll) {
                liveClients = await self.clients.matchAll({type: 'window', includeUncontrolled: true});
            }
        } catch {
            liveClients = [];
        }
        const clientsHaveIds = liveClients.some(function hasClientId(client) { return Boolean(client?.id); });
        if (liveClients.length === 0 || clientsHaveIds) {
            const activeClientIds = new Set(
                liveClients.map(function clientIdentifier(client) { return client?.id; }).filter(Boolean)
            );
            const storedClients = meta?.clients && typeof meta.clients === 'object' ? {...meta.clients} : {};
            let removedPin = false;
            for (const [id, pinnedCacheName] of Object.entries(storedClients)) {
                if (activeClientIds.has(id)) {
                    keep.add(pinnedCacheName);
                } else {
                    delete storedClients[id];
                    clientGenerations.delete(id);
                    removedPin = true;
                }
            }
            for (const [id, pinnedCacheName] of clientGenerations) {
                if (activeClientIds.has(id)) {
                    keep.add(pinnedCacheName);
                } else {
                    clientGenerations.delete(id);
                }
            }
            if (removedPin) {
                await saveMetaRecord(function pruneClosedClientPins(current) {
                    return {
                        ...current,
                        clients: storedClients
                    };
                });
            }
        } else {
            for (const pinnedCacheName of clientGenerations.values()) {
                keep.add(pinnedCacheName);
            }
        }
        if (refreshState?.stagingCacheName) {
            keep.add(refreshState.stagingCacheName);
        }
        const names = await caches.keys();
        for (const name of names) {
            if (name.startsWith(generationPrefix) && !keep.has(name)) {
                await caches.delete(name);
            }
        }
    }

    async function activateGeneration() {
        await restored;
        const promoted = installedGeneration ?? activeGeneration;
        if (promoted && promoted.cacheName.startsWith(generationPrefix)) {
            activeGeneration = promoted;
            await saveMetaRecord(function commitActivatedGeneration(current) {
                const clearStaged = current.staged?.cacheName === promoted.cacheName;
                return {
                    ...current,
                    active: {
                        id: promoted.id,
                        cacheName: promoted.cacheName,
                        manifest: promoted.manifest
                    },
                    ...(clearStaged ? {staged: null} : {})
                };
            });
        }
        await pruneUnusedGenerations();
    }

    function onInstall(event) {
        event.waitUntil(populateCache().catch(reportFailureAndReject));
    }

    function onActivate(event) {
        event.waitUntil(activateGeneration().catch(reportFailureAndReject));
    }

    function checkDue() {
        const interval = currentManifest.mode === 'development' ? 120000 : 900000;
        return lastChecked === null || Date.now() - lastChecked > interval;
    }

    function saveRefreshState() {
        const content = JSON.stringify(refreshState);
        async function writeRefreshState() {
            const metaCache = await caches.open(metaCacheName);
            await metaCache.put(refreshStateUrl, new Response(content));
        }
        // Only writes to this one shared metadata entry require ordering.
        refreshStateWrite = refreshStateWrite.then(writeRefreshState, writeRefreshState);
        return refreshStateWrite;
    }

    async function beginRefresh(baseGen) {
        const metaCache = await caches.open(metaCacheName);
        const pending = await metaCache.match(refreshStateUrl);
        if (pending) {
            refreshState = await pending.json();
            if (!refreshState.stagingCacheName) {
                const {id, cacheName: stagingCacheName} = await allocateGeneration(currentManifest);
                refreshState.stagingId = id;
                refreshState.stagingCacheName = stagingCacheName;
            }
            const stagingCache = await caches.open(refreshState.stagingCacheName);
            const baseCache = baseGen?.cacheName ? await caches.open(baseGen.cacheName) : null;
            for (const [url, previousModified] of Object.entries(refreshState.previousModified ?? {})) {
                const response = (await stagingCache.match(url)) ?? (await baseCache?.match(url));
                const modified = Date.parse(response?.headers.get('last-modified'));
                if (Number.isFinite(modified) && modified !== previousModified) {
                    refreshState.changed = true;
                }
            }
        } else {
            let prior = null;
            let priorCacheName = baseGen?.cacheName ?? null;
            let priorResponse = priorCacheName
                ? await (await caches.open(priorCacheName)).match(manifestUrl)
                : null;
            if (!priorResponse) {
                const legacy = await findLegacyCachedResource(manifestUrl);
                if (legacy.response) {
                    priorResponse = legacy.response;
                    priorCacheName = legacy.cacheName;
                }
            }
            if (priorResponse) {
                try {
                    prior = await readManifest(priorResponse.clone());
                } catch (error) {
                    // An unreadable prior inventory cannot establish additions; normal refresh can replace it.
                    console.error('PWA update detection could not read the prior inventory.', error);
                }
            }
            const {id, cacheName: stagingCacheName} = await allocateGeneration(currentManifest);
            refreshState = {
                assets: prior?.assets ?? null,
                changed: false,
                stagingId: id,
                stagingCacheName,
                baseCacheName: priorCacheName
            };
            // Preserve the pre-refresh inventory before staging any replacement candidate.
            await saveRefreshState();
        }
        priorUrls = refreshState.assets === null ? null : new Set(refreshState.assets);
        changeSaved = null;
    }

    async function refreshResources() {
        await restored;
        if (!checkDue()) {
            return {lastChecked, updateAvailable: false, error: null};
        }
        const baseGen = currentGeneration();
        await beginRefresh(baseGen);
        const stagingCacheName = refreshState.stagingCacheName;
        const baseCacheName = refreshState.baseCacheName ?? baseGen.cacheName;
        const failures = [];
        let remoteInventory = null;
        let inventory = resourceJob(new Request(manifestUrl), manifestUrl, true, {
            targetCacheName: stagingCacheName,
            baseCacheName
        });
        let error = await inventory.done;
        if (!error && !(await inventory.result).checked) {
            inventory = resourceJob(new Request(manifestUrl), manifestUrl, true, {
                targetCacheName: stagingCacheName,
                baseCacheName
            });
            error = await inventory.done;
        }
        if (error) {
            failures.push(error);
        } else {
            try {
                const result = await inventory.result;
                remoteInventory = await readManifest(result.response.clone());
                useManifest(remoteInventory);
            } catch (cause) {
                failures.push(resourceError(manifestUrl, cause));
            }
        }
        const urls = [...ownedUrls].filter(
            function selectedResource(url) {
                return url !== manifestUrl;
            }
        );
        for (const url of urls) {
            pendingChecks.add(url);
        }
        const checked = await populateResources(urls, true, {
            targetCacheName: stagingCacheName,
            baseCacheName
        });
        failures.push(...checked.failures);
        let updateAvailable = false;
        if (failures.length === 0) {
            const metaCache = await caches.open(metaCacheName);
            await metaCache.delete(refreshStateUrl);
            updateAvailable = refreshState.changed === true;
            const committedInventory = remoteInventory ?? manifestResources(currentManifest);
            const committed = buildGenerationRecord(
                refreshState.stagingId,
                stagingCacheName,
                committedInventory
            );
            refreshGeneration = committed;
            activeGeneration = committed;
            if (installedGeneration) {
                installedGeneration = committed;
            }
            await saveMetaRecord(function commitRefreshedGeneration(current) {
                return {
                    ...current,
                    active: {
                        id: committed.id,
                        cacheName: committed.cacheName,
                        manifest: committed.manifest
                    }
                };
            });
            await pruneUnusedGenerations();
            lastChecked = Date.now();
        }
        return {
            lastChecked,
            updateAvailable,
            error: failures.length > 0
                ? errorDetails(new AggregateError(failures, 'PWA resources could not all be updated.'))
                : null
        };
    }

    function refresh(checked) {
        if (Number.isFinite(checked)) {
            lastChecked = Math.max(lastChecked ?? 0, checked);
        }
        if (!refreshTask) {
            refreshTask = refreshResources().finally(
                function releaseRefresh() {
                    refreshTask = null;
                    refreshJobs.clear();
                    refreshState = null;
                    priorUrls = null;
                    changeSaved = null;
                }
            );
        }
        return refreshTask;
    }

    function onMessage(event) {
        if (event.data?.type === 'arcane.pwa.capabilities') {
            try {
                event.source?.postMessage({type: 'arcane.pwa.capabilities', refresh: true, cacheName});
            } catch (error) {
                event.waitUntil(reportFailureAndReject(error));
            }
            return;
        }
        if (event.data?.type === 'arcane.pwa.skipWaiting') {
            const activation = typeof self.skipWaiting === 'function'
                ? Promise.resolve(self.skipWaiting())
                : Promise.resolve();
            const replyPort = event.ports?.[0];
            event.waitUntil(
                activation.then(function notifySkipWaiting() {
                    replyPort?.postMessage({type: 'arcane.pwa.skipWaiting', acknowledged: true});
                    replyPort?.close();
                }).catch(reportFailureAndReject)
            );
            return;
        }
        if (event.data?.type !== 'arcane.pwa.refresh') {
            return;
        }
        const port = event.ports?.[0];
        event.waitUntil(
            refresh(event.data.lastChecked).then(
                async function completeRefresh(result) {
                    port?.postMessage({type: 'arcane.pwa.refreshed', ...result});
                    port?.close();
                    if (result.error) {
                        await reportFailure(result.error);
                    } else if (result.updateAvailable) {
                        await reportUpdate(result);
                    }
                },
                async function failRefresh(error) {
                    port?.postMessage({type: 'arcane.pwa.refreshed', lastChecked, updateAvailable: false, error: errorDetails(error)});
                    port?.close();
                    await reportFailure(error);
                }
            ).catch(reportFailureAndReject)
        );
    }

    function navigationRedirect(url, generation) {
        const aliases = generation?.navigationAliases ?? navigationAliases;
        const exact = aliases.get(url);
        if (exact) return {location: exact, resource: cacheUrl(exact)};
        const source = new URL(url);
        const query = source.search;
        if (!query) return null;
        source.search = '';
        const selected = aliases.get(source.href);
        if (!selected) return null;
        const destination = new URL(selected);
        destination.search = destination.search ? `${destination.search}&${query.slice(1)}` : query;
        return {location: destination.href, resource: cacheUrl(selected)};
    }

    function staticNavigationResource(url, generation) {
        const genOwnedUrls = generation?.ownedUrls ?? ownedUrls;
        const document = new URL(url);
        if (document.origin !== scopeOrigin) return null;
        if (document.pathname.endsWith('/')) {
            document.pathname += 'index.html';
        } else if (!document.search || !/\.html?$/iu.test(document.pathname)) {
            return null;
        }
        document.search = '';
        return genOwnedUrls.has(document.href) ? document.href : null;
    }

    async function selectGenerationForRequest(request, event) {
        if (request.mode === 'navigate') {
            const active = currentGeneration();
            const isNestedFrame = request.destination === 'iframe' || request.destination === 'frame';
            if (isNestedFrame && event.clientId) {
                const parentGen = await readPinnedGeneration(event.clientId);
                if (parentGen) {
                    if (event.resultingClientId) {
                        await pinClientGeneration(event.resultingClientId, parentGen.cacheName);
                    }
                    return parentGen;
                }
            }
            const pinId = event.resultingClientId || event.clientId || null;
            if (pinId) {
                await pinClientGeneration(pinId, active.cacheName);
            }
            return active;
        }
        if (event.clientId) {
            const pinned = await readPinnedGeneration(event.clientId);
            if (pinned) {
                if ((request.destination === 'worker' || request.destination === 'sharedworker')
                    && event.resultingClientId) {
                    await pinClientGeneration(event.resultingClientId, pinned.cacheName);
                }
                return pinned;
            }
        }
        return currentGeneration();
    }

    async function requestedResource(request, url, event) {
        await restored;
        const generation = await selectGenerationForRequest(request, event);
        const genOwnedUrls = generation.ownedUrls ?? ownedUrls;
        const genCacheName = generation.cacheName;
        const selectedQuery = genOwnedUrls.has(url) && new URL(url).search;
        const redirect = request.mode === 'navigate' && !selectedQuery ? navigationRedirect(url, generation) : null;
        if (redirect && cacheUrl(redirect.location) !== url && genOwnedUrls.has(redirect.resource)) {
            return {response: Response.redirect(redirect.location, 302), done: Promise.resolve(null)};
        }
        if (!genOwnedUrls.has(url)) {
            const document = request.mode === 'navigate' ? staticNavigationResource(url, generation) : null;
            if (document) {
                // Reuse only the selected static document body. Keep the navigation URL
                // intact; a query-specific response must never replace this shared entry.
                const targetCache = await caches.open(genCacheName);
                const cachedInGen = await targetCache.match(document);
                if (cachedInGen) {
                    return {response: cachedInGen, done: Promise.resolve(null)};
                }
                const legacy = await findLegacyCachedResource(document);
                if (legacy.response) {
                    return {
                        response: legacy.response,
                        done: targetCache.put(document, legacy.response.clone()).then(function retainedDocument() {
                            return null;
                        })
                    };
                }
            }
            return {response: await fetch(request), done: Promise.resolve(null)};
        }
        const cache = await caches.open(genCacheName);
        const cached = await cache.match(url);
        if (cached) {
            return {response: cached, done: Promise.resolve(null)};
        }
        const job = resourceJob(request, url, pendingChecks.has(url), {targetCacheName: genCacheName});
        return {response: resourceResponse(await job.result), done: job.done};
    }

    function onFetch(event) {
        const request = event.request;
        if (request.method !== 'GET' || request.headers.has('range')) {
            return;
        }
        const url = cacheUrl(request.url);
        if (new URL(url).origin !== scopeOrigin && !ownedUrls.has(url)) {
            return;
        }
        const pinnedGen = event.clientId ? generationRecords.get(clientGenerations.get(event.clientId)) : null;
        const syncGen = pinnedGen ?? currentGeneration();
        if (manifestRestored
            && !(syncGen.ownedUrls?.has(url) || ownedUrls.has(url))
            && !(request.mode === 'navigate' && (navigationRedirect(url, syncGen) || staticNavigationResource(url, syncGen)))) {
            return;
        }
        const resource = requestedResource(request, url, event);
        event.respondWith(
            resource.then(
                function requestedResponse(result) {
                    return result.response;
                }
            )
        );
        event.waitUntil(
            resource.then(
                async function completeRequestedResource(result) {
                    const error = await result.done;
                    if (error) {
                        throw error;
                    }
                }
            ).catch(reportFailureAndReject)
        );
    }

    self.addEventListener('install', onInstall);
    self.addEventListener('activate', onActivate);
    self.addEventListener('fetch', onFetch);
    self.addEventListener('message', onMessage);
}
