import assert from 'node:assert/strict';
import test from '../src/testing.mjs';
import {createArcaneEventSource} from '../src/event-manager.mjs';

function saveGlobals(keys) {
    const previous = new Map(
        keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
    );
    return function restoreGlobals() {
        for (const [key, descriptor] of previous) {
            if (descriptor === undefined) {
                delete globalThis[key];
            } else {
                Object.defineProperty(globalThis, key, descriptor);
            }
        }
    };
}

function createFakeElement() {
    const attributes = new Map();
    const properties = new Map();
    return {
        dataset: {},
        style: {
            setProperty(name, value) { properties.set(name, String(value)); },
            removeProperty(name) { properties.delete(name); },
            getPropertyValue(name) { return properties.get(name) ?? ''; }
        },
        setAttribute(name, value) { attributes.set(name, String(value)); },
        removeAttribute(name) {
            attributes.delete(name);
            const datasetKey = name.replace(/^data-/u, '').replace(/-([a-z])/gu, (_m, letter) => letter.toUpperCase());
            delete this.dataset[datasetKey];
        },
        getAttribute(name) { return attributes.get(name) ?? null; },
        attributes,
        properties
    };
}

test('shared runtime modules import cleanly in Node without globalThis.window or globalThis.document', async t => {
    const restore = saveGlobals(['window', 'document', 'dbopfs', 'user', 'ai', 'uPlot', 'timeguard']);
    t.after(restore);

    delete globalThis.window;
    delete globalThis.document;

    const [
        timeGuardModule,
        dataMaintenanceModule,
        chartLibraryModule,
        aiModule,
        userModule,
        fileModule,
        chatModule,
        appearanceModule,
        themeModule,
        dblsModule,
        dbopfsModule
    ] = await Promise.all([
        import('../runtime/arcane/modules/TimeGuard.js?isomorphic-no-window'),
        import('../runtime/arcane/modules/DataMaintenance.js?isomorphic-no-window'),
        import('../runtime/arcane/modules/ChartLibrary.js?isomorphic-no-window'),
        import('../runtime/arcane/modules/AI.js?isomorphic-no-window'),
        import('../runtime/arcane/entities/User.js?isomorphic-no-window'),
        import('../runtime/arcane/entities/File.js?isomorphic-no-window'),
        import('../runtime/arcane/entities/Chat.js?isomorphic-no-window'),
        import('../runtime/arcane/modules/AppearancePreferences.js?isomorphic-no-window'),
        import('../runtime/arcane/entities/Theme.js?isomorphic-no-window'),
        import('../runtime/arcane/modules/DBLS.js?isomorphic-no-window'),
        import('../runtime/arcane/modules/DBOPFS.js?isomorphic-no-window')
    ]);

    assert.equal(typeof timeGuardModule.default, 'function');
    assert.equal(typeof dataMaintenanceModule.clearEmptyChatsAndMemories, 'function');
    assert.equal(typeof chartLibraryModule.default, 'function');
    assert.equal(typeof aiModule.default, 'function');
    assert.equal(typeof userModule.default, 'function');
    assert.equal(typeof fileModule.default, 'function');
    assert.equal(typeof chatModule.default, 'function');
    assert.equal(typeof appearanceModule.applyAppearancePreferences, 'function');
    assert.equal(typeof themeModule.default, 'function');
    assert.equal(typeof dblsModule.default, 'function');
    assert.equal(typeof dbopfsModule.default, 'function');
    assert.equal(globalThis.window, undefined);
});

test('TimeGuard operates without window and uses globalThis.window or globalThis.user fallbacks', async t => {
    const restore = saveGlobals(['window', 'user', 'timeguard']);
    t.after(restore);

    delete globalThis.window;
    globalThis.user = {current_time: 1000, last_successful_time: 900};

    const {default: TimeGuard} = await import('../runtime/arcane/modules/TimeGuard.js?isomorphic-guard-direct');
    const guard = new TimeGuard();
    assert.equal(guard.setStoredTime(2000), true);
    assert.equal(guard.setLastSuccessfulCheckTime(1500), true);
    assert.equal(globalThis.user.current_time, 2000);
    assert.equal(globalThis.user.last_successful_time, 1500);
    assert.equal(guard.checkClockRollback(), true);
    assert.equal(guard.checkGracePeriod(), true);
    assert.equal(guard.dispose(), true);

    delete globalThis.user;
    const standalone = new TimeGuard();
    assert.equal(standalone.setStoredTime(3000), true);
    assert.equal(standalone.setLastSuccessfulCheckTime(2500), true);
    assert.equal(standalone.dispose(), true);

    const windowTarget = new EventTarget();
    windowTarget.user = {ready: true, current_time: 4000, last_successful_time: 3500};
    globalThis.window = windowTarget;

    const {default: WindowTimeGuard} = await import('../runtime/arcane/modules/TimeGuard.js?isomorphic-guard-window');
    assert.ok(windowTarget.timeguard instanceof WindowTimeGuard);
    assert.equal(windowTarget.timeguard.ready, true);
    assert.equal(new WindowTimeGuard(), windowTarget.timeguard);
    assert.equal(windowTarget.timeguard.setStoredTime(5000), true);
    assert.equal(windowTarget.user.current_time, 5000);
    assert.equal(windowTarget.timeguard.dispose(), true);
    assert.equal(windowTarget.timeguard, undefined);
});

