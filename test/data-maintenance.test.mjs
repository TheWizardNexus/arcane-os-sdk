import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from '../src/testing.mjs';
import Is from '../browser-runtime/dependencies/strong-type/index.js';

async function maintenanceFixture({clearResult = {checkedChats: 0, checkedMemories: 0, deletedChats: 0, deletedMemories: 0, failed: 0}, clearError = null} = {}) {
    const source = await readFile(
        new URL('../runtime/arcane/components/data-maintenance.html', import.meta.url),
        'utf8'
    );
    const script = source.match(/<script type="module">(?<script>[\s\S]*?)<\/script>/u).groups.script;
    const AsyncFunction = Object.getPrototypeOf(async function componentScript() {}).constructor;

    class FakeElement extends EventTarget {
        constructor(tagName = 'div') {
            super();
            this.tagName = tagName;
            this.children = [];
            this.dataset = {};
            this.attributes = new Map();
            this.innerText = '';
            this.textContent = '';
            this.disabled = false;
            this.hidden = false;
            this.ready = true;
            this.className = '';
        }

        setAttribute(name, value) {
            this.attributes.set(name, String(value));
        }

        getAttribute(name) {
            return this.attributes.get(name) ?? null;
        }

        replaceChildren(...children) {
            this.children = children;
        }

        append(...children) {
            this.children.push(...children);
        }

        async populate(content) {
            this.populated = content;
            return content;
        }

        async open() {
            this.opened = true;
            return true;
        }

        destroy() {
            this.destroyed = true;
        }
    }

    const openButton = new FakeElement('button');
    openButton.innerText = 'Maintenance';
    const maintenanceModal = new FakeElement('html-import');
    const host = new FakeElement('html-import');
    host.shadowRoot = {
        querySelector(selector) {
            if (selector === '#openMaintenance') return openButton;
            if (selector === '#maintenanceModal') return maintenanceModal;
            return null;
        }
    };

    const document = {
        createElement(tagName) {
            return new FakeElement(tagName);
        }
    };
    const publications = [];
    const errors = [];
    let eventSourceDisposed = false;

    async function loadDependency(specifier) {
        if (specifier === 'strong-type') return {default: Is};
        if (specifier === 'arcane-os/logging') {
            return {
                arcaneLogging: {
                    error(...values) { errors.push(values); }
                }
            };
        }
        if (specifier === '../modules/WaitForComponent.js') {
            return {default: async element => element};
        }
        if (specifier === '../modules/DataMaintenance.js') {
            return {
                async clearEmptyChatsAndMemories() {
                    if (clearError) throw clearError;
                    return {...clearResult};
                }
            };
        }
        if (specifier === 'arcane-os/event-manager') {
            return {
                createArcaneEventSource() {
                    return {
                        descriptor: {instanceId: 'maintenance-fixture'},
                        dispatch(type, detail, options) {
                            return {accepted: true, occurrence: {type, detail, ...options}};
                        },
                        dispose() {
                            eventSourceDisposed = true;
                        }
                    };
                },
                projectArcaneDOMEvent(_target, occurrence) {
                    publications.push(occurrence);
                    host.dispatchEvent(new CustomEvent(occurrence.type, {
                        detail: occurrence.publicDetail
                    }));
                    return true;
                }
            };
        }
        throw new Error(`Unknown dependency: ${specifier}`);
    }

    const initialize = new AsyncFunction(
        'loadDependency', 'document',
        script.replaceAll('await import(', 'await loadDependency(')
    );
    await initialize.call(host, loadDependency, document);

    return {
        host,
        openButton,
        maintenanceModal,
        publications,
        errors,
        isDisposed: () => eventSourceDisposed
    };
}

test('data-maintenance preserves default chat and memory cleanup workflow when no custom tasks are registered', async function defaultMaintenance() {
    const empty = await maintenanceFixture();
    await empty.host.open();
    const content = empty.maintenanceModal.populated;
    const status = content.children[4];
    const clearButton = content.children[3];

    assert.equal(content.children[2].hidden, true, 'Task list stays hidden with no custom tasks.');
    await empty.host.runMaintenance();
    assert.equal(status.innerText, 'No empty chats or memories were found.');
    assert.equal(clearButton.disabled, false);

    const complete = empty.publications.find(event => event.type === 'data-maintenance-complete');
    assert.equal(complete.detail.deletedChats, 0);
    assert.equal(complete.detail.deletedMemories, 0);
    assert.deepEqual(complete.detail.tasks, []);

    const deleted = await maintenanceFixture({
        clearResult: {checkedChats: 4, checkedMemories: 3, deletedChats: 2, deletedMemories: 1, failed: 0}
    });
    const result = await deleted.host.runMaintenance();
    assert.equal(result.summary, 'Deleted 2 empty chats and 1 empty or associated memory.');
});

