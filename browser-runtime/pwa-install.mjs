import Is from './dependencies/strong-type/index.js';
import {arcaneEvents, createArcaneEventSource} from './event-manager.mjs';

const is = new Is(false);
export const PWA_INSTALL_STATE_EVENT = 'arcane.pwa.install.state';
let sharedOwner = null;
let mountedPrompt = null;
const registrationOwners = new Set();

// Internal connection to the registration owner, not a second copy of its state.
export function observePwaRegistration(owner) {
    registrationOwners.add(owner);
    return function releasePwaRegistration() {
        registrationOwners.delete(owner);
    };
}

/** Capture native installation availability once per page, before loading UI. */
export function getPwaInstall() {
    if (sharedOwner && sharedOwner.state.status !== 'disposed') {
        return sharedOwner;
    }
    const owner = {
        get state() { return snapshot(); },
        get ready() { return ready; },
        subscribe, prompt, dismiss, update, dismissUpdate, dispose
    };
    const source = createArcaneEventSource(owner, {
        source: 'arcane.pwa.install', eventTypes: [PWA_INSTALL_STATE_EVENT]
    });
    const listeners = [];
    const displayMode = globalThis.matchMedia?.(
        '(display-mode: standalone), (display-mode: minimal-ui), '
        + '(display-mode: fullscreen), (display-mode: window-controls-overlay)'
    );
    const installedDisplayMode = globalThis.matchMedia?.(
        '(display-mode: standalone), (display-mode: minimal-ui), (display-mode: window-controls-overlay)'
    );
    const manifestUrl = globalThis.document?.querySelector('link[rel~="manifest"]')?.href;
    const dismissalKey = `arcane.pwa.install.dismissed:${manifestUrl ?? globalThis.location?.href ?? ''}`;
    let deferredPrompt = null;
    let disposed = false;
    let dismissed = false;
    let updateAvailable = false;
    let updateDismissed = false;
    let updating = false;
    let status = isRunningAsApp() ? 'running' : 'waiting';
    let outcome = null;
    let error = null;
    let installed = isInstalledApp();
    let storedInstalled = false;
    let storageReady = false;
    let storageError = null;
    let saveTask = null;
    try {
        dismissed = globalThis.sessionStorage?.getItem(dismissalKey) === 'true';
    } catch (storageError) {
        console.warn('Arcane PWA install dismissal could not be read:', storageError);
    }

    function isRunningAsApp() {
        return displayMode?.matches === true || globalThis.navigator?.standalone === true;
    }

    function isInstalledApp() {
        // Ordinary browser fullscreen is not evidence of installation.
        return installedDisplayMode?.matches === true || globalThis.navigator?.standalone === true;
    }

    function snapshot() {
        return {
            status,
            available: storageReady && deferredPrompt !== null && !installed && !isRunningAsApp() && !disposed,
            installed, dismissed, updateAvailable, updateDismissed, outcome, error, storageError
        };
    }

    function publish(nextStatus, nextError = null) {
        if (disposed) return;
        status = nextStatus;
        error = nextError;
        source.dispatch(PWA_INSTALL_STATE_EVENT, snapshot());
    }

    function observe(target, type, listener) {
        if (!is.function(target?.addEventListener)) return;
        target.addEventListener(type, listener);
        listeners.push(function removeInstallListener() {
            target.removeEventListener(type, listener);
        });
    }

    function rememberDismissal() {
        dismissed = true;
        try {
            globalThis.sessionStorage?.setItem(dismissalKey, 'true');
        } catch (storageError) {
            console.warn('Arcane PWA install dismissal could not be saved:', storageError);
        }
    }

    async function loadInstallStorage() {
        if (!globalThis.dbopfs) {
            await import('arcane-os/modules/DBOPFS.js');
        }
        const storage = globalThis.dbopfs;
        if (!storage) {
            throw new Error('PWA installation state could not open DBOPFS.');
        }
        await storage.readyPromise;
        return storage;
    }

    function reportStorageError(failure) {
        storageError = failure;
        console.warn('Arcane PWA installation state could not be persisted or restored:', failure);
        publish(status, error);
    }

    async function restoreInstallation() {
        try {
            const storage = await storageTask;
            const record = await storage.get('pwa', 'installed.json', true);
            storedInstalled = record?.installed === true;
            if (!disposed && storedInstalled) {
                installed = true;
                deferredPrompt = null;
            }
        } catch (failure) {
            reportStorageError(failure);
        }
        storageReady = true;
        if (!disposed) {
            if (installed) {
                publish(isRunningAsApp() ? 'running' : 'installed', error);
            } else if (deferredPrompt && !isRunningAsApp()) {
                publish('available', error);
            } else {
                publish(status, error);
            }
        }
        return snapshot();
    }

    async function saveInstallation() {
        // The initial read avoids rewriting an already remembered installation.
        await ready;
        if (storedInstalled) return;
        const storage = await storageTask;
        await storage.set(
            'pwa',
            'installed.json',
            {installed: true}
        );
        storedInstalled = true;
        storageError = null;
        publish(status, error);
    }

    function rememberInstallation() {
        installed = true;
        deferredPrompt = null;
        // Retain and observe this durable write even if the page owner detaches.
        saveTask ??= saveInstallation().catch(reportStorageError);
    }

    function onBeforeInstallPrompt(event) {
        if (disposed || installed || isRunningAsApp() || status === 'accepted') return;
        event.preventDefault();
        deferredPrompt = event;
        outcome = null;
        publish(storageReady ? 'available' : 'waiting');
    }

    function onInstalled() {
        rememberInstallation();
        // This event may precede Android's completion of WebAPK creation.
        publish('installed');
    }

    function onDisplayModeChange() {
        if (isInstalledApp()) rememberInstallation();
        if (isRunningAsApp()) {
            deferredPrompt = null;
            publish('running');
        } else if (installed) {
            publish('installed');
        } else if (status === 'running') {
            publish('waiting');
        }
    }

    function onPageHide(event) {
        if (!event.persisted) dispose();
    }

    function subscribe(listener, {emitCurrent = true, signal} = {}) {
        function forwardInstallState(event) { listener(event.detail); }
        const unsubscribe = source.on(PWA_INSTALL_STATE_EVENT, forwardInstallState,
            signal ? {signal} : undefined);
        try {
            if (emitCurrent && !signal?.aborted) listener(snapshot());
        } catch (listenerError) {
            unsubscribe();
            throw listenerError;
        }
        return unsubscribe;
    }

    function prompt() {
        if (!snapshot().available) return Promise.resolve(null);
        const event = deferredPrompt;
        deferredPrompt = null;
        publish('prompting');
        let result;
        try {
            // Native user activation must reach prompt() in the same click stack.
            result = event.prompt();
        } catch (promptError) {
            return rejectPrompt(promptError);
        }
        return Promise.resolve(result).then(async function receiveInstallChoice(value) {
            const choice = value ?? await event.userChoice;
            if (!choice || !['accepted', 'dismissed'].includes(choice.outcome)) {
                throw new Error('The browser did not return an installation choice.');
            }
            if (!disposed) {
                outcome = choice.outcome;
                if (status === 'installed' || status === 'running') {
                    publish(status);
                } else {
                    if (outcome === 'dismissed') rememberDismissal();
                    publish(outcome);
                }
            }
            return choice;
        }).catch(rejectPrompt);
    }

    function rejectPrompt(promptError) {
        if (status !== 'installed' && status !== 'running') publish('error', promptError);
        return Promise.reject(promptError);
    }

    function dismiss() {
        if (disposed) return snapshot();
        rememberDismissal();
        publish(status, error);
        return snapshot();
    }

    function onPwaState(event) {
        if (event.source === 'arcane.pwa') receivePwaState(event.detail);
    }

    function receivePwaState(state) {
        const pageUrl = globalThis.location?.href ?? globalThis.document?.baseURI ?? manifestUrl;
        if (state.status === 'disposed' || state.updateAvailable !== true
            || !state.scope || !pageUrl?.startsWith(state.scope) || updateAvailable) return;
        updateAvailable = true;
        publish(status, error);
    }

    function update() {
        if (disposed || !updateAvailable || updating) return false;
        const pageUrl = globalThis.location?.href ?? globalThis.document?.baseURI ?? manifestUrl;
        const waitingOwner = [...registrationOwners].find(function matchingWaitingOwner(registrationOwner) {
            const registrationScope = registrationOwner?.state?.scope;
            return Boolean(registrationScope
                && pageUrl?.startsWith(registrationScope)
                && registrationOwner.state.waiting
                && is.function(registrationOwner.applyUpdate));
        });
        if (waitingOwner) {
            updating = true;
            Promise.resolve(waitingOwner.applyUpdate()).then(
                function reloadUpdatedPage() {
                    if (!disposed) globalThis.location.reload();
                },
                function reloadAfterUpdateError() {
                    if (!disposed) globalThis.location.reload();
                }
            );
            return true;
        }
        // Ordinary reload leaves native unload handlers and application draft ownership intact.
        globalThis.location.reload();
        return true;
    }

    function dismissUpdate() {
        if (disposed) return snapshot();
        updateDismissed = true;
        publish(status, error);
        return snapshot();
    }

    function dispose() {
        if (disposed) return;
        deferredPrompt = null;
        publish('disposed');
        disposed = true;
        for (const removeListener of listeners) removeListener();
        listeners.length = 0;
        source.dispose();
    }

    observe(globalThis, 'beforeinstallprompt', onBeforeInstallPrompt);
    observe(globalThis, 'appinstalled', onInstalled);
    observe(displayMode, 'change', onDisplayModeChange);
    observe(installedDisplayMode, 'change', onDisplayModeChange);
    observe(globalThis, 'pagehide', onPageHide);
    listeners.push(arcaneEvents.subscribe('arcane.pwa.state', onPwaState));
    sharedOwner = owner;
    const storageTask = loadInstallStorage();
    const ready = restoreInstallation();
    for (const registration of registrationOwners) receivePwaState(registration.state);
    if (installed) rememberInstallation();
    return owner;
}