test('DataMaintenance resolves globalThis.dbopfs without window and prefers globalThis.window.dbopfs when present', async t => {
    const restore = saveGlobals(['window', 'dbopfs']);
    t.after(restore);

    const {clearEmptyChatsAndMemories} = await import('../runtime/arcane/modules/DataMaintenance.js');

    function createMemoryDb({ready = true} = {}) {
        const deleted = [];
        const chats = new Map([
            ['empty-chat.jsonl', []],
            ['kept-chat.jsonl', [{role: 'user', content: 'Hello'}]]
        ]);
        const memories = new Map([
            ['memory-empty-chat.jsonl', {memory: 'Associated with empty chat'}],
            ['memory-blank.jsonl', {memory: '   '}],
            ['memory-kept-chat.jsonl', {memory: 'Durable preference'}]
        ]);
        return {
            ready,
            deleted,
            async getAllKeys(table) {
                return [...(table === 'chats' ? chats : memories).keys()];
            },
            async get(table, key) {
                return (table === 'chats' ? chats : memories).get(key);
            },
            async deleteMany(table, keys) {
                deleted.push({table, keys: [...keys]});
                return keys.map(() => ({status: 'fulfilled'}));
            }
        };
    }

    delete globalThis.window;
    const directDb = createMemoryDb({ready: false});
    globalThis.dbopfs = directDb;

    const pendingResult = clearEmptyChatsAndMemories();
    directDb.ready = true;
    const dbopfsSource = createArcaneEventSource({}, {source: 'dbopfs', eventTypes: ['dbopfs-ready']});
    dbopfsSource.dispatch('dbopfs-ready', {dbopfs: directDb});
    const directResult = await pendingResult;
    dbopfsSource.dispose();

    assert.deepEqual(directResult, {
        checkedChats: 2,
        checkedMemories: 3,
        deletedChats: 1,
        deletedMemories: 2,
        failed: 0
    });
    assert.deepEqual(directDb.deleted, [
        {table: 'chats', keys: ['empty-chat.jsonl']},
        {table: 'memories', keys: ['memory-empty-chat.jsonl', 'memory-blank.jsonl']}
    ]);

    const windowDb = createMemoryDb({ready: true});
    globalThis.window = {dbopfs: windowDb};
    const windowResult = await clearEmptyChatsAndMemories();
    assert.equal(windowResult.deletedChats, 1);
    assert.equal(windowResult.deletedMemories, 2);
});

test('ChartLibrary resolves globalThis.uPlot or globalThis.window.uPlot and rejects cleanly without DOM', async t => {
    const restore = saveGlobals(['window', 'document', 'uPlot']);
    t.after(restore);

    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.uPlot;

    const {default: rejectMissingDom} = await import('../runtime/arcane/modules/ChartLibrary.js?case=no-dom');
    await assert.rejects(rejectMissingDom(), /Unable to load the chart library/);

    const fakePlotGlobal = function FakeUPlotGlobal() {};
    globalThis.uPlot = fakePlotGlobal;
    const {default: loadFromGlobalThis} = await import('../runtime/arcane/modules/ChartLibrary.js?case=global');
    assert.equal(await loadFromGlobalThis(), fakePlotGlobal);

    delete globalThis.uPlot;
    const fakePlotWindow = function FakeUPlotWindow() {};
    globalThis.window = {uPlot: fakePlotWindow};
    const {default: loadFromWindow} = await import('../runtime/arcane/modules/ChartLibrary.js?case=window');
    assert.equal(await loadFromWindow(), fakePlotWindow);
});