test('data-maintenance supports registering, configuring, executing, and unregistering app maintenance tasks with unified reporting', async function extensibleMaintenanceTasks() {
    const fixture = await maintenanceFixture({
        clearResult: {checkedChats: 3, checkedMemories: 2, deletedChats: 1, deletedMemories: 1, failed: 0}
    });
    const executionOrder = [];
    const reportedProgress = [];

    assert.throws(() => fixture.host.registerTask({label: '', run() {}}), TypeError);
    assert.throws(() => fixture.host.registerTask({label: 'Invalid', run: 'nope'}), TypeError);
    assert.throws(() => fixture.host.configure({includeDefaultTask: 'yes'}), TypeError);

    const unregisterFirst = fixture.host.registerTask({
        id: 'purge-unassessed',
        label: 'Clear unassessed intake records',
        description: 'Removes abandoned triage sessions without risk scores.',
        async run({reportStatus}) {
            executionOrder.push('purge-unassessed');
            reportStatus('Scanning local records');
            reportedProgress.push(fixture.maintenanceModal.populated?.children[4]?.innerText ?? null);
            return {deletedCount: 3};
        }
    });
    fixture.host.registerTask('Prune stale offline caches', async () => {
        executionOrder.push('prune-cache');
        return 'Pruned 2 expired response caches.';
    });

    fixture.host.configure({
        buttonLabel: 'Storage & Recovery',
        title: 'PreCrisis Maintenance',
        actionLabel: 'Run All Maintenance'
    });

    assert.equal(fixture.openButton.innerText, 'Storage & Recovery');
    assert.equal(fixture.host.listTasks().length, 2);

    await fixture.host.open();
    const content = fixture.maintenanceModal.populated;
    const taskList = content.children[2];
    const clearButton = content.children[3];
    const status = content.children[4];
    reportedProgress.length = 0;

    assert.equal(content.children[0].innerText, 'PreCrisis Maintenance');
    assert.equal(clearButton.innerText, 'Run All Maintenance');
    assert.equal(taskList.hidden, false);
    assert.equal(taskList.children.length, 2);

    const summary = await fixture.host.runMaintenance();
    assert.deepEqual(executionOrder, ['purge-unassessed', 'prune-cache']);
    assert.equal(summary.deletedChats, 1);
    assert.equal(summary.deletedMemories, 1);
    assert.equal(summary.failed, 0);
    assert.equal(summary.tasks.length, 2);
    assert.match(status.innerText, /Deleted 1 empty chat and 1 empty or associated memory\./u);
    assert.match(status.innerText, /Clear unassessed intake records: Removed 3 items\./u);
    assert.match(status.innerText, /Prune stale offline caches: Pruned 2 expired response caches\./u);

    const complete = fixture.publications.find(event => event.type === 'data-maintenance-complete');
    assert.equal(complete.publicDetail.tasks.length, 2);
    assert.equal(complete.publicDetail.summary, status.innerText);

    assert.equal(unregisterFirst(), true);
    assert.equal(fixture.host.listTasks().length, 1);
    assert.equal(taskList.children.length, 1);
});

test('data-maintenance isolates task failures, supports includeDefaultTask false, and cleans up on destroy', async function maintenanceErrorIsolationAndTeardown() {
    const fixture = await maintenanceFixture();
    let secondRan = false;
    fixture.host.configure({includeDefaultTask: false});
    fixture.host.registerTask({
        id: 'failing-step',
        label: 'Repair orphaned drafts',
        run() {
            throw new Error('Disk quota read failed');
        }
    });
    fixture.host.registerTask({
        id: 'succeeding-step',
        label: 'Verify local index',
        run() {
            secondRan = true;
            return 'Verified 12 entries.';
        }
    });

    await fixture.host.open();
    const status = fixture.maintenanceModal.populated.children[4];
    const outcome = await fixture.host.runMaintenance();

    assert.equal(secondRan, true);
    assert.equal(outcome.failed, 1);
    assert.equal(outcome.tasks[0].status, 'failed');
    assert.equal(outcome.tasks[1].status, 'complete');
    assert.doesNotMatch(status.innerText, /No empty chats/u);
    assert.match(status.innerText, /Repair orphaned drafts: Unable to complete \(Disk quota read failed\)\./u);
    assert.match(status.innerText, /Verify local index: Verified 12 entries\./u);
    assert.equal(fixture.errors.length, 1);

    assert.equal(fixture.host.destroy(), true);
    assert.equal(fixture.host.destroy(), false);
    assert.equal(fixture.host.listTasks().length, 0);
    assert.equal(fixture.isDisposed(), true);
    assert.equal(fixture.maintenanceModal.destroyed, true);
});