/** Mount one shared, initially hidden install component without delaying the app. */
export function mountPwaInstallPrompt({appName = '', autoDismissSeconds} = {}) {
    const owner = getPwaInstall();
    if (mountedPrompt) return mountedPrompt;
    mountedPrompt = mountComponent().catch(function releaseFailedMount(error) {
        mountedPrompt = null;
        throw error;
    });
    return mountedPrompt;

    async function mountComponent() {
        if (!globalThis.document) return null;
        // Both modules may start independently; saved theme loading is not a barrier.
        await Promise.all([
            import('arcane-os/modules/HTMLImport.js'),
            import('arcane-os/modules/ThemeBootstrap.js')
        ]);
        if (owner.state.status === 'disposed') return null;
        if (!document.body) {
            await new Promise(function waitForComponentParent(resolve) {
                const unsubscribe = owner.subscribe(function observeParentWaitDisposal(state) {
                    if (state.status === 'disposed') completeParentWait();
                }, {emitCurrent: false});
                function completeParentWait() {
                    document.removeEventListener('DOMContentLoaded', completeParentWait);
                    unsubscribe();
                    resolve();
                }
                document.addEventListener('DOMContentLoaded', completeParentWait, {once: true});
            });
        }
        if (owner.state.status === 'disposed') return null;
        const host = document.createElement('html-import');
        host.hidden = true;
        host.dataset.appName = String(appName);
        if (autoDismissSeconds !== undefined && autoDismissSeconds !== null) {
            host.dataset.autoDismissSeconds = String(autoDismissSeconds);
        }
        host.dataset.arcanePwaInstall = '';
        host.setAttribute('href', new URL('../components/pwa-install.html', import.meta.resolve('arcane-os/modules/HTMLImport.js')).href);
        return new Promise(function waitForInstallComponent(resolve, reject) {
            const observer = new MutationObserver(function observeRemovedInstallComponent() {
                if (!host.isConnected) cancelMount();
            });
            const unsubscribe = owner.subscribe(function observeDisposedInstallOwner(state) {
                if (state.status === 'disposed') cancelMount();
            }, {emitCurrent: false});
            function cleanup() {
                observer.disconnect();
                unsubscribe();
                host.removeEventListener('html-import-ready', onReady);
                host.removeEventListener('html-import-error', onError);
            }
            function cancelMount() {
                cleanup();
                host.remove();
                const error = new Error('The PWA install component was removed before it became ready.');
                error.name = 'AbortError';
                reject(error);
            }
            function onReady() {
                cleanup();
                resolve(host);
            }
            function onError(event) {
                cleanup();
                host.remove();
                reject(event.detail?.error ?? new Error('The PWA install component could not load.'));
            }
            host.addEventListener('html-import-ready', onReady);
            host.addEventListener('html-import-error', onError);
            document.body.append(host);
            observer.observe(document.documentElement, {childList: true, subtree: true});
        });
    }
}