test('AI runtime and audio/fetch checks handle missing window and use globalThis fallbacks', async t => {
    const restore = saveGlobals(['window', 'document', 'localStorage', 'AudioContext', 'webkitAudioContext', 'fetch']);
    t.after(restore);

    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.localStorage;
    delete globalThis.AudioContext;
    delete globalThis.webkitAudioContext;

    const {default: AI} = await import('../runtime/arcane/modules/AI.js?isomorphic-ai');
    const instance = new AI();
    assert.ok(instance instanceof AI);

    const unavailableOutput = instance.prepareAudioOutput();
    assert.equal(unavailableOutput.state, 'unavailable');
    assert.ok(unavailableOutput.error instanceof TypeError);
    assert.match(unavailableOutput.error.message, /Audio playback is unavailable/);
    assert.equal(await instance.resumeAudio(), false);

    const windowAudioContexts = [];
    globalThis.window = {
        AudioContext: class FakeWindowAudioContext {
            constructor() {
                this.state = 'running';
                windowAudioContexts.push(this);
            }
            addEventListener() {}
            removeEventListener() {}
            resume() { return Promise.resolve(); }
        }
    };
    const windowAi = new AI();
    const readyOutput = windowAi.prepareAudioOutput();
    assert.equal(readyOutput.state, 'ready');
    assert.equal(readyOutput.error, null);
    assert.equal(windowAudioContexts.length, 1);

    const existingSingleton = new AI();
    globalThis.window = {ai: existingSingleton};
    assert.equal(new AI(), existingSingleton);
});

test('FileEntity and ChatEntity resolve globalThis.dbopfs and globalThis.ai when window is absent', async t => {
    const restore = saveGlobals(['window', 'dbopfs', 'ai']);
    t.after(restore);

    delete globalThis.window;
    const writes = [];
    const chats = new Map();
    globalThis.dbopfs = {
        async readFile(table, name) {
            return {
                async text() { return `${table}:${name}`; }
            };
        },
        async writeFile(table, name, data) {
            writes.push({table, name, data});
            return true;
        },
        async get(table, name) {
            return chats.get(`${table}:${name}`) ?? null;
        },
        async set(table, name, content) {
            chats.set(`${table}:${name}`, content);
            return true;
        }
    };
    let memoryFetches = 0;
    globalThis.ai = {
        async fetch() {
            memoryFetches += 1;
            return {choices: [{message: {content: 'The user greeted without window.'}}]};
        }
    };

    const [{default: FileEntity}, {default: ChatEntity}] = await Promise.all([
        import('../runtime/arcane/entities/File.js?isomorphic-entity'),
        import('../runtime/arcane/entities/Chat.js?isomorphic-entity')
    ]);

    const file = new FileEntity('note.txt', 'notes');
    const opened = await file.open();
    assert.equal(opened.parsed, 'notes:note.txt');
    assert.equal(await file.save('updated'), true);
    assert.deepEqual(writes, [{table: 'notes', name: 'note.txt', data: 'updated'}]);

    const chat = new ChatEntity();
    chat.fileName = 'session.jsonl';
    chat.persist = true;
    await chat.addTurn({
        requestMessage: {role: 'user', content: 'Hello without window'},
        assistantMessage: {role: 'assistant', content: 'Hi!'},
        extractMemory: true
    });
    await chat.settleMemory();
    assert.equal(chats.has(`chats:${chat.fileName}`), true);
    assert.equal(memoryFetches, 1);
    assert.equal(chats.has(`memories:memory-${chat.fileName}`), true);
});

test('AppearancePreferences and Theme tolerate missing document and read globalThis.document when present', async t => {
    const restore = saveGlobals(['document']);
    t.after(restore);

    delete globalThis.document;
    const [{applyAppearancePreferences}, {default: Theme}] = await Promise.all([
        import('../runtime/arcane/modules/AppearancePreferences.js?isomorphic-theme'),
        import('../runtime/arcane/entities/Theme.js?isomorphic-theme')
    ]);

    const values = {'appearance.colorScheme': 'dark', 'appearance.density': 'compact', 'accessibility.reduceMotion': true};
    assert.equal(applyAppearancePreferences(values), values);

    const theme = new Theme({name: 'isomorphic', scheme: 'dark'});
    assert.equal(theme.apply(), theme);
    assert.equal(Theme.clear(), null);

    const root = createFakeElement();
    globalThis.document = {documentElement: root};
    applyAppearancePreferences(values);
    assert.equal(root.dataset.colorScheme, 'dark');
    assert.equal(root.dataset.density, 'compact');
    assert.equal(root.dataset.reduceMotion, 'true');

    theme.apply();
    assert.equal(root.dataset.arcaneSkin, 'custom');
    assert.equal(Theme.clear(), root);
    assert.equal(root.dataset.arcaneSkin, undefined);
});
