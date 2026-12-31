import Is from 'strong-type';
import {
    mkdir,
    readFile,
    readdir,
    rmdir,
    unlink,
    writeFile
} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {verifyRuntimeReferenceContracts} from './reference-contract-extractor.mjs';
import {createReferenceModuleContractMap} from './reference-module-contracts.mjs';
import {createReferenceInputs} from './reference-inputs.mjs';

const is = new Is(false);

const scriptPath=fileURLToPath(import.meta.url);
const repositoryRoot=path.resolve(path.dirname(scriptPath),'..');
const referenceOutputRoot=path.join(repositoryRoot,'site','reference');
const canonicalRoot='https://arcane-os-sdk.thewizardnexus.com/';
const manifestOutput='site/reference/reference-manifest.json';
const referenceCssOutput='site/reference/reference.css';
const referenceScriptOutput='site/reference/reference.js';
const authoredVersionPages = [
    'site/index.html',
    'site/quick-start/index.html',
    'site/guides/index.html',
    'site/guides/external-app/index.html',
    'site/guides/native-builds/index.html'
];

function currentPackageVersionText(contents, sdkVersion) {
    // These authored guides describe the current SDK. Historical release records
    // remain in Markdown and are never rewritten by this presentation update.
    const versioned = contents.replace(
        /(arcane-os(?:@| )|Published SDK · |version <code>)\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?/gu,
        function replaceCurrentVersion(match, prefix) {
            return `${prefix}${sdkVersion}`;
        }
    );
    return versioned;
}

const referenceCss=String.raw`.reference-prose {
  min-width: 0;
  overflow-wrap: break-word;
}

.reference-prose > :first-child {
  margin-top: 0;
}

.reference-prose h2,
.reference-prose h3,
.reference-prose h4,
.reference-prose h5,
.reference-prose h6 {
  scroll-margin-top: calc(var(--header-height) + 24px);
}

.reference-prose :where(h2, h3, h4, h5, h6):target {
  border-radius: 8px;
  outline: 2px solid rgb(179 197 255 / 0.7);
  outline-offset: 7px;
}

.reference-prose h2 {
  padding-top: 24px;
  border-top: 1px solid var(--line);
  margin-top: 52px;
}

.reference-prose h2:first-child {
  padding-top: 0;
  border-top: 0;
  margin-top: 0;
}

.reference-prose h3 {
  margin-top: 36px;
  font-size: 1.18rem;
}

.reference-prose h4,
.reference-prose h5,
.reference-prose h6 {
  margin: 28px 0 10px;
  color: white;
  font-size: 0.96rem;
}

.reference-prose :where(ul, ol) {
  padding-inline-start: 1.45rem;
}

.reference-prose :where(p, li) code,
.reference-prose :where(td, th) code {
  border: 1px solid rgb(151 175 255 / 0.14);
  border-radius: 6px;
  background: rgb(117 135 255 / 0.08);
  color: rgb(225 232 255);
  padding: 0.08em 0.32em;
  overflow-wrap: normal;
  word-break: normal;
}

.reference-prose blockquote {
  padding: 2px 0 2px 20px;
  border-left: 3px solid var(--line-strong);
  margin: 24px 0;
  color: var(--muted);
}

.reference-prose hr {
  height: 1px;
  border: 0;
  margin: 48px 0;
  background: var(--line);
}

.reference-prose details {
  padding: 18px 20px;
  border: 1px solid var(--line);
  border-radius: 14px;
  margin: 24px 0;
  background: rgb(7 15 34 / 0.7);
}

.reference-prose summary {
  color: white;
  cursor: pointer;
  font-weight: 750;
}

.reference-prose details[open] summary {
  padding-bottom: 12px;
  border-bottom: 1px solid var(--line);
  margin-bottom: 16px;
}

.reference-prose .table-wrap {
  max-width: 100%;
  margin: 24px 0;
  overflow-x: auto;
  overscroll-behavior-inline: contain;
  scrollbar-gutter: stable;
}

.reference-prose .table-wrap table {
  width: max-content;
  min-width: max(100%, 680px);
  border-collapse: collapse;
}

.reference-prose .table-wrap[data-columns="4"] table {
  min-width: max(100%, 66rem);
}

.reference-prose .table-wrap[data-columns="5"] table {
  min-width: max(100%, 84rem);
}

.reference-prose .table-wrap :where(th, td) {
  padding: 11px 13px;
  border-bottom: 1px solid var(--line);
  text-align: left;
  vertical-align: top;
  overflow-wrap: normal;
  word-break: normal;
  hyphens: none;
}

.reference-prose .table-wrap :where(th, td):first-child {
  min-width: 10rem;
}

.reference-prose .table-wrap :where(th, td) code {
  white-space: nowrap;
}

.reference-prose .table-wrap th {
  color: white;
  background: rgb(117 135 255 / 0.08);
}

.reference-code .code-bar {
  flex-wrap: wrap;
}

.reference-code .code-bar > span:first-child {
  color: rgb(220 229 255);
  font-weight: 760;
}

.reference-code [data-copy-status] {
  min-height: 1em;
  margin-left: auto;
  color: var(--muted);
}

.reference-sidebar {
  max-height: calc(100vh - var(--header-height) - 46px);
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
}

.reference-sidebar section + section {
  margin-top: 22px;
}

.reference-sidebar h2 {
  margin: 0 0 8px;
  color: white;
  font: inherit;
  font-size: 0.68rem;
  font-weight: 780;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}

.reference-sidebar nav {
  margin: 0;
}

.reference-toc nav {
  max-height: calc(100vh - var(--header-height) - 105px);
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
}

.reference-toc .toc-more {
  margin: 10px 0 0 12px;
  color: var(--muted);
  font-size: 0.7rem;
  line-height: 1.45;
}

.reference-toc-compact {
  display: none;
}

.reference-toc-compact nav {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 7px 18px;
}

.reference-toc-compact .toc-more {
  margin-bottom: 0;
  color: var(--muted);
}

.reference-prose :where(a, summary, .table-wrap):focus-visible,
.reference-sidebar a:focus-visible {
  border-radius: 5px;
  outline: 3px solid rgb(179 197 255 / 0.9);
  outline-offset: 3px;
}

.reference-collection-list {
  display: grid;
  gap: 12px;
  padding: 0 !important;
  list-style: none;
}

.reference-collection-list li {
  padding: 16px 18px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: rgb(7 15 34 / 0.58);
}

.reference-collection-list strong {
  display: block;
  margin-bottom: 4px;
  color: white;
}

.module-search {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(180px, 0.32fr) auto;
  gap: 12px;
  align-items: end;
  padding: 18px;
  border: 1px solid var(--line);
  border-radius: 14px;
  margin: 24px 0;
  background: rgb(7 15 34 / 0.7);
}

.module-search label {
  display: grid;
  gap: 7px;
  color: white;
  font-size: 0.78rem;
  font-weight: 760;
}

.module-search :where(input, select, button) {
  min-height: 44px;
  border: 1px solid var(--line-strong);
  border-radius: 9px;
  background: rgb(3 9 23 / 0.95);
  color: white;
  font: inherit;
}

.module-search :where(input, select) {
  padding: 0 12px;
}

.module-search button {
  padding: 0 18px;
  cursor: pointer;
  font-weight: 760;
}

.module-search-status {
  grid-column: 1 / -1;
  margin: 0;
  color: var(--muted);
}

.runtime-module-directory {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
  padding: 0 !important;
  list-style: none;
}

.runtime-module-card {
  padding: 18px;
  border: 1px solid var(--line);
  border-radius: 13px;
  background: rgb(7 15 34 / 0.58);
}

.runtime-module-card h3 {
  margin: 0 0 8px;
  font-size: 1rem;
}

.runtime-module-card p {
  margin: 8px 0;
}

.runtime-module-card dl {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 6px 12px;
  margin: 12px 0;
  font-size: 0.82rem;
}

.runtime-module-card dt {
  color: white;
  font-weight: 760;
}

.runtime-module-card dd {
  margin: 0;
  color: var(--muted);
}

.runtime-module-card[hidden],
.module-search-empty[hidden] {
  display: none;
}

.module-contract-summary {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  padding: 0 !important;
  list-style: none;
}

.module-contract-summary li {
  padding: 14px 16px;
  border: 1px solid var(--line);
  border-radius: 11px;
  background: rgb(7 15 34 / 0.52);
}

@media (max-width: 1280px) {
  .docs-layout {
    grid-template-columns: minmax(150px, 180px) minmax(0, 1fr);
    gap: clamp(24px, 3vw, 42px);
  }

  .reference-toc {
    display: none;
  }

  .reference-toc-compact {
    display: block;
    padding: 14px 16px;
    margin: 0 0 32px;
  }
}

@media (max-width: 980px) {
  .reference-sidebar {
    max-height: none;
    overflow-y: visible;
  }
}

@media (max-width: 900px) {
  .docs-layout {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 760px) {
  .reference-prose h2 {
    margin-top: 42px;
  }

  .reference-prose .table-wrap table {
    min-width: 620px;
  }

  .reference-toc-compact nav {
    grid-template-columns: 1fr;
  }

  .module-search,
  .runtime-module-directory,
  .module-contract-summary {
    grid-template-columns: 1fr;
  }

  .module-search-status {
    grid-column: 1;
  }
}

@media (forced-colors: active) {
  .reference-prose details,
  .reference-collection-list li,
  .runtime-module-card,
  .module-contract-summary li,
  .module-search,
  .reference-prose :where(p, li, td, th) code {
    border-color: CanvasText;
  }
}
`;

const referenceScript=String.raw`export function normalizeModuleSearch(value){
    return String(value??'')
        .normalize('NFKC')
        .toLocaleLowerCase('en-US')
        .replace(/[^\p{L}\p{M}\p{N}]+/gu,' ')
        .trim()
        .split(/\s+/u)
        .filter(Boolean);
}

function searchableModuleText(record){
    if(typeof record?.search==='string')return record.search;
    return [
        record?.name,
        record?.kind,
        record?.summary,
        record?.availability,
        record?.normalization,
        record?.protocol,
        record?.surface,
        ...(Array.isArray(record?.exports)?record.exports:[])
    ].filter(Boolean).join(' ');
}

export function moduleMatchesSearch(record,query,{kind=''}={}){
    if(kind&&record?.kind!==kind)return false;
    const terms=normalizeModuleSearch(query);
    if(terms.length===0)return true;
    const searchable=normalizeModuleSearch(searchableModuleText(record)).join(' ');
    return terms.every(term=>searchable.includes(term));
}

export function filterModuleSearchRecords(records,query='',options={}){
    if(!Array.isArray(records))throw new TypeError('Module records must be an array.');
    return records.filter(record=>moduleMatchesSearch(record,query,options));
}

function setupModuleSearch(root){
    const input=root.querySelector('[data-module-search-input]');
    const kind=root.querySelector('[data-module-kind]');
    const reset=root.querySelector('[data-module-reset]');
    const status=root.querySelector('[data-module-status]');
    const empty=root.querySelector('[data-module-empty]');
    const records=[...root.querySelectorAll('[data-module-record]')];
    if(!input||!kind||!reset||!status||!empty||records.length===0)return;

    const apply=()=>{
        let visible=0;
        for(const element of records){
            const matches=moduleMatchesSearch({
                kind:element.dataset.moduleKind,
                search:element.dataset.moduleSearch
            },input.value,{kind:kind.value});
            element.hidden=!matches;
            if(matches)visible++;
        }
        status.textContent='Showing '+String(visible)+' of '+String(records.length)+' runtime modules.';
        empty.hidden=visible!==0;
    };

    input.addEventListener('input',apply);
    kind.addEventListener('change',apply);
    reset.addEventListener('click',()=>{
        input.value='';
        kind.value='';
        apply();
        input.focus();
    });
    apply();
}

if(typeof document!=='undefined'){
    for(const root of document.querySelectorAll('[data-module-search]')){
        setupModuleSearch(root);
    }
}
`;

const navigationGroups=[
    {
        title:'Start here',
        items:[
            ['Overview','docs/reference/README.md'],
            ['SDK JavaScript API','docs/reference/sdk-api.md'],
            ['CLI','docs/reference/cli.md'],
            ['EventManager','docs/reference/event-manager.md'],
            ['Availability','docs/reference/availability-and-normalization.md'],
            ['Protocols','docs/reference/protocols.md'],
            ['Browser folder without a host','docs/reference/file-browser-output.md','',true],
            ['Behavioral testing','docs/reference/behavioral-testing.md']
        ]
    },
    {
        title:'Runtime',
        items:[
            ['Normalized AI','@reference/ai'],
            ['TWiN Cloud quick start','docs/reference/ai/twin-cloud.md'],
            ['Exact input-token accounting','docs/reference/ai/token-accounting.md','',true],
            ['Browser-WASM AI','docs/reference/ai/browser-wasm.md'],
            ['Browser typed decisions','docs/reference/ai/browser-decisions.md'],
            ['Browser speech','docs/reference/ai/browser-speech.md'],
            ['Roshi HTTP & LAN AI','docs/reference/roshi-providers.md','',true],
            ['Shared WebSocket clients','docs/reference/websocket-client.md'],
            ['Modules','docs/reference/runtime-modules.md'],
            ['Entities','docs/reference/runtime-entities.md'],
            ['Components','docs/reference/runtime-components.md'],
            ['Ollama provider API (advanced)','docs/reference/arcane-ollama.md']
        ]
    },
    {
        title:'Core',
        items:[
            ['Core map','docs/reference/core/README.md'],
            ['Core browser client','docs/reference/core-client.md'],
            ['Native Core runtime','docs/reference/core-runtime.md'],
            ['Development Core services','docs/reference/core-development.md','',true],
            ['Shared Core host','docs/reference/core-shared-host.md','',true],
            ['Native app control','docs/reference/native-app-control.md','',true],
            ['Codex App Server','docs/reference/codex-app-server.md','',true],
            ['Antigravity CLI ACP','docs/reference/antigravity-acp.md','',true],
            ['Roshi MCP Bootstrap & Actions','docs/reference/roshi-bootstrap.md','',true],
            ['MCP STDIO server','docs/reference/mcp-stdio.md','',true],
            ['Local AI through Core','docs/reference/local-ai.md'],
            ['Existing model observation','docs/reference/model-observation.md'],
            ['Native document acquisition','docs/reference/document-acquisition.md'],
            ['Physical execution devices','docs/reference/execution-devices.md'],
            ['Native typed decisions','docs/reference/native-decisions.md','',true],
            ['FLUX.2 Klein 4B','docs/reference/local-image-flux.md'],
            ['SDXL Base 1.0','docs/reference/local-image-sdxl.md'],
            ['Native speech service','docs/reference/native-speech.md'],
            ['Native Nemotron','docs/reference/native-nemotron.md'],
            ['Native Magpie','docs/reference/native-magpie.md'],
            ['Native Whisper','docs/reference/local-whisper.md'],
            ['Intel NPU Whisper','docs/guides/native-whisper-openvino.md','',true],
            ['Native repository workspaces','docs/reference/core-repositories.md'],
            ['Portable Core packaging','docs/reference/core-native-packaging.md'],
            ['Arcane API','docs/reference/core/arcane-api.md'],
            ['Capabilities and admission','@reference/core/capabilities'],
            ['Arcane.ai.chat()','docs/reference/core/reference/arcane-api/ai-and-ollama.md','#arcaneaichat'],
            ['Events','docs/reference/core/arcane-events.md'],
            ['AI contracts','docs/reference/core/arcane-ai-contracts.md'],
            ['Entity exports','docs/reference/core/arcane-entities.md'],
            ['Ollama internals (advanced)','docs/reference/core/ollama-module.md'],
            ['Focused member guides','docs/reference/core/reference/arcane-api/']
        ]
    },
    {
        title:'Data',
        items:[
            ['Machine inventories','docs/reference/inventory/']
        ]
    }
];

const capabilityPolicyRecords=[
    {capability:'ai.inference',methods:'ai.chat ai.profile.current localai.isolated.inspect localai.isolated.question localai.services.recover localai.status ollama.chat ollama.embed ollama.generate speech.status speech.synthesize speech.transcribe',android:'Android projects localai.status, ollama.chat, speech.status, speech.synthesize, and speech.transcribe only to exact application IDs boss and precrisis. The projected ollama.chat stream also admits the correlated ollama.chunk event.',restrictions:'Isolated operations are Kempo-only; localai.services.recover is privileged, exclusive, and limited to exact application IDs boss and precrisis. Kempo also suppresses raw Ollama chat/generate/embed at runtime.'},
    {capability:'ai.models.manage',methods:'ollama.brain.create ollama.copy ollama.create ollama.delete ollama.pull ollama.push ollama.selection.set',restrictions:'Model mutation is Core-only. Brain creation is Settings-only; selection mutation is Settings/Shell-only; operations are exclusive.'},
    {capability:'ai.models.read',methods:'ai.models ollama.models ollama.running ollama.selection.get ollama.show ollama.version',restrictions:'Diagnostics are app-bound to Settings, Shell, or Terminal; selection read is Settings/Shell-only.'},
    {capability:'ai.runtime.manage',methods:'localai.parallel.requests.set',restrictions:'Explicit Core-only, Boss-only, privileged, and exclusive. Automatic mutation is Microsoft NT-only; Linux returns administrator guidance.'},
    {capability:'ai.settings.manage',methods:'ai.provider.models ai.provider.settings.get ai.provider.settings.set ollama.service.settings.get ollama.service.settings.set ollama.settings.get ollama.settings.set',restrictions:'Settings-only. Service mutation is privileged; writes are exclusive.'},
    {capability:'appearance.read',methods:'appearance.current'},
    {capability:'appearance.write',methods:'appearance.apply'},
    {capability:'applications.launch',methods:'apps.launch',android:'Canonical Core + Android method.',restrictions:'Shell/Terminal-only.'},
    {capability:'applications.read',methods:'apps.list',android:'Canonical Core + Android method.',restrictions:'Shell/Terminal-only.'},
    {capability:'development.manage',methods:'development.node.install development.setup',restrictions:'Developer-only; Node installation is privileged; both methods are exclusive.'},
    {capability:'development.read',methods:'development.context development.inspect',restrictions:'Developer-only.'},
    {capability:'diagnostics.read',methods:'diagnostics.get diagnostics.recent'},
    {capability:'environment.protected.read',methods:'environment.get',android:'Canonical Core + Android method.',restrictions:'Vault-only; reveals one protected plaintext value.'},
    {capability:'environment.read',methods:'environment.list',android:'Canonical Core + Android method.',restrictions:'Vault-only.'},
    {capability:'environment.write',methods:'environment.delete environment.set',android:'Canonical Core + Android methods.',restrictions:'Vault-only and exclusive.'},
    {capability:'external.open',methods:'external.open',android:'Canonical Core + Android method; URI schemes remain host-policy restricted.'},
    {capability:'filesystem.directory.select',methods:'filesystem.directory.select'},
    {capability:'firewall.manage',methods:'firewall.disable firewall.enable firewall.install firewall.recover firewall.rollback',restrictions:'Explicit Core-only, Firewall-app-only, privileged, exclusive, and subject to separate caller-auth/simulation rules.'},
    {capability:'firewall.read',methods:'firewall.audit firewall.status',restrictions:'Explicit Core-only and Firewall-app-only.'},
    {capability:'identity.read',methods:'user.current',android:'Canonical Core + Android method.'},
    {capability:'installation.read',methods:'installation.status'},
    {capability:'mail.send',methods:'mail.send',restrictions:'Explicit Core-only and limited to Precrisis/Warrior Spirit.'},
    {capability:'network.status.read',methods:'network.status',android:'Canonical Core + Android method.'},
    {capability:'preferences.read',methods:'preferences.get preferences.list system.failurePolicy.get',restrictions:'Failure-policy read is Settings-only.'},
    {capability:'preferences.write',methods:'preferences.delete preferences.set preferences.setMany system.failurePolicy.set',restrictions:'Failure-policy write is Settings-only and exclusive.'},
    {capability:'provisioning.manage',methods:'installation.ensure installation.uninstaller.open localai.platform.ensure machine.status provisioning.plan requirements.ensure',restrictions:'Provisioner-only. Installation/requirements ensure are privileged; mutating ensures are exclusive.'},
    {capability:'repository.kempo.read',methods:'repository.kempo.snapshot',restrictions:'Kempo-only.'},
    {capability:'repository.kempo.write',methods:'repository.kempo.begin repository.kempo.publish repository.kempo.score',restrictions:'Kempo-only and exclusive.'},
    {capability:'repository.spellwire.read',methods:'repository.spellwire.snapshot',restrictions:'Spellwire-only.'},
    {capability:'requirements.read',methods:'requirements.list'},
    {capability:'session.control',methods:'session.logout system.lock',restrictions:'Shell app type only and exclusive.'},
    {capability:'storage.read',methods:'storage.get storage.list'},
    {capability:'storage.write',methods:'storage.delete storage.set'},
    {capability:'system.metrics.read',methods:'system.metrics'},
    {capability:'system.read',methods:'permissions.status platform.status',android:'platform.status is a canonical Core + Android method.'},
    {capability:'terminal.execute',methods:'terminal.close terminal.list terminal.resize terminal.signal terminal.start terminal.write',android:'All six terminal methods are canonical Core + Android methods.',restrictions:'Terminal-app-only.'},
    {capability:'users.manage',methods:'users.activate users.add users.applyPassword users.list users.resetPassword users.restoreShell users.validate users.verifyShell',restrictions:'Provisioner-only; five operations are privileged and mutating operations are exclusive.'}
].map(record=>({
    ...record,
    methods:record.methods.split(' ')
}));

const capabilityFreeRpcMethods=[
    {method:'app.current',availability:'Core and canonical Android projection'},
    {method:'capabilities.list',availability:'Core only; Android nests authority under platform.status'},
    {method:'system.ping',availability:'Core and canonical Android projection'},
    {method:'version.current',availability:'Core and canonical Android projection'}
];

function posixPath(value){
    return value.split(path.sep).join('/');
}

function repositoryRelative(absolutePath){
    return posixPath(path.relative(repositoryRoot,absolutePath));
}

function safeRepositoryPath(relativePath){
    const absolutePath=path.resolve(repositoryRoot,...relativePath.split('/'));
    const traversal=path.relative(repositoryRoot,absolutePath);
    if(traversal.startsWith('..')||path.isAbsolute(traversal)){
        throw new Error(`Path escapes the repository: ${relativePath}`);
    }
    return absolutePath;
}

function escapeHtml(value){
    return String(value)
        .replaceAll('&','&amp;')
        .replaceAll('<','&lt;')
        .replaceAll('>','&gt;')
        .replaceAll('"','&quot;')
        .replaceAll("'",'&#39;');
}

function plainMarkdown(value){
    return String(value)
        .replace(/<[^>]*>/gu,'')
        .replace(/!\[([^\]]*)\]\([^)]+\)/gu,'$1')
        .replace(/\[([^\]]+)\]\([^)]+\)/gu,'$1')
        .replace(/[`*~]/gu,'')
        .replace(/\s+/gu,' ')
        .trim();
}

function descriptionText(value){
    return plainMarkdown(value);
}

function githubHeadingBase(value){
    return String(value)
        .replace(/<[^>]*>/gu,'')
        .replace(/!?\[([^\]]+)\]\([^)]+\)/gu,'$1')
        .replace(/[`*~]/gu,'')
        .toLowerCase()
        .trim()
        .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu,'')
        .replace(/\s+/gu,'-');
}

export function runtimeModuleSlug(name){
    const withoutExtension=String(name)
        .replace(/[.](?:mjs|js|css|txt)$/iu,'')
        .replace(/[.]min$/iu,'-min')
        .replace(/[.]iife$/iu,'-iife');
    return withoutExtension
        .replace(/([A-Z]+)([A-Z][a-z])/gu,'$1-$2')
        .replace(/([a-z0-9])([A-Z])/gu,'$1-$2')
        .replace(/[^A-Za-z0-9]+/gu,'-')
        .replace(/^-|-$/gu,'')
        .toLowerCase();
}

function runtimeModuleOutput(name){
    return `site/reference/runtime-modules/${runtimeModuleSlug(name)}/index.html`;
}

function createHeadingSlugger(){
    const occurrences=new Map();
    return value=>{
        const base=githubHeadingBase(value);
        const occurrence=occurrences.get(base)??0;
        occurrences.set(base,occurrence+1);
        return occurrence===0?base:`${base}-${String(occurrence)}`;
    };
}

async function filesUnder(directory,filter=()=>true){
    const files=[];
    for(const entry of await readdir(directory,{withFileTypes:true})){
        const entryPath=path.join(directory,entry.name);
        if(entry.isDirectory())files.push(...await filesUnder(entryPath,filter));
        else if(entry.isFile()&&filter(entryPath))files.push(entryPath);
    }
    return files.sort((left,right)=>posixPath(left).localeCompare(posixPath(right)));
}

function sourceRelative(source){
    const normalized=posixPath(source).replace(/^\.\//u,'');
    if(normalized==='docs/guides/native-whisper-openvino.md'){
        return 'guides/native-whisper-openvino.md';
    }
    return normalized.startsWith('docs/reference/')
        ?normalized.slice('docs/reference/'.length)
        :normalized;
}

function outputForReferenceSource(source){
    const relative=sourceRelative(source);
    if(relative==='README.md')return 'site/reference/overview/index.html';
    if(relative.endsWith('/README.md')){
        return `site/reference/${relative.slice(0,-'/README.md'.length)}/index.html`;
    }
    if(!relative.endsWith('.md')){
        throw new Error(`Reference source is not Markdown: ${source}`);
    }
    return `site/reference/${relative.slice(0,-3)}/index.html`;
}

function routeForOutput(output){
    const relative=posixPath(output).replace(/^site\//u,'');
    if(relative.endsWith('/index.html')){
        return relative.slice(0,-'index.html'.length);
    }
    if(relative==='index.html')return '';
    return relative;
}

export function referenceRouteForSource(source){
    return routeForOutput(outputForReferenceSource(source));
}

function relativeOutputHref(currentOutput,targetOutput){
    const currentDirectory=path.posix.dirname(currentOutput);
    if(targetOutput.endsWith('/index.html')||targetOutput==='site/index.html'){
        const targetDirectory=path.posix.dirname(targetOutput);
        const relative=path.posix.relative(currentDirectory,targetDirectory);
        return relative?`${relative}/`:'./';
    }
    const relative=path.posix.relative(currentDirectory,targetOutput);
    return relative||path.posix.basename(targetOutput);
}

function canonicalUrl(route){
    return new URL(route,canonicalRoot).href;
}

function sourceMetadata(markdown,source){
    const normalized=String(markdown).replaceAll('\r\n','\n').replaceAll('\r','\n');
    const titleMatch=/^ {0,3}#\s+(.+?)\s*#*\s*$/mu.exec(normalized);
    if(!titleMatch)throw new Error(`${source} must have one top-level title.`);
    const titleSource=titleMatch[1];
    const remaining=normalized.slice(titleMatch.index+titleMatch[0].length);
    const paragraph=remaining
        .split(/\n[ \t]*\n/u)
        .map(block=>block.trim())
        .find(block=>block&&!/^(?:#{1,6}\s|```|~~~|[-+*]\s|[0-9]+[.)]\s|\|)/u.test(block));
    const title=plainMarkdown(titleSource);
    return {
        title,
        titleId:githubHeadingBase(titleSource),
        description:descriptionText(
            paragraph??`Arcane OS SDK developer reference for ${title}.`
        )
    };
}

function splitLinkTarget(target){
    const hashIndex=target.indexOf('#');
    const beforeHash=hashIndex<0?target:target.slice(0,hashIndex);
    const fragment=hashIndex<0?'':target.slice(hashIndex);
    const queryIndex=beforeHash.indexOf('?');
    return {
        locator:queryIndex<0?beforeHash:beforeHash.slice(0,queryIndex),
        suffix:`${queryIndex<0?'':beforeHash.slice(queryIndex)}${fragment}`
    };
}

function repositoryTarget(source,locator){
    let decoded;
    try{
        decoded=decodeURIComponent(locator);
    }catch{
        throw new Error(`${source} contains an invalid encoded link: ${locator}`);
    }
    return path.posix.normalize(path.posix.join(path.posix.dirname(source),decoded));
}

function mappedPrivateRepositoryLink(value,{output,targets}){
    if(!/^https:\/\/github[.]com\/TheWizardNexus\/(?:ARCANE-OS|arcane-os-sdk)\//iu.test(value)){
        return null;
    }
    if(/^https:\/\/github[.]com\/TheWizardNexus\/arcane-os-sdk\/(?:releases\/tag\/[0-9]+[.][0-9]+[.][0-9]+|actions\/runs\/[0-9]+)(?:[?#].*)?$/iu.test(value)){
        return null;
    }
    const mappings=[
        [/\/docs\/application-data-isolation[.]md(?:#.*)?$/iu,'@reference/module/app-data-scope',''],
        [/\/docs\/intent-envelope[.]md#(?:errors|creation-authority-boundary|public-api)$/iu,'docs/reference/runtime-entities.md','#intentenvelopejs'],
        [/\/docs\/twin-policy-decision[.]md#(?:failure-and-recovery|trusted-creation-boundary|privacy-and-audit-behavior)$/iu,'docs/reference/runtime-entities.md','#twinpolicydecisionjs'],
        [/\/apps\/docs\/guides\/device-support[.]md(?:#.*)?$/iu,'docs/reference/availability-and-normalization.md','']
    ];
    for(const [pattern,targetSource,fragment] of mappings){
        if(!pattern.test(value))continue;
        const target=targets.get(targetSource);
        if(!target)return {textOnly:true};
        return {
            href:`${relativeOutputHref(output,target)}${fragment}`,
            external:false
        };
    }
    return {textOnly:true};
}

function createLinkResolver({source,output,targets}){
    return target=>{
        const value=String(target).trim();
        if(/^(?:javascript|data|vbscript):/iu.test(value)){
            throw new Error(`${source} contains an unsafe link: ${value}`);
        }
        const privateRepository=mappedPrivateRepositoryLink(value,{output,targets});
        if(privateRepository)return privateRepository;
        if(/^(?:https?:|mailto:|\/\/)/iu.test(value)){
            return {href:value,external:true};
        }
        if(value.startsWith('#'))return {href:value,external:false};
        if(value.startsWith('/')){
            throw new Error(`${source} contains a project-unsafe absolute link: ${value}`);
        }
        const {locator,suffix}=splitLinkTarget(value);
        if(!locator)return {href:suffix||'./',external:false};
        const targetSource=repositoryTarget(source,locator).replace(/\/$/u,'');
        const targetOutput=targets.get(targetSource);
        if(targetOutput){
            if(targetOutput===output&&suffix.startsWith('#')){
                return {href:suffix,external:false};
            }
            return {
                href:`${relativeOutputHref(output,targetOutput)}${suffix}`,
                external:false
            };
        }
        if(targetSource==='docs/architecture.md'){
            return {
                href:`${relativeOutputHref(output,'site/architecture/index.html')}${suffix}`,
                external:false
            };
        }
        return {textOnly:true};
    };
}

function closingDelimiter(value,delimiter,start){
    let cursor=start;
    while(cursor<value.length){
        const found=value.indexOf(delimiter,cursor);
        if(found<0)return -1;
        let escapes=0;
        for(let index=found-1;index>=0&&value[index]==='\\';index--)escapes++;
        if(escapes%2===0)return found;
        cursor=found+delimiter.length;
    }
    return -1;
}

function closingBracket(value,start){
    let depth=1;
    let codeWidth=0;
    for(let index=start;index<value.length;index++){
        const character=value[index];
        if(character==='\\'){
            index++;
            continue;
        }
        if(character==='`'){
            let width=1;
            while(value[index+width]==='`')width++;
            if(codeWidth===0)codeWidth=width;
            else if(codeWidth===width)codeWidth=0;
            index+=width-1;
            continue;
        }
        if(codeWidth>0)continue;
        if(character==='[')depth++;
        else if(character===']'){
            depth--;
            if(depth===0)return index;
        }
    }
    return -1;
}

function closingParenthesis(value,start){
    let depth=1;
    let quote='';
    for(let index=start;index<value.length;index++){
        const character=value[index];
        if(character==='\\'){
            index++;
            continue;
        }
        if(quote){
            if(character===quote)quote='';
            continue;
        }
        if(character==='"'||character==="'"){
            quote=character;
            continue;
        }
        if(character==='(')depth++;
        else if(character===')'){
            depth--;
            if(depth===0)return index;
        }
    }
    return -1;
}

function linkDestination(value){
    const trimmed=String(value).trim();
    const angle=/^<([^<>]+)>(?:\s+(?:"([^"]*)"|'([^']*)'|\(([^()]*)\)))?$/u.exec(trimmed);
    if(angle){
        return {href:angle[1],title:angle[2]??angle[3]??angle[4]??''};
    }
    const ordinary=/^(\S+?)(?:\s+(?:"([^"]*)"|'([^']*)'|\(([^()]*)\)))?$/u.exec(trimmed);
    if(!ordinary)return {href:trimmed,title:''};
    return {href:ordinary[1],title:ordinary[2]??ordinary[3]??ordinary[4]??''};
}

function codeSpan(value,index){
    let width=1;
    while(value[index+width]==='`')width++;
    const delimiter='`'.repeat(width);
    const end=closingDelimiter(value,delimiter,index+width);
    if(end<0)return null;
    let text=value.slice(index+width,end).replace(/[\r\n]+/gu,' ');
    if(text.startsWith(' ')&&text.endsWith(' ')&&!/^ +$/u.test(text)){
        text=text.slice(1,-1);
    }
    return {html:`<code>${escapeHtml(text)}</code>`,end:end+width};
}

function inlineLink(value,index,resolveLink,image=false){
    const bracket=image?index+2:index+1;
    const labelEnd=closingBracket(value,bracket);
    if(labelEnd<0||value[labelEnd+1]!=='(')return null;
    const targetEnd=closingParenthesis(value,labelEnd+2);
    if(targetEnd<0)return null;
    const label=value.slice(bracket,labelEnd);
    const {href,title}=linkDestination(value.slice(labelEnd+2,targetEnd));
    const resolved=resolveLink(href);
    if(image){
        const alt=plainMarkdown(label);
        if(resolved.textOnly)return {html:escapeHtml(alt),end:targetEnd+1};
        const titleAttribute=title?` title="${escapeHtml(title)}"`:'';
        return {
            html:`<img src="${escapeHtml(resolved.href)}" alt="${escapeHtml(alt)}"${titleAttribute}>`,
            end:targetEnd+1
        };
    }
    const contents=renderInline(label,resolveLink);
    if(resolved.textOnly)return {html:contents,end:targetEnd+1};
    const titleAttribute=title?` title="${escapeHtml(title)}"`:'';
    const external=resolved.external?' target="_blank" rel="noreferrer"':'';
    return {
        html:`<a href="${escapeHtml(resolved.href)}"${titleAttribute}${external}>${contents}</a>`,
        end:targetEnd+1
    };
}

function renderInline(value,resolveLink){
    const input=String(value);
    let output='';
    let index=0;
    while(index<input.length){
        if(input.startsWith('  \n',index)){
            output+='<br>\n';
            index+=3;
            continue;
        }
        const character=input[index];
        if(character==='\\'){
            if(input[index+1]==='\n'){
                output+='<br>\n';
                index+=2;
            }else if(index+1<input.length){
                output+=escapeHtml(input[index+1]);
                index+=2;
            }else{
                output+='\\';
                index++;
            }
            continue;
        }
        if(character==='`'){
            const span=codeSpan(input,index);
            if(span){
                output+=span.html;
                index=span.end;
                continue;
            }
        }
        if(character==='!'&&input[index+1]==='['){
            const image=inlineLink(input,index,resolveLink,true);
            if(image){
                output+=image.html;
                index=image.end;
                continue;
            }
        }
        if(character==='['){
            const link=inlineLink(input,index,resolveLink);
            if(link){
                output+=link.html;
                index=link.end;
                continue;
            }
        }
        const delimiter=input.startsWith('**',index)||input.startsWith('__',index)
            ?input.slice(index,index+2)
            :input.startsWith('~~',index)
                ?'~~'
                :character==='*'||character==='_'
                    ?character
                    :'';
        if(delimiter){
            const end=closingDelimiter(input,delimiter,index+delimiter.length);
            if(end>index+delimiter.length){
                const contents=renderInline(
                    input.slice(index+delimiter.length,end),
                    resolveLink
                );
                const tag=delimiter==='~~'?'del':delimiter.length===2?'strong':'em';
                output+=`<${tag}>${contents}</${tag}>`;
                index=end+delimiter.length;
                continue;
            }
        }
        if(character==='<'){
            const breakMatch=/^<br\s*\/?>/iu.exec(input.slice(index));
            if(breakMatch){
                output+='<br>';
                index+=breakMatch[0].length;
                continue;
            }
        }
        output+=character==='\n'?'\n':escapeHtml(character);
        index++;
    }
    return output;
}

function tableCells(line){
    let source=String(line).trim();
    if(source.startsWith('|'))source=source.slice(1);
    if(source.endsWith('|'))source=source.slice(0,-1);
    const cells=[];
    let cell='';
    let codeWidth=0;
    for(let index=0;index<source.length;index++){
        const character=source[index];
        if(character==='\\'&&index+1<source.length){
            cell+=character+source[index+1];
            index++;
            continue;
        }
        if(character==='`'){
            let width=1;
            while(source[index+width]==='`')width++;
            if(codeWidth===0)codeWidth=width;
            else if(codeWidth===width)codeWidth=0;
            cell+='`'.repeat(width);
            index+=width-1;
            continue;
        }
        if(character==='|'&&codeWidth===0){
            cells.push(cell.trim());
            cell='';
            continue;
        }
        cell+=character;
    }
    cells.push(cell.trim());
    return cells;
}

function tableDivider(line){
    const cells=tableCells(line);
    return cells.length>0&&cells.every(cell=>/^:?-{3,}:?$/u.test(cell));
}

function listItem(line){
    const match=/^ {0,3}([-+*]|([0-9]+)[.)])\s+(.+)$/u.exec(line);
    if(!match)return null;
    return {
        ordered:Boolean(match[2]),
        start:match[2]?Number(match[2]):null,
        text:match[3]
    };
}

function headingLine(line){
    const match=/^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/u.exec(line);
    return match?{depth:match[1].length,text:match[2]}:null;
}

function fenceLine(line){
    const match=/^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
    return match?{marker:match[1][0],width:match[1].length,info:match[2].trim()}:null;
}

function thematicBreak(line){
    const compact=line.trim().replaceAll(' ','');
    return /^\*{3,}$/u.test(compact)||/^-{3,}$/u.test(compact)||/^_{3,}$/u.test(compact);
}

function blockStart(lines,index){
    const line=lines[index]??'';
    return Boolean(
        headingLine(line)
        ||fenceLine(line)
        ||listItem(line)
        ||/^ {0,3}>/u.test(line)
        ||thematicBreak(line)
        ||(line.includes('|')&&tableDivider(lines[index+1]??''))
    );
}

function renderCodeBlock(text,info){
    const language=(info||'text').split(/\s+/u,1)[0]
        .replace(/[^A-Za-z0-9_+.-]/gu,'')||'text';
    const label=language==='text'?'Code':language;
    const javascript=['js','javascript','mjs'].includes(language.toLowerCase());
    const trimmed=text.trim();
    const copyable=javascript&&trimmed.startsWith('{')&&trimmed.endsWith('}')
        ?`const result = ${trimmed};`
        :text;
    return `<div class="code-block reference-code"><div class="code-bar"><span>${escapeHtml(label)}</span><span data-copy-status role="status" aria-live="polite" aria-atomic="true"></span><button type="button" data-copy-button>Copy</button></div><pre><code class="language-${escapeHtml(language)}">${escapeHtml(copyable)}\n</code></pre></div>\n`;
}

function renderHeading({depth,text},context){
    const id=context.slug(text);
    if(!context.skippedTitle&&depth===1){
        context.skippedTitle=true;
        if(id!==context.metadata.titleId){
            throw new Error(`${context.source} title fragment changed during rendering.`);
        }
        return '';
    }
    let outputDepth=depth;
    if(depth===1){
        context.groupedSections=true;
        outputDepth=2;
    }else if(context.groupedSections){
        outputDepth=Math.min(6,depth+1);
    }
    if(outputDepth===2){
        context.tableOfContents.push({id,label:plainMarkdown(text)});
    }
    return `<h${String(outputDepth)} id="${escapeHtml(id)}">${renderInline(text,context.resolveLink)}</h${String(outputDepth)}>\n`;
}

function renderTable(lines,index,context){
    const headers=tableCells(lines[index]);
    const dividers=tableCells(lines[index+1]);
    const alignments=dividers.map(cell=>{
        const left=cell.startsWith(':');
        const right=cell.endsWith(':');
        return left&&right?'center':right?'right':left?'left':'';
    });
    const rows=[];
    let cursor=index+2;
    while(cursor<lines.length&&lines[cursor].trim()&&lines[cursor].includes('|')){
        if(blockStart(lines,cursor))break;
        rows.push(tableCells(lines[cursor]));
        cursor++;
    }
    const cellHtml=(tag,cell,column)=>{
        const alignment=alignments[column]
            ?` align="${alignments[column]}"`
            :'';
        return `<${tag}${alignment}>${renderInline(cell??'',context.resolveLink)}</${tag}>`;
    };
    const header=`<thead>\n<tr>\n${headers.map((cell,column)=>cellHtml('th',cell,column)).join('\n')}\n</tr>\n</thead>`;
    const body=rows.map(row=>{
        const width=Math.max(headers.length,row.length);
        return `<tr>\n${Array.from({length:width},(_,column)=>cellHtml('td',row[column],column)).join('\n')}\n</tr>`;
    }).join('\n');
    return {
        html:`<div class="table-wrap" data-columns="${String(headers.length)}" role="region" aria-label="Scrollable reference table" tabindex="0"><table>\n${header}\n<tbody>${body}</tbody>\n</table>\n</div>\n`,
        next:cursor
    };
}

function renderList(lines,index,context){
    const first=listItem(lines[index]);
    const items=[];
    let cursor=index;
    while(cursor<lines.length){
        const item=listItem(lines[cursor]);
        if(!item||item.ordered!==first.ordered)break;
        const content=[item.text];
        cursor++;
        while(cursor<lines.length&&lines[cursor].trim()){
            if(listItem(lines[cursor])||blockStart(lines,cursor))break;
            content.push(lines[cursor].replace(/^ {1,4}/u,''));
            cursor++;
        }
        items.push(renderInline(content.join('\n'),context.resolveLink));
        if(!lines[cursor]?.trim()){
            let next=cursor;
            while(next<lines.length&&!lines[next].trim())next++;
            const following=listItem(lines[next]??'');
            if(!following||following.ordered!==first.ordered)break;
            cursor=next;
        }
    }
    const tag=first.ordered?'ol':'ul';
    const start=first.ordered&&first.start!==1?` start="${String(first.start)}"`:'';
    return {
        html:`<${tag}${start}>\n${items.map(item=>`<li>${item}</li>`).join('\n')}\n</${tag}>\n`,
        next:cursor
    };
}

function renderMarkdownBlocks(markdown,context){
    const lines=String(markdown).replaceAll('\r\n','\n').replaceAll('\r','\n').split('\n');
    let output='';
    let index=0;
    while(index<lines.length){
        if(!lines[index].trim()){
            index++;
            continue;
        }
        const fence=fenceLine(lines[index]);
        if(fence){
            const contents=[];
            index++;
            while(index<lines.length){
                const candidate=lines[index].trimStart();
                const run=new RegExp(`^${fence.marker}{${String(fence.width)},}\\s*$`,'u');
                if(run.test(candidate)){
                    index++;
                    break;
                }
                contents.push(lines[index]);
                index++;
            }
            output+=renderCodeBlock(contents.join('\n'),fence.info);
            continue;
        }
        const heading=headingLine(lines[index]);
        if(heading){
            output+=renderHeading(heading,context);
            index++;
            continue;
        }
        if(lines[index].includes('|')&&tableDivider(lines[index+1]??'')){
            const table=renderTable(lines,index,context);
            output+=table.html;
            index=table.next;
            continue;
        }
        if(listItem(lines[index])){
            const list=renderList(lines,index,context);
            output+=list.html;
            index=list.next;
            continue;
        }
        if(/^ {0,3}>/u.test(lines[index])){
            const quoted=[];
            while(index<lines.length){
                const match=/^ {0,3}>\s?(.*)$/u.exec(lines[index]);
                if(!match)break;
                quoted.push(match[1]);
                index++;
            }
            output+=`<blockquote>\n${renderMarkdownBlocks(quoted.join('\n'),context)}</blockquote>\n`;
            continue;
        }
        if(thematicBreak(lines[index])){
            output+='<hr>\n';
            index++;
            continue;
        }
        const paragraph=[];
        while(index<lines.length&&lines[index].trim()){
            if(paragraph.length&&blockStart(lines,index))break;
            paragraph.push(lines[index]);
            index++;
        }
        output+=`<p>${renderInline(paragraph.join('\n'),context.resolveLink)}</p>\n`;
    }
    return output;
}

function renderMarkdown(markdown,options){
    const context={
        ...options,
        resolveLink:createLinkResolver(options),
        slug:createHeadingSlugger(),
        tableOfContents:[],
        skippedTitle:false,
        groupedSections:false
    };
    const normalized=String(markdown).replaceAll('\r\n','\n').replaceAll('\r','\n');
    const detailsPattern=/<details>\s*\n<summary>([\s\S]*?)<\/summary>\s*\n([\s\S]*?)\n<\/details>/giu;
    let cursor=0;
    let body='';
    for(const match of normalized.matchAll(detailsPattern)){
        body+=renderMarkdownBlocks(normalized.slice(cursor,match.index),context);
        body+=`<details><summary>${escapeHtml(plainMarkdown(match[1]))}</summary>\n`;
        body+=renderMarkdownBlocks(match[2].trim(),context);
        body+='</details>\n';
        cursor=match.index+match[0].length;
    }
    body+=renderMarkdownBlocks(normalized.slice(cursor),context);
    return {body,tableOfContents:context.tableOfContents};
}

function navigationHtml({output,targets}){
    return navigationGroups.map(group=>{
        const links=group.items.map(([label,source,fragment='',optional=false])=>{
            const target=targets.get(source.replace(/\/$/u,''));
            // Older selected releases do not contain these newer guide routes.
            if(!target&&optional)return '';
            if(!target)throw new Error(`Navigation target is missing: ${source}`);
            const current=target===output&&!fragment?' aria-current="page"':'';
            return `<a href="${escapeHtml(`${relativeOutputHref(output,target)}${fragment}`)}"${current}>${escapeHtml(label)}</a>`;
        }).join('');
        return `<section><h2>${escapeHtml(group.title)}</h2><nav aria-label="${escapeHtml(group.title)} reference navigation">${links}</nav></section>`;
    }).join('');
}

function tableOfContentsHtml(entries){
    const links=entries.map(entry=>
        `<a href="#${escapeHtml(entry.id)}">${escapeHtml(entry.label)}</a>`
    ).join('');
    return entries.length
        ?`<nav aria-label="On this page">${links}</nav>`
        :'<p class="toc-more">This collection is fully listed in the main content.</p>';
}

function breadcrumbItems({output,title,source,kind}){
    const items=[
        {label:'Docs',target:'site/index.html'},
        {label:'Reference',target:'site/reference/index.html'}
    ];
    if(kind==='inventory-collection'){
        items.push({label:'Inventories'});
        return items;
    }
    if(kind==='runtime-module'){
        items.push({
            label:'Runtime modules',
            target:'site/reference/runtime-modules/index.html'
        });
    }
    if(source?.startsWith('docs/reference/core/')){
        items.push({label:'Core',target:'site/reference/core/index.html'});
        if(source.startsWith('docs/reference/core/reference/arcane-api/')||
            kind==='core-member-collection'){
            items.push({
                label:'Focused member guides',
                target:'site/reference/core/reference/arcane-api/index.html'
            });
        }
    }
    if(source?.startsWith('docs/reference/ai/')){
        items.push({label:'Normalized AI',target:'site/reference/ai/index.html'});
    }
    if(items.at(-1)?.target===output)items.pop();
    items.push({label:title});
    return items;
}

function breadcrumbsHtml(options){
    const items=breadcrumbItems(options);
    return items.map((item,index)=>{
        const last=index===items.length-1;
        const value=item.target&&!last
            ?`<a href="${escapeHtml(relativeOutputHref(options.output,item.target))}">${escapeHtml(item.label)}</a>`
            :`<span${last?' aria-current="page"':''}>${escapeHtml(item.label)}</span>`;
        return `${index?'<span aria-hidden="true">/</span>':''}${value}`;
    }).join('');
}

function renderPage({
    output,
    route,
    source,
    sourceDirectory=false,
    title,
    titleId,
    description,
    body,
    tableOfContents,
    targets,
    kind='markdown',
    publishedVersions
}){
    const siteHome=relativeOutputHref(output,'site/index.html');
    const referenceHome=relativeOutputHref(output,'site/reference/index.html');
    const canonical=canonicalUrl(route);
    const stylesheet=relativeOutputHref(output,'site/styles.css');
    const referenceStylesheet=relativeOutputHref(output,referenceCssOutput);
    const script=relativeOutputHref(output,'site/app.js');
    const referenceScriptHref=relativeOutputHref(output,referenceScriptOutput);
    const icon=relativeOutputHref(output,'site/assets/arcane-sigil-512.png');
    const headerImage=`${canonicalRoot}assets/arcane-os-sdk-readme-header.png`;
    const guides=relativeOutputHref(output,'site/guides/index.html');
    const examples=relativeOutputHref(output,'site/examples/index.html');
    const architecture=relativeOutputHref(output,'site/architecture/index.html');
    const compatibility=relativeOutputHref(output,'site/compatibility/index.html');
    const sdkApi=relativeOutputHref(output,'site/reference/sdk-api/index.html');
    const isSdkApi=output==='site/reference/sdk-api/index.html';
    const compactTableOfContents=tableOfContents.length
        ?`<details class="reference-toc-compact"><summary>On this page</summary>${tableOfContentsHtml(tableOfContents)}</details>`
        :'';
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="theme-color" content="#040915"><meta name="color-scheme" content="dark">
  <meta name="description" content="${escapeHtml(description)}">
  <meta name="robots" content="index, follow"><meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'">
  <link rel="canonical" href="${escapeHtml(canonical)}"><link rel="icon" type="image/png" href="${escapeHtml(icon)}"><link rel="stylesheet" href="${escapeHtml(stylesheet)}"><link rel="stylesheet" href="${escapeHtml(referenceStylesheet)}">
  <meta property="og:type" content="article"><meta property="og:site_name" content="Arcane OS SDK"><meta property="og:title" content="${escapeHtml(title)} · Arcane OS SDK"><meta property="og:description" content="${escapeHtml(description)}"><meta property="og:url" content="${escapeHtml(canonical)}"><meta property="og:image" content="${escapeHtml(headerImage)}"><meta property="og:image:alt" content="Arcane OS SDK — external application SDK and command-line toolchain">
  <meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${escapeHtml(title)} · Arcane OS SDK"><meta name="twitter:description" content="${escapeHtml(description)}"><meta name="twitter:image" content="${escapeHtml(headerImage)}"><meta name="twitter:image:alt" content="Arcane OS SDK — external application SDK and command-line toolchain">
  <title>${escapeHtml(title)} | Arcane OS SDK</title><script src="${escapeHtml(script)}" defer></script><script src="${escapeHtml(referenceScriptHref)}" type="module"></script>
</head>
<body data-page="reference">
  <a class="skip-link" href="#main-content">Skip to content</a>
  <header class="site-header" data-site-header><a class="brand" href="${escapeHtml(siteHome)}" aria-label="Arcane OS SDK documentation home"><img src="${escapeHtml(icon)}" alt="" width="48" height="48"><span><strong>Arcane OS</strong><small>SDK docs</small></span></a><button class="nav-toggle" type="button" aria-expanded="false" aria-controls="primary-navigation" data-nav-toggle><span class="nav-toggle-line" aria-hidden="true"></span><span class="nav-toggle-line" aria-hidden="true"></span><span class="nav-toggle-line" aria-hidden="true"></span><span class="visually-hidden">Open navigation</span></button><nav id="primary-navigation" class="primary-navigation" aria-label="Primary navigation" data-navigation><a href="${escapeHtml(examples)}">Hello World</a><a href="${escapeHtml(guides)}">Guides</a><a href="${escapeHtml(sdkApi)}"${isSdkApi?' aria-current="page"':''}>API</a><a href="${escapeHtml(referenceHome)}"${isSdkApi?'':' aria-current="page"'}>Reference</a><a class="repo-link" href="https://github.com/TheWizardNexus/arcane-os-sdk" target="_blank" rel="noreferrer">GitHub <span aria-hidden="true">↗</span></a></nav></header>
  <main id="main-content">
    <header class="doc-hero section-shell"><nav class="breadcrumbs" aria-label="Breadcrumb">${breadcrumbsHtml({output,title,source,kind})}</nav><p class="eyebrow">Capability first · transport second</p><h1 id="${escapeHtml(titleId)}">${escapeHtml(title)}</h1><p class="doc-lead">${escapeHtml(description)}</p><div class="doc-meta"><span>SDK ${publishedVersions.sdk}</span><span>Runtime ${publishedVersions.runtime}</span><span>Protocol ${publishedVersions.protocol}</span></div></header>
    <div class="docs-layout section-shell">
      <aside class="docs-sidebar reference-sidebar" aria-label="Reference navigation">${navigationHtml({output,targets})}</aside>
      <article class="prose reference-prose" data-reference-source="${escapeHtml(source)}">${compactTableOfContents}${body}</article>
      <aside class="on-this-page reference-toc" aria-label="On this page"><p>On this page</p>${tableOfContentsHtml(tableOfContents)}</aside>
    </div>
  </main>
  <footer class="site-footer section-shell"><a class="brand footer-brand" href="${escapeHtml(siteHome)}" aria-label="Arcane OS SDK documentation home"><img src="${escapeHtml(icon)}" alt="" width="40" height="40"><span><strong>Arcane OS SDK</strong><small>The Wizard Nexus</small></span></a><p>Reference describes SDK ${publishedVersions.sdk}, Core reference ${publishedVersions.runtime}, and protocol ${publishedVersions.protocol}. Check npm for the current registry channel.</p><nav aria-label="Footer navigation"><a href="${escapeHtml(architecture)}">Architecture</a><a href="${escapeHtml(compatibility)}">Compatibility</a><span>AGPL-3.0-only · commercial terms available</span></nav></footer>
</body>
</html>
`;
}

function titleFromSource(contents,source){
    return sourceMetadata(contents,source).title;
}

function collectionBodyForInventories({output,inventoryInputs}){
    const items=inventoryInputs.map(input=>{
        const href=relativeOutputHref(output,input.output);
        return `<li><strong><a href="${escapeHtml(href)}">${escapeHtml(path.posix.basename(input.output))}</a></strong><span>Complete machine-readable reference inventory.</span></li>`;
    }).join('');
    return `<h2 id="machine-readable-inventories">Machine-readable inventories</h2><p>These JSON documents preserve the complete checked reference content for API browsers and contract tooling.</p><ul class="reference-collection-list">${items}</ul>`;
}

function collectionBodyForCoreMembers({output,memberInputs}){
    const items=memberInputs.map(input=>{
        const href=relativeOutputHref(output,input.output);
        return `<li><strong><a href="${escapeHtml(href)}">${escapeHtml(input.title)}</a></strong><span>Focused MDN-style Arcane Core member contracts and safe examples.</span></li>`;
    }).join('');
    return `<h2 id="focused-core-member-guides">Focused Core member guides</h2><p>Choose the capability area first. Each linked page keeps transport details behind the application-facing Arcane contract and preserves stable deep links for individual members.</p><ul class="reference-collection-list">${items}</ul>`;
}

function referenceCodeBlock(language,contents){
    return `<div class="code-block reference-code"><div class="code-bar"><span>${escapeHtml(language)}</span><span data-copy-status role="status" aria-live="polite" aria-atomic="true"></span><button type="button" data-copy-button>Copy</button></div><pre><code class="language-${escapeHtml(language.toLowerCase())}">${escapeHtml(contents)}\n</code></pre></div>`;
}

function moduleSearchText(record){
    return [
        record.name,
        record.kind,
        record.summary,
        record.availability,
        record.protocol,
        record.normalization,
        record.surface,
        ...record.exports
    ].join(' ');
}

function moduleDefaultBinding(record){
    return runtimeModuleSlug(record.name)
        .split('-')
        .map((part,index)=>index?`${part[0]?.toUpperCase()??''}${part.slice(1)}`:part)
        .join('')||'runtimeModule';
}

function moduleLoadCode(record){
    const url=`/node_modules/arcane-os/runtime/arcane/modules/${record.name}`;
    if(record.kind==='stylesheet')return `<link rel="stylesheet" href="${url}">`;
    if(record.kind==='classic-script')return `<script src="${url}"></script>`;
    if(record.kind==='worker')return `const worker = new Worker('${url}');`;
    if(record.kind==='license')return `// Documentation companion: ${url}`;
    if(record.exports.length===1&&record.exports[0]==='default'){
        return `import ${moduleDefaultBinding(record)} from '${url}';`;
    }
    return `import * as module from '${url}';`;
}

function moduleExample(record){
    const examples={
        'AI.js':`import AI from '/node_modules/arcane-os/runtime/arcane/modules/AI.js';

// The application supplies this runtime argument; never put its key in source.
async function sayHello(applicationRuntime) {
    const ai = new AI();
    ai.twinKey = applicationRuntime.twinKey;
    try {
        const response = await ai.fetchRequest(
            {
                messages: [{role: 'user', content: 'Hello!'}]
            }
        );
        console.log(JSON.stringify(response, null, 2));
    } catch (error) {
        console.error(error.code, error.message);
    }
}`,
        'ConfiguredAIChatSession.js':`import ConfiguredAIChatSession from '/node_modules/arcane-os/runtime/arcane/modules/ConfiguredAIChatSession.js';

async function askConfiguredSessionAfterUserChoice() {
    const session = new ConfiguredAIChatSession({
        systemPrompt: 'Answer accurately and briefly.',
        responseLength: 'low',
        chat: async request => ({
            provider: 'demo',
            model: 'echo',
            message: {role: 'assistant', content: String(request.messages.length)}
        })
    });
    const result = await session.send('What can this application do?');
    console.info(result.message.content);
}`,
        'AppDataScope.js':`import {
    resolveApplicationId,
    resolveApplicationLocalStorageKey
} from '/node_modules/arcane-os/runtime/arcane/modules/AppDataScope.js';

const applicationId = await resolveApplicationId();
const countKey = resolveApplicationLocalStorageKey('hello-count', {applicationId});
localStorage.setItem(countKey, '1');`,
        'DirectoryPicker.js':`import DirectoryPicker from '/node_modules/arcane-os/runtime/arcane/modules/DirectoryPicker.js';

const picker = new DirectoryPicker();
if (!picker.available) throw new Error('Native directory selection is unavailable.');
const selection = await picker.select({title: 'Choose a project directory'});
if (!selection.cancelled) console.info(selection.path);`,
        'ThemeBootstrap.js':`import arcaneThemeReady, {
    bootstrapArcaneTheme
} from '/node_modules/arcane-os/runtime/arcane/modules/ThemeBootstrap.js';

const initialTheme = await arcaneThemeReady;
const refreshedTheme = await bootstrapArcaneTheme();
console.info(initialTheme.state, refreshedTheme.state);`,
        'CalculatorEngine.js':`import {evaluateExpression} from '/node_modules/arcane-os/runtime/arcane/modules/CalculatorEngine.js';

const result = evaluateExpression('sqrt(81) + 3 ^ 2');
console.info(result);`,
        'AnsiText.js':`import {stripAnsi} from '/node_modules/arcane-os/runtime/arcane/modules/AnsiText.js';

console.info(stripAnsi('\u001b[32mReady\u001b[0m'));`,
        'Ollama.js':`import ollama from '/node_modules/arcane-os/runtime/arcane/modules/Ollama.js';

// Advanced provider-specific access. Ordinary chat uses Arcane.ai.chat().
const status = await globalThis.Arcane.localAI.status();
const model = status.models.ollama.find(candidate => candidate.runnable === true);
if (!model) throw new Error('No admitted runnable Ollama model is available.');
const response = await ollama.chat({
    model: model.id,
    messages: [{role: 'user', content: 'Reply with one word.'}]
});
console.info(response.message?.content);`,
        'SpeechPlayback.js':`import SpeechPlayback from '/node_modules/arcane-os/runtime/arcane/modules/SpeechPlayback.js';

const audio = document.createElement('audio');
audio.controls = true;
document.body.append(audio);
const speech = new SpeechPlayback({
    audio,
    speech: globalThis.ai,
    onState(detail) {
        console.info(detail.state);
    }
});
await speech.prepare({
    key: 'ready-message',
    parts: ['First complete segment.', '**Second complete segment.**'],
    autoplay: true
});`,
        'TerminalClient.js':`import TerminalClient from '/node_modules/arcane-os/runtime/arcane/modules/TerminalClient.js';

const terminal = new TerminalClient();
if (!terminal.available) throw new Error('The native terminal is unavailable.');
terminal.addEventListener('terminal-output', event => console.info(event.detail.data));
const session = await terminal.start({shell: 'auto', columns: 100, rows: 30});
await terminal.write(session.id, 'node --version\\n');`,
        'IsolatedModelQuestionRunner.js':`import IsolatedModelQuestionRunner from '/node_modules/arcane-os/runtime/arcane/modules/IsolatedModelQuestionRunner.js';

async function askSelectedModel({model, expectedModel, prompt, onPhase}) {
    const runner = new IsolatedModelQuestionRunner({
        localAI: globalThis.Arcane.localAI,
        maxSentences: 5
    });
    await runner.inspectModel(model, expectedModel, 8192);
    return runner.runQuestion({
        model,
        expectedModel,
        prompt,
        systemPrompt: 'Answer only from the supplied question.',
        options: {num_ctx: 8192, temperature: 0.2},
        onPhase
    });
}`
    };
    if(examples[record.name])return examples[record.name];
    if(record.kind!=='esm')return moduleLoadCode(record);
    if(record.exports.length===1&&record.exports[0]==='default'){
        const binding=moduleDefaultBinding(record);
        return `${moduleLoadCode(record)}\n\nif (${binding} === undefined) {\n    throw new Error('The default runtime export is unavailable.');\n}`;
    }
    return `${moduleLoadCode(record)}\n\nconst expectedExports = ${JSON.stringify(record.exports)};\nfor (const name of expectedExports) {\n    if (!Object.hasOwn(module, name)) throw new Error('Missing export: ' + name);\n}`;
}

function reviewedModuleDetails(record){
    if(record.name==='AI.js'){
        return [
            `<h2 id="reviewed-member-contract">Reviewed member contract</h2><p><strong>Constructor:</strong> <code>new AI(llmService='', sttService='', ttsService='', model='', modelTTS='', modelSTT='', options)</code> or object form <code>new AI(options)</code>. Complete-response inference uses <code>fetch(...)</code> or the object form <code>fetchRequest(options)</code>. Incremental inference uses <code>streamMessage(...)</code> or the object form <code>streamRequest(options)</code>. Both forms share provider implementations; the positional public methods remain supported.</p>`,
            `<p><strong>Silent WebAudio output:</strong> <code>prepareAudioOutput()</code> synchronously creates or reuses the AI-owned persistent context without resuming, unmuting, loading a model, creating sources, playing sound, or installing gesture listeners. Its handle exposes <code>kind:'web-audio'</code>, live <code>state</code>, <code>contextState</code>, and <code>error</code>, plus <code>subscribe(listener)</code> with immediate current-state replay, explicit asynchronous <code>resume()</code>, and owner <code>dispose()</code>. <code>AI_AUDIO_OUTPUT_STATE_EVENT</code> is <code>'ai-audio-output-state'</code>; occurrences carry the snapshot in <code>detail</code> and an output-specific <code>operationId</code>. <code>ready</code> means this context is currently running, independently of model, HTML audio, native speech, or future autoplay readiness. <code>playPreparedTTS(prepared,{audioOutput,signal,onState})</code> borrows a live same-AI output and leaves it open after completion or stop. Omission or <code>null</code> preserves the per-playback context and terminal close. Owner disposal stops context-bound playback, observes cleanup and actual close, and releases subscriptions while preserving detached preparation and saved audio. Actual errors remain observable; failed close permits a later disposal retry.</p>`,
            `<p><strong>Provider lifecycle:</strong> the read-only <code>providerRuntime</code> plus <code>setAI(llmService, sttService, ttsService, model, modelTTS, modelSTT, options)</code>, <code>configureProviders(config, options)</code>, <code>transitionAI(llmService, sttService, ttsService, model, modelTTS, modelSTT, options)</code>, <code>transitionProviders(selections, options)</code>, <code>startProviders(options)</code>, and <code>setSpeechMuted(muted)</code> keep LLM, STT, and TTS selection explicit. Each transition stops queued audio, concurrently unloads all three current roles, and then applies replacement routes; <code>transitionAI()</code> returns aggregate runtime status and <code>transitionProviders()</code> returns the configured route configuration. The four selection APIs accept <code>{signal=null,startLanguageModel=true}</code>; omission remains eager. Explicit <code>false</code> registers built-in adapters and updates the AI tuple/routes without preloading, including through later readiness callbacks. Explicit runtime load or startup activates that deferred selection. Accepted old cleanup settles before cancellation prevents replacement configuration/preload; the first owned load receives the signal. A newer accepted selection supersedes older pending transition work, and stale completion cannot alter the newer selection. Cancelled activation stays inactive through readiness callbacks; caller abort after completed settlement does not unload the ready model. Synchronous selection returns and same-route runtime-load join ownership stay unchanged. Selected TWiN Cloud <code>TWIN</code> LLM and Core <code>LOCAL_SPEACH</code> speech expose capability readiness; <code>OLLAMA</code> explicitly preloads its model and confirms residency through <code>running()</code>. Built-in Core speech uses the selected engine and its independent loaded readiness, including retained Nemotron recognition and Magpie PCM synthesis; browser and explicitly selected remote providers retain their separate contracts. Explicit null LLM service and null model in the AI constructor leave the LLM unselected; symmetrically, explicit null STT/TTS service (with null or omitted speech model) or pre-init/constructor speech opt-out flags (<code>{textOnly:true}</code>, <code>{speech:false}</code>, or <code>{stt:false|null,tts:false|null}</code> via the seventh parameter, <code>new AI(options)</code>, or <code>setAIPreferenceRuntimeOverride(user, preferences, options)</code>) leave STT/TTS unselected without registering or shutting down <code>LOCAL_SPEACH</code>, and omit idle <code>stopAudio()</code>/<code>setSpeechMuted(true)</code> churn during startup; omitted/empty values preserve defaults and an existing window.ai is reused.</p>`,
            `<p><strong>Primary methods:</strong> <code>setAI(llmService, sttService, ttsService, model, modelTTS, modelSTT)</code>, <code>streamRequest(options={})</code>, <code>streamMessage(...)</code>, <code>fetchRequest(options={})</code>, <code>fetch(...)</code>, <code>streamTTS(text='', end=false, options={})</code> (third-argument options are available in SDK 0.5.12), <code>finishTTS()</code>, <code>supportsTranscriptionCapture()</code>, <code>createTranscriptionCapture(options)</code>, <code>prepareTTSPlayback(payload,signal)</code>, <code>fetchTTS(payload={}, signal=null)</code>, <code>fetchSTT(audioFile, signal=null)</code>, <code>stopAudio()</code>, <code>resumeAudio(audioContext=null, fromUserGesture=true)</code>, and <code>playAudio(audioChunks=[], audioContext, sourceNode=null, audioType=this.audioType, speechJob=null)</code>. Streaming narration automatically removes repeated same formatting marks from only an outbound speech-input copy. Complete <code>fetchTTS()</code>, audio-file <code>prepareTTSPlayback()</code>, and <code>prepareTTS()</code> use that cleanup by default; their public <code>textFormat:'plain'</code> option preserves supplied speech input. The option leaves streaming cleanup unchanged. Applications omit SDK-internal preparation metadata. Native capture retains exact PCM and complete provisional/final records. Callback requestStop requests a drain without joining; external code awaits stop/done or forceEndpoint. A final ASR segment does not decide conversation completion. Streaming native TTS preparation is inert until play; finished describes playback and released joins native cleanup. streamTTS retains voice, speed and languageCode through an unfinished utterance and finishTTS; changed language first queues its preceding remainder with the old selection.</p>`,
            `<p><strong>Properties and current members:</strong> getters <code>url</code>, <code>urlTTS</code>, and <code>urlSTT</code> expose selected endpoints. <code>license</code> is the established TWiN access-key property used only by remote LLM chat. <code>configured</code> reports chat readiness only, not speech readiness. Public state includes <code>ready</code>, <code>muted</code>, provider/model/reasoning selections, audio format/type/speed, and speech queue state. The spellings <code>nextSentance(job=this.currentSpeechJob)</code> and <code>LOCAL_SPEACH</code> are established public identifiers.</p>`,
            `<p><code>streamRequest()</code> and the default <code>streamMessage()</code> return the full completion for multiple choices, an ordered structural-call array for selected tool output, or the ordinary single-result text/completion otherwise. On the built-in provider route, <code>streamMessage()</code> instead returns the complete response when its <code>returnCompletion</code> argument is true. <code>fetch()</code> and <code>fetchRequest()</code> preserve the selected provider-native response. STT resolves text. Browser speech normalizes the existing Blob/File request to authoritative 16 kHz mono PCM; TTS audio formats follow the selected model catalog; native streaming playback consumes complete ordered PCM. Complete-audio export remains available when the engine supplies it. TTS and playback controls resolve booleans. <code>structuredOutput</code> accepts false/null/undefined, true or <code>json</code>, or a plain JSON Schema. <code>localOnly</code> never selects cloud fallback. Stream chunk callbacks run synchronously; response and stream-completion callbacks are awaited and can reject, while diagnostic request-callback failures are contained.</p>`,
            `<p><strong>Lifecycle:</strong> importing this module imports DBOPFS and User, can initialize their singletons, consumes <code>user-entity-loaded</code> and <code>arcane-ollama-ready</code>, installs <code>globalThis.ai</code>, and emits <code>ai-ready</code>. Operational warnings and failures may be written to the developer console, but the payload logging statements in this runtime are inactive. There is no automatic local-to-cloud fallback.</p>`,
            `<p><strong>Stable errors:</strong> <code>AI_NATIVE_LOCAL_REQUIRED</code>, <code>AI_PROVIDER_NOT_CONFIGURED</code>, <code>AI_MODEL_INVALID</code>, <code>AI_LOCAL_MODEL_REQUIRED</code>, <code>AI_STRUCTURED_OUTPUT_INVALID</code>, <code>AI_REQUIRED_TOOL_UNAVAILABLE</code>, <code>AI_REQUIRED_TOOL_CALL_MISSING</code>, <code>AI_SERVICE_UNREACHABLE</code>, <code>AI_REQUEST_FAILED</code>, <code>AI_REQUEST_ABORTED</code>, <code>AI_ANDROID_NATIVE_SPEECH_UNAVAILABLE</code>, <code>AI_STT_DEVICE_ONLY</code>, and <code>AI_TTS_DEVICE_ONLY</code>. Provider-runtime and shared-speech paths also surface <code>ARCANE_AI_MODEL_AUTHORITY_REQUIRED</code>, <code>ARCANE_AI_PROVIDER_DISPOSED</code>, <code>ARCANE_AI_PROVIDER_RUNTIME_INVALID</code>, <code>ARCANE_AI_PROVIDER_UNAVAILABLE</code>, <code>ARCANE_AI_REQUEST_ABORTED</code>, <code>ARCANE_AI_ROLE_BUSY</code>, <code>ARCANE_AI_ROLE_NOT_READY</code>, <code>ARCANE_AI_INVALID_REQUEST</code>, <code>ARCANE_AI_AUDIO_DECODE_UNAVAILABLE</code>, <code>ARCANE_AI_AUDIO_DECODE_FAILED</code>, <code>ARCANE_AI_INVALID_PROVIDER_RESULT</code>, and <code>ARCANE_AI_UNSUPPORTED_RESPONSE_FORMAT</code>.</p>`
        ].join('');
    }
    if(record.name==='ConfiguredAIChatSession.js'){
        return [
            `<h2 id="reviewed-member-contract">Reviewed member contract</h2><p><code>new ConfiguredAIChatSession(options={})</code> accepts exactly <code>chat</code>, <code>contextBuilder</code>, <code>initialMessages</code>, <code>request</code>, <code>responseLength</code>, and <code>systemPrompt</code>. <code>initialMessages</code> is an array of complete <code>user</code>, <code>assistant</code>, or <code>tool</code> messages with no system role; any <code>tool_calls</code> array contains exactly one structural assistant tool call, which must receive its matching tool result before another user turn or tool-call sequence. Response length is caller preference metadata and does not transform the prompt. The request cannot own <code>messages</code>, <code>stream</code>, <code>tools</code>, or <code>tool_choice</code>.</p>`,
            `<p><code>history()</code> returns a new complete snapshot. <code>clear()</code> preserves the system prompt and throws <code>AI_CHAT_BUSY</code> during a send. <code>prepare(input,options={})</code> performs the bounded request and returns one <code>{response,commit,rollback}</code> transaction. <code>send(input,options={})</code> accepts user or tool input, prepares the request, and commits atomically. Each accepts <code>signal</code>; cancellation is <code>AbortError</code> with code <code>AI_CHAT_ABORTED</code>. An optional async <code>contextBuilder({input,history,signal})</code> receives the input/history snapshot and same cancellation signal, is included only for the current request, and is never committed.</p>`,
            `<p>The default provider resolves <code>globalThis.Arcane.ai.chat</code> at send time, so construction can precede bridge readiness; injection makes the class cross-host. It performs no persistence, streaming, tool execution, rendering, provider selection, or events.</p>`,
            `<p>The injected <code>chat(request)</code> callback may return the prior normalized result or exactly one non-stream OpenAI-compatible choice. The prior form preserves its explicit <code>done</code> boolean; OpenAI-compatible choice normalization sets <code>done:true</code>. Both produce a complete <code>{provider:string|null, model:string|null, message:{role:'assistant',content,tool_calls?}, done:boolean, doneReason:string|null, promptEvalCount:nonnegativeInteger|null, evalCount:nonnegativeInteger|null}</code> result. Tool calls remain structural data and are not executed. Stable failures include <code>AI_CHAT_UNAVAILABLE</code>, <code>AI_CHAT_BUSY</code>, <code>AI_CHAT_CONTEXT_LIMIT</code>, <code>AI_CHAT_INVALID_RESPONSE</code>, and <code>AI_CHAT_ABORTED</code>; an injected provider rejection is preserved and failed/malformed turns do not modify history.</p>`
        ].join('');
    }
    return '';
}

function moduleCapabilityText(record){
    const capabilities={
        'AI.js':'Native local inference and speech paths require admitted Arcane AI methods, normally under `ai.inference`; TWiN Cloud LLM use also requires the application-supplied TWiN access key.',
        'ConfiguredAIChatSession.js':'The default chat function calls `Arcane.ai.chat()`, which requires `ai.inference`. An injected chat function owns its own authority.',
        'CoreLocalModelCatalog.js':'This module is a pure projection over a Core status object supplied by its caller and calls no Core method. The caller that obtains status owns the separate method admission.',
        'DirectoryPicker.js':'The default provider calls `Arcane.filesystem.selectDirectory()` and requires `filesystem.directory.select`.',
        'DevelopmentWorkspace.js':'Native workspace operations require the relevant `development.read` or `development.manage` method admission.',
        'Mail.js':'Core-backed delivery requires `mail.send`; browser/provider-backed delivery owns its configured network authority.',
        'MailTransport.mjs':'The remote endpoint and caller own network authority; a Core `mail.send` call remains separately admitted.',
        'Ollama.js':'Provider-specific calls are admitted per method. Inference commonly requires `ai.inference`; diagnostics, settings, and model management require narrower AI read/manage capabilities and may be app-bound.',
        'IsolatedModelQuestionRunner.js':'Both default Core calls require `ai.inference` and the bound Kempo application. Inspection and question execution are Core-only; question execution is exclusive and cannot be aborted by renderer timeout.',
        'SpeechPlayback.js':'Native speech uses admitted speech methods under `ai.inference`; browser audio playback still requires browser media permission and a user-gesture-compatible lifecycle.',
        'TerminalClient.js':'Native terminal sessions require `terminal.execute` and may be limited to the Terminal application.',
        'AppDataScope.js':'`Arcane.app.current()` is capability-free for a bound Core session. Storage and filesystem operations used after identity resolution keep their own browser or Core authority.',
        'ThemeBootstrap.js':'Theme loading can use `preferences.read` and `appearance.read`; applying or persisting changes can require the corresponding write capability.'
    };
    return capabilities[record.name]
        ??'Shipping this artifact grants no native authority. In-process/browser use needs only the listed Web APIs; every `Arcane.*` method or injected provider remains independently feature-detected and admitted.';
}

function moduleRelatedLinks(record,{output,targets}){
    const common=[
        ['Module index','docs/reference/runtime-modules.md','']
    ];
    const relations={
        'AI.js':[
            ['Normalized AI decision guide','@reference/ai',''],
            ['Arcane.ai.chat()','docs/reference/core/reference/arcane-api/ai-and-ollama.md','#arcaneaichat'],
            ['Arcane.runtime.current()','docs/reference/core/reference/arcane-api/core-and-events.md','#arcaneruntimecurrent'],
            ['Arcane.ai namespace','docs/reference/core/reference/arcane-api/namespaces.md','#arcaneai']
        ],
        'ConfiguredAIChatSession.js':[
            ['Normalized AI decision guide','@reference/ai',''],
            ['Arcane.ai.chat()','docs/reference/core/reference/arcane-api/ai-and-ollama.md','#arcaneaichat']
        ],
        'AppDataScope.js':[
            ['Arcane.app.current()','docs/reference/core/reference/arcane-api/applications-terminal-capabilities.md','#arcaneappcurrent']
        ],
        'CommunicationPreferences.js':[
            ['Arcane.preferences.get()','docs/reference/core/reference/arcane-api/filesystem-storage-preferences-appearance.md','#arcanepreferencesget'],
            ['Arcane.preferences.set()','docs/reference/core/reference/arcane-api/filesystem-storage-preferences-appearance.md','#arcanepreferencesset']
        ],
        'DevelopmentWorkspace.js':[
            ['Development Core methods','docs/reference/core/reference/arcane-api/session-provisioning-diagnostics-development.md','#arcanedevelopmentinspect']
        ],
        'DirectoryPicker.js':[
            ['Arcane.filesystem.selectDirectory()','docs/reference/core/reference/arcane-api/filesystem-storage-preferences-appearance.md','#arcanefilesystemselectdirectory']
        ],
        'Ollama.js':[
            ['Normalized AI decision guide','@reference/ai',''],
            ['Advanced Ollama provider guide','docs/reference/arcane-ollama.md','']
        ],
        'LocalAIReadiness.js':[
            ['Arcane.localAI.status()','docs/reference/core/reference/arcane-api/ai-and-ollama.md','#arcanelocalaistatus'],
            ['Arcane.localAI.recover()','docs/reference/core/reference/arcane-api/ai-and-ollama.md','#arcanelocalairecover'],
            ['Arcane.speech.status()','docs/reference/core/reference/arcane-api/ai-and-ollama.md','#arcanespeechstatus']
        ],
        'Mail.js':[
            ['Arcane.mail.send()','docs/reference/core/reference/arcane-api/applications-terminal-capabilities.md','#arcanemailsend']
        ],
        'PreferenceStore.js':[
            ['Arcane.preferences methods','docs/reference/core/reference/arcane-api/filesystem-storage-preferences-appearance.md','#arcanepreferencesget']
        ],
        'RecordReviewStore.js':[
            ['Arcane.storage methods','docs/reference/core/reference/arcane-api/filesystem-storage-preferences-appearance.md','#arcanestorageget']
        ],
        'SpeechPlayback.js':[
            ['Arcane.speech.synthesize()','docs/reference/core/reference/arcane-api/ai-and-ollama.md','#arcanespeechsynthesize']
        ],
        'SystemAppearance.js':[
            ['Arcane.appearance.current()','docs/reference/core/reference/arcane-api/filesystem-storage-preferences-appearance.md','#arcaneappearancecurrent'],
            ['Arcane.appearance.apply()','docs/reference/core/reference/arcane-api/filesystem-storage-preferences-appearance.md','#arcaneappearanceapply']
        ],
        'TerminalClient.js':[
            ['Terminal Core methods','docs/reference/core/reference/arcane-api/applications-terminal-capabilities.md','#arcaneterminalstart']
        ],
        'ThemeBootstrap.js':[
            ['Arcane.events.on()','docs/reference/core/reference/arcane-api/core-and-events.md','#arcaneeventson'],
            ['ThemeManager.js','@reference/module/theme-manager','']
        ],
        'ThemeManager.js':[
            ['SystemAppearance.js','@reference/module/system-appearance',''],
            ['Appearance Core methods','docs/reference/core/reference/arcane-api/filesystem-storage-preferences-appearance.md','#arcaneappearancecurrent']
        ],
        'AppearancePreferences.js':[
            ['PreferenceStore.js','@reference/module/preference-store',''],
            ['Appearance Core methods','docs/reference/core/reference/arcane-api/filesystem-storage-preferences-appearance.md','#arcaneappearancecurrent']
        ],
        'CommunicationAppController.js':[
            ['CommunicationPreferences.js','@reference/module/communication-preferences','']
        ]
    };
    const items=[...common,...(relations[record.name]??[])];
    const noDirectRelation=relations[record.name]
        ?''
        :'<p>No direct Core call is claimed for this artifact. Any injected provider or consuming module retains its own documented authority.</p>';
    return `${noDirectRelation}<ul>${items.map(([label,source,fragment])=>{
        const target=targets.get(source);
        if(!target)return `<li>${escapeHtml(label)}</li>`;
        return `<li><a href="${escapeHtml(`${relativeOutputHref(output,target)}${fragment}`)}">${escapeHtml(label)}</a></li>`;
    }).join('')}</ul>`;
}

function moduleDirectoryBody({records,output,targets,compact=false,idPrefix='runtime-module'}){
    const kinds=[...new Set(records.map(record=>record.kind))].sort();
    const cards=records.map(record=>{
        const target=targets.get(`@reference/module/${runtimeModuleSlug(record.name)}`);
        const href=relativeOutputHref(output,target);
        const exportsText=record.exports.length?record.exports.join(', '):'No ESM exports';
        const details=compact
            ?`<p>${escapeHtml(record.summary)}</p><p><strong>${escapeHtml(record.kind)}</strong> · ${escapeHtml(record.availability)}</p>`
            :`<p>${escapeHtml(record.summary)}</p><dl><dt>Load</dt><dd><code>${escapeHtml(moduleLoadCode(record))}</code></dd><dt>Exports</dt><dd>${escapeHtml(exportsText)}</dd><dt>Availability</dt><dd>${escapeHtml(record.availability)}</dd><dt>Normalization</dt><dd>${escapeHtml(record.normalization)}</dd></dl>`;
        const moduleAnchor=compact?'':` id="card-${escapeHtml(githubHeadingBase(record.name))}"`;
        return `<li class="runtime-module-card"${moduleAnchor} data-module-record data-module-kind="${escapeHtml(record.kind)}" data-module-search="${escapeHtml(moduleSearchText(record))}"><h3><a href="${escapeHtml(href)}"><code>${escapeHtml(record.name)}</code></a></h3>${details}<p><a href="${escapeHtml(href)}">Full module contract →</a></p></li>`;
    }).join('');
    return `<div data-module-search><div class="module-search"><label for="${escapeHtml(idPrefix)}-query">Search exact names, exports, behavior, or availability<input id="${escapeHtml(idPrefix)}-query" type="search" autocomplete="off" data-module-search-input></label><label for="${escapeHtml(idPrefix)}-kind">Artifact kind<select id="${escapeHtml(idPrefix)}-kind" data-module-kind><option value="">All kinds</option>${kinds.map(kind=>`<option value="${escapeHtml(kind)}">${escapeHtml(kind)}</option>`).join('')}</select></label><button type="button" data-module-reset>Reset</button><p class="module-search-status" data-module-status role="status" aria-live="polite"></p></div><p class="module-search-empty" data-module-empty hidden>No runtime module matches those filters.</p><ul class="runtime-module-directory">${cards}</ul></div>`;
}

export function publicContractSyntax(value){
    if(value===null||value===undefined||String(value).trim()==='')return '—';
    const sanitized=String(value)
        .replace(/this[.]#[A-Za-z_$][\w$]*(?:[(][^()]*[)])?/gu,'<internal default>')
        .replace(/#[A-Za-z_$][\w$]*/gu,'<internal>')
        .replaceAll('#','\\x23');
    if(sanitized.includes('#')){
        throw new Error('A private identifier reached a public runtime contract.');
    }
    return sanitized;
}

function contractTable(label,headers,rows){
    if(!rows.length)return '';
    return `<div class="table-wrap" data-columns="${String(headers.length)}" role="region" aria-label="${escapeHtml(label)}" tabindex="0"><table><thead><tr>${headers.map(header=>`<th>${escapeHtml(header)}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

function contractList(values,emptyText,{code=false}={}){
    if(!values.length)return `<p>${escapeHtml(emptyText)}</p>`;
    return `<ul>${values.map(value=>`<li>${code?`<code>${escapeHtml(value)}</code>`:escapeHtml(value)}</li>`).join('')}</ul>`;
}

function runtimeBindingRows(sourceContract){
    return sourceContract.exports.map(binding=>{
        let signature=binding.rawSignature;
        if(!signature){
            if(['alias','re-export'].includes(binding.form))signature=binding.rawDeclaration;
            else signature=[binding.declarationKind??binding.valueKind??binding.form,binding.name]
                .filter(Boolean).join(' ');
        }
        const shape=[binding.form,binding.valueKind].filter(Boolean).filter((value,index,list)=>list.indexOf(value)===index).join(' · ');
        return `<tr><td><code>${escapeHtml(binding.name)}</code></td><td>${escapeHtml(shape)}</td><td><code>${escapeHtml(publicContractSyntax(signature))}</code></td><td><code>${escapeHtml(publicContractSyntax(binding.parameters))}</code></td></tr>`;
    });
}

function runtimeCallableRows(sourceContract){
    return sourceContract.reviewedCallables.map(callable=>{
        const pathName=callable.owner
            ?`${callable.owner}.${callable.name}`
            :callable.exportName??callable.name;
        return `<tr><td><code>${escapeHtml(pathName)}</code></td><td>${escapeHtml(callable.targetKind)}</td><td><code>${escapeHtml(publicContractSyntax(callable.rawSignature))}</code></td><td><code>${escapeHtml(publicContractSyntax(callable.parameters))}</code></td></tr>`;
    });
}

function runtimePublicMemberRows(sourceContract){
    const rows=[];
    const constructors=new Set();
    const fields=new Set();
    for(const binding of sourceContract.exports){
        const classContract=binding.classContract;
        if(!classContract)continue;
        const owner=classContract.name??binding.localName??binding.name;
        if(classContract.constructor){
            const key=`${owner}:${classContract.constructor.range.start}`;
            if(!constructors.has(key)){
                constructors.add(key);
                rows.push(`<tr><td><code>${escapeHtml(`${owner}.constructor`)}</code></td><td>constructor</td><td><code>${escapeHtml(publicContractSyntax(classContract.constructor.rawSignature))}</code></td><td><code>${escapeHtml(publicContractSyntax(classContract.constructor.parameters))}</code></td></tr>`);
            }
        }
        for(const field of classContract.fields){
            const key=`${owner}:${field.range.start}`;
            if(fields.has(key))continue;
            fields.add(key);
            rows.push(`<tr><td><code>${escapeHtml(`${owner}.${field.name}`)}</code></td><td>${field.static?'static field':'field'}</td><td><code>${escapeHtml(publicContractSyntax(field.rawDeclaration))}</code></td><td>—</td></tr>`);
        }
    }
    for(const member of sourceContract.publicMembers){
        const modifiers=[member.static?'static':'',member.async?'async':'',member.generator?'generator':'',member.kind]
            .filter(Boolean).join(' ');
        rows.push(`<tr><td><code>${escapeHtml(`${member.owner}.${member.name}`)}</code></td><td>${escapeHtml(modifiers)}</td><td><code>${escapeHtml(publicContractSyntax(member.rawSignature??member.rawDeclaration))}</code></td><td><code>${escapeHtml(publicContractSyntax(member.parameters))}</code></td></tr>`);
    }
    return rows;
}

function identifierAppears(source,name){
    const pattern=name.replace(/[.*+?^${}()|[\]\\]/gu,'\\$&');
    return new RegExp(`(^|[^A-Za-z0-9_$])${pattern}([^A-Za-z0-9_$]|$)`,'u').test(source);
}

function copyableModuleExample(record,semanticContract,sourceContract){
    const example=semanticContract.example.trim().replaceAll(
        '/arcane/modules/', '/node_modules/arcane-os/runtime/arcane/modules/'
    );
    if(record.kind!=='esm'
        ||example.includes(`/node_modules/arcane-os/runtime/arcane/modules/${record.name}`)
        ||example.includes(`arcane-os/modules/${record.name}`)
        ||(record.name==='MailApi.mjs'&&example.includes("from 'arcane-os/mail'")))return example;
    const named=sourceContract.exports
        .filter(binding=>binding.name!=='default'&&identifierAppears(example,binding.name))
        .map(binding=>binding.name);
    const defaultRecord=sourceContract.exports.find(binding=>binding.name==='default');
    const defaultName=defaultRecord?.localName??defaultRecord?.classContract?.name??null;
    const usesDefault=Boolean(
        defaultName
        &&!named.includes(defaultName)
        &&identifierAppears(example,defaultName)
    );
    let statement=`import '/node_modules/arcane-os/runtime/arcane/modules/${record.name}';`;
    if(usesDefault||named.length){
        const defaultPart=usesDefault?defaultName:'';
        const namedPart=named.length?`{${named.join(', ')}}`:'';
        statement=`import ${[defaultPart,namedPart].filter(Boolean).join(', ')} from '/node_modules/arcane-os/runtime/arcane/modules/${record.name}';`;
    }
    return `${statement}\n\n${example}`;
}

function renderRuntimeModulePage(record,{
    output,targets,sourceContract,semanticContract
}){
    const advanced=record.name==='Ollama.js'
        ?'<aside class="callout callout-warning"><strong>Advanced provider-specific surface.</strong> Ordinary applications should begin with normalized <code>AI.js</code> or <code>globalThis.Arcane.ai</code>. This module never authorizes a renderer to contact Ollama port 11434 directly.</aside>'
        :record.name==='AI.js'||record.name==='ConfiguredAIChatSession.js'
            ?'<aside class="callout callout-info"><strong>Normalized application path.</strong> Use this renderer module or provider-neutral <code>globalThis.Arcane.ai.chat()</code> before selecting any provider-specific API.</aside>'
            :'';
    const bindingRows=runtimeBindingRows(sourceContract);
    const callableRows=runtimeCallableRows(sourceContract);
    const memberRows=runtimePublicMemberRows(sourceContract);
    const bindingBody=bindingRows.length
        ?contractTable('Exact module bindings',['Binding','Form','Declaration or signature','Parameter syntax'],bindingRows)
        :'<p>This artifact has no ESM bindings. Its public load, global, asset, or worker contract is listed below.</p>';
    const callableBody=contractTable(
        'Reviewed callable surface',
        ['Callable','Kind','Exact public signature','Parameter syntax'],
        callableRows
    );
    const memberBody=contractTable(
        'Exported class and object members',
        ['Member','Kind','Exact public declaration','Parameter syntax'],
        memberRows
    );
    const exampleLabel=record.kind==='worker'
        ?'Worker protocol example'
        :['classic-script','stylesheet'].includes(record.kind)
            ?'Load example'
            :record.kind==='license'
                ?'Non-executable companion asset'
                :'Contract example';
    const exampleBody=record.kind==='license'
        ?`<p>${escapeHtml(semanticContract.example)}</p>`
        :referenceCodeBlock(
            ['stylesheet','classic-script'].includes(record.kind)?'HTML':'JavaScript',
            copyableModuleExample(record,semanticContract,sourceContract)
        );
    const loadBody=record.kind==='license'
        ?'<p>This is a non-executable license companion for the bundled vendor runtime.</p>'
        :referenceCodeBlock(
            ['esm','worker'].includes(record.kind)?'JavaScript':'HTML',
            moduleLoadCode(record)
        );
    const eventNames=sourceContract.events.map(event=>event.name);
    const codedFailures=sourceContract.directCodedFailures.map(failure=>failure.code);
    const errorClasses=sourceContract.errorSubclasses.map(error=>
        `${error.name??error.exportNames.join('/')} extends ${error.base}`
    );
    const classification=semanticContract.classification.replaceAll('-',' ');
    return `${advanced}<h2 id="overview">Overview</h2><p>${escapeHtml(record.summary)}</p><ul class="module-contract-summary"><li><strong>Artifact</strong><br><code>${escapeHtml(record.name)}</code> · ${escapeHtml(record.kind)}</li><li><strong>Classification</strong><br>${escapeHtml(classification)}</li><li><strong>Availability</strong><br>${escapeHtml(record.availability)}</li><li><strong>Normalization</strong><br>${escapeHtml(record.normalization)}</li></ul><h2 id="import-and-lifecycle">Import and lifecycle</h2>${loadBody}<p>${escapeHtml(semanticContract.lifecycleSideEffects)}</p><p><strong>Application-facing behavior:</strong> ${escapeHtml(plainMarkdown(record.surface))}</p><details><summary>Protocol and host implementation</summary><p>${escapeHtml(record.protocol)} This detail does not widen the application-facing API or grant authority.</p></details><h2 id="exports-signatures-parameters-results">Exports, signatures, parameters, and results</h2>${bindingBody}${callableBody}${memberBody}<h3 id="parameters-and-results">Parameter meanings and results</h3><p>${escapeHtml(semanticContract.paramsResults)}</p><h2 id="events-side-effects-and-errors">Events, side effects, and errors</h2><h3 id="literal-custom-events">Source-literal <code>CustomEvent</code> dispatches</h3>${contractList(eventNames,'No source-literal CustomEvent dispatch is part of this artifact.',{code:true})}<h3 id="lifecycle-event-flow">Lifecycle and event flow</h3>${contractList(semanticContract.events,'This artifact has no additional documented lifecycle event flow.')}<h3 id="direct-coded-failures">Direct coded failures</h3>${contractList(codedFailures,'This artifact directly assigns no stable coded failure.',{code:true})}<h3 id="exported-error-subclasses">Exported Error subclasses</h3>${contractList(errorClasses,'This artifact exports no Error subclass.',{code:true})}<h3 id="documented-failure-behavior">Documented failure behavior</h3>${contractList(semanticContract.errors,'No additional module-specific rejection behavior is documented.')}<h2 id="availability-and-capabilities">Availability and capabilities</h2><p><strong>${escapeHtml(record.availability)}.</strong> ${escapeHtml(record.normalization)}</p><p>${escapeHtml(semanticContract.capabilitiesCore)}</p><h2 id="example">${exampleLabel}</h2>${exampleBody}<h2 id="related">Related reference</h2>${moduleRelatedLinks(record,{output,targets})}`;
}

function baseAIDecisionBody({output,targets}){
    const link=(source,label,fragment='')=>`<a href="${escapeHtml(`${relativeOutputHref(output,targets.get(source))}${fragment}`)}">${escapeHtml(label)}</a>`;
    return `<aside class="callout callout-info"><strong>Application default.</strong> Start with normalized AI. Provider selection, model choice, protected credentials, and host transport remain behind the application contract.</aside><h2 id="choose-the-normalized-surface">Choose the normalized surface</h2><div class="table-wrap" data-columns="3" role="region" aria-label="Normalized AI surface choices" tabindex="0"><table><thead><tr><th>Need</th><th>Use</th><th>Contract</th></tr></thead><tbody><tr><td>Renderer chat, streaming, speech, tools, or structured output</td><td>${link('@reference/module/ai','AI.js')}</td><td>Default import; installs <code>globalThis.ai</code> after user initialization and emits <code>ai-ready</code>.</td></tr><tr><td>Provider-neutral Core chat</td><td>${link('docs/reference/core/reference/arcane-api/ai-and-ollama.md','Arcane.ai.chat()','#arcaneaichat')}</td><td>One normalized result through the selected provider; no automatic fallback.</td></tr><tr><td>Caller-configured browser-local text inference</td><td>${link('docs/reference/ai/browser-wasm.md','arcane-os/ai/browser-wasm')}</td><td>Browser-only Wllama lifecycle with a caller-owned ordered multi-file descriptor <code>{id, files:[{name?,url},...]}</code>, complete DBOPFS caching, streaming, cancellation, and structural tool results.</td></tr><tr><td>Caller-supplied typed option scoring</td><td>${link('docs/reference/ai/browser-decisions.md','arcane-os/ai/browser-decisions')}</td><td>Browser-local Laya or Julia inference returns typed decisions for complete caller rows; it is separate from conversational chat and speech.</td></tr><tr><td>Bounded conversational history</td><td>${link('@reference/module/configured-ai-chat-session','ConfiguredAIChatSession.js')}</td><td>Defaults to <code>Arcane.ai.chat()</code>; owns context limits and atomic turn commit.</td></tr><tr><td>Speech playback</td><td>${link('@reference/module/speech-playback','SpeechPlayback.js')}</td><td>Automatic outbound speech-input cleanup, capability-aware eager provider submission, exact indexed playback, and serialized native/custom fallback.</td></tr><tr><td>Local readiness and catalog</td><td>${link('@reference/module/local-ai-readiness','LocalAIReadiness.js')}</td><td>Feature-detected readiness; does not grant lifecycle or model-management authority.</td></tr></tbody></table></div><h2 id="runtime-ai-module">Runtime AI module</h2><p><code>AI.js</code> provides the default <code>AI</code> class and named browser-speech and lifecycle constants. Import the default binding for explicit use, or load the module for its lifecycle and wait for <code>ai-ready</code> before reading <code>globalThis.ai</code>.</p>${referenceCodeBlock('JavaScript',moduleExample({name:'AI.js'}))}<h2 id="core-ai-chat">Core Arcane.ai</h2><p><code>globalThis.Arcane.ai</code> is a distinct provider-neutral Core surface. Ordinary applications call <code>profile()</code> and <code>chat()</code>; Settings-only provider mutation remains separately available.</p>${referenceCodeBlock('JavaScript',`async function explainActiveModelAfterUserChoice() {
    const profile = await globalThis.Arcane.ai.profile();
    const result = await globalThis.Arcane.ai.chat({
        expectedProvider: profile.provider,
        messages: [{role: 'user', content: 'Explain the active model in one sentence.'}]
    });
    console.info(result.message.content);
}`)}<h2 id="browser-wasm-local-text-inference">Browser-WASM local text inference</h2><p>${link('docs/reference/ai/browser-wasm.md','Browser-WASM local AI')} is an explicit browser-only option for a caller-configured GGUF model. It packages the Wllama engine, not model weights. It neither supplies native or speech APIs nor executes returned tools. A normal cache miss can download; <code>load({offline:true})</code> requires a compatible DBOPFS cache and successful Wllama loading.</p><h2 id="advanced-provider-apis">Advanced provider APIs</h2><p>${link('docs/reference/arcane-ollama.md','Arcane Ollama')} is provider-specific and lower-level. Some admitted applications can call Ollama chat, generate, or embed methods; diagnostics and management are more restricted, and some operations intentionally fail. Never send a renderer directly to <code>127.0.0.1:11434</code>.</p><h2 id="availability-errors-and-fallback">Availability, errors, and fallback</h2><p>Feature-detect the selected normalized surface and inspect ${link('@reference/core/capabilities','effective capabilities')} when a native call is unavailable. Local and cloud providers keep their documented availability and error codes. Arcane does not silently switch providers after failure.</p>`;
}

function aiDecisionBody({output,targets}){
    const link=(source,label,fragment='')=>`<a href="${escapeHtml(`${relativeOutputHref(output,targets.get(source))}${fragment}`)}">${escapeHtml(label)}</a>`;
    const choiceRows=`<tr><td>Provider registration, normalized lifecycle, and per-role state</td><td>${link('@reference/module/ai-provider-runtime','AIProviderRuntime.js')} and ${link('@reference/module/ai-runtime-state','AIRuntimeState.js')}</td><td>One application-owned runtime validates selections, publishes independent LLM/STT/TTS state, and routes requests without silent fallback.</td></tr><tr><td>Visible selected-model activation request</td><td>${link('docs/reference/runtime-components.md','chat.html','#chathtml')}</td><td>Send remains disabled for a selected unloaded LLM; a keyboard-operable Start/Try again or Cancel loading control emits a cancelable public request before the host callback. The provider/runtime owner decides whether and how to execute the resulting intent.</td></tr><tr><td>Local, native browser or cloud speech</td><td>${link('docs/reference/ai/browser-speech.md','arcane-os/ai/browser-speech')}</td><td>Whisper/Kokoro use selected upstream models; native recognition and synthesis use browser APIs; TWiN Cloud TTS uses an application key. Each provider owns its lifecycle and availability.</td></tr><tr><td>Durable chat history and document retrieval</td><td>${link('@reference/module/persistent-ai-chat-session','PersistentAIChatSession.js')} and ${link('@reference/module/dbopfs-document-library','DBOPFSDocumentLibrary.js')}</td><td>Complete persistent records, request-only turns, lexical retrieval and caller-source evaluation; provider choice and application policy remain application-owned.</td></tr>`;
    const lifecycle=`<h2 id="provider-runtime-and-state">Provider runtime and normalized state</h2><p>${link('@reference/module/ai-provider-runtime','AIProviderRuntime.js')} owns admitted provider registration, configuration, lifecycle, cancellation, speech mute state, and normalized request routing. ${link('@reference/module/ai-runtime-state','AIRuntimeState.js')} publishes the normalized aggregate and independent <code>llm</code>, <code>stt</code>, and <code>tts</code> role states. Applications should consume those state records instead of inferring readiness from a loaded module or protocol label.</p>`;
    const browserSpeech=`<h2 id="browser-speech-providers">Browser speech providers</h2><p>${link('docs/reference/ai/browser-speech.md','Browser speech')} offers caller-selected Whisper and Kokoro, native browser recognition and synthesis, and TWiN Cloud TTS through <code>arcane-ai-provider/2</code>. Importing starts no download or speech. Local models use selected upstream assets; native voices come from the actual browser catalog and may use remote services; cloud TTS requires an application key.</p><p>Kokoro defaults to four synthesis sessions; cloud TTS defaults to four complete jobs through final audio. Further jobs wait in FIFO order. Playback preserves input order. Browser-native synthesis prepares silent descriptors and owns actual playback release; its audio-file APIs report export unavailability. Shared AI and SpeechPlayback remove repeated same formatting marks from their outbound speech-input copy; direct native provider preparation preserves its input; caller, displayed, stored, and model content stays exact.</p><p>Use <code>ai.providerRuntime.status(&#39;tts&#39;, {execution:true}).execution</code> to read the selected device after load. Local speech <code>auto</code> tries WebNN NPU, WebGPU, then WASM; an explicit backend does not fall back. Status reports successful upstream loading, not physical accelerator use for every operation.</p><p>For native Core speech, ${link('docs/reference/native-nemotron.md','Nemotron')} retains recognition and speaker scope across utterance endpoints; ${link('docs/reference/native-magpie.md','Magpie')} produces ordered PCM or complete audio. ${link('docs/reference/native-speech.md','Shared capture and playback','#shared-ai-capture-and-playback')} uses the existing AI provider, microphone and output owners. Complete snapshots, external endpoint/drain controls and joined utterance cancellation remain separate from application-owned conversational meaning. A speech-only AI constructor passes null for both LLM service and model.</p>`;
    const durable=`<h2 id="durable-chat-and-retrieval">Durable chat and retrieval</h2><p>${link('@reference/module/persistent-ai-chat-session','PersistentAIChatSession.js')} makes chat persistence explicit. ${link('@reference/module/dbopfs-document-library','DBOPFSDocumentLibrary.js')} and ${link('@reference/module/document-lexical-search','DocumentLexicalSearch.js')} provide complete document storage, caller-source evaluation, context construction and lexical ranking. A <code>persist:false</code> turn participates only in its active operation and then leaves retained transcript, recurring context, durable storage and memory.</p>`;
    return baseAIDecisionBody({output,targets})
        .replace(
            '</tbody></table></div><h2 id="runtime-ai-module">',
            `${choiceRows}</tbody></table></div>${lifecycle}<h2 id="runtime-ai-module">`
        )
        .replace(
            '<h2 id="advanced-provider-apis">',
            `${browserSpeech}${durable}<h2 id="advanced-provider-apis">`
        );
}

function capabilityPolicyBody({output,targets}){
    const memberGuides=relativeOutputHref(
        output,
        targets.get('docs/reference/core/reference/arcane-api')
    );
    const records=capabilityPolicyRecords.map(record=>{
        const methods=record.methods.map(method=>`<code>${escapeHtml(method)}</code>`).join(', ');
        const host=record.android
            ??'Core policy. No Android projection is implied by this record.';
        return `<section><h2 id="capability-${escapeHtml(githubHeadingBase(record.capability))}"><code>${escapeHtml(record.capability)}</code></h2><p><strong>Exact RPC method names:</strong> ${methods}.</p><p><strong>Host projection:</strong> ${escapeHtml(host)}</p><p><strong>Additional admission:</strong> ${escapeHtml(record.restrictions??'No app ID/type restriction is recorded in the capability summary; runtime, identity, provider, and operating-system checks still apply.')}</p></section>`;
    }).join('');
    const free=capabilityFreeRpcMethods.map(record=>
        `<tr><td><code>${escapeHtml(record.method)}</code></td><td>${escapeHtml(record.availability)}</td></tr>`
    ).join('');
    return `<aside class="callout callout-info"><strong>Authority is an intersection.</strong> A capability grant alone is never sufficient: exact method admission, app ID/type, host projection, elevation, provider state, and runtime checks can narrow it further.</aside><h2 id="how-to-read-this-policy">How to read this policy</h2><p>These are the <strong>${String(capabilityPolicyRecords.length)} Core RPC capability-policy strings</strong>, not the entire application capability vocabulary. Descriptor methods below are exact <code>permissions.methods</code> RPC names and do not always equal their JavaScript member label. Use the <a href="${escapeHtml(memberGuides)}">focused Arcane member guides</a> for application-facing signatures and results.</p><p>All policy methods exist in Core. Only a canonical Core + Android marker or a named Android projection reaches Android. The policy does not by itself define Microsoft NT versus Linux behavior.</p>${records}<h2 id="capability-free-rpc-methods">Capability-free RPC methods</h2><div class="table-wrap" role="region" aria-label="Capability-free RPC methods" tabindex="0"><table><thead><tr><th>Method</th><th>Availability</th></tr></thead><tbody>${free}</tbody></table></div>`;
}

function aiPreamble({source,output,targets}){
    const relevant=new Set([
        'docs/reference/README.md',
        'docs/reference/availability-and-normalization.md',
        'docs/reference/runtime-modules.md',
        'docs/reference/arcane-ollama.md',
        'docs/reference/core/README.md',
        'docs/reference/core/arcane-ai-contracts.md',
        'docs/reference/core/ollama-module.md',
        'docs/reference/core/reference/arcane-api/ai-and-ollama.md'
    ]);
    if(!relevant.has(source))return '';
    const normalized=relativeOutputHref(output,targets.get('@reference/ai'));
    const advanced=source.includes('ollama');
    return `<aside class="callout ${advanced?'callout-warning':'callout-info'}"><strong>${advanced?'Advanced provider-specific reference.':'Normalized AI comes first.'}</strong> Ordinary applications start with <a href="${escapeHtml(normalized)}"><code>AI.js</code> or <code>globalThis.Arcane.ai</code></a>. Use Ollama APIs only when provider-native fields or an admitted provider-specific operation is intentional.</aside>`;
}

function replaceGeneratedRegion(contents,startMarker,endMarker,body){
    const start=contents.indexOf(startMarker);
    const end=contents.indexOf(endMarker);
    if(start<0||end<0||end<start||contents.indexOf(startMarker,start+1)>=0||contents.indexOf(endMarker,end+1)>=0){
        throw new Error(`Expected one ordered generated region: ${startMarker}`);
    }
    return `${contents.slice(0,start+startMarker.length)}\n${body}\n${contents.slice(end)}`;
}

function outputRecord({source,output,route,kind}){
    return {
        source,
        output,
        route,
        ...(kind?{kind}:{})
    };
}

async function collectInputs(inputs){
    const referenceFiles = await inputs.listFiles('docs/reference');
    const selectedFiles = referenceFiles.filter(function referenceInput(file) {
        return file.endsWith('.md')
            || (file.startsWith('docs/reference/inventory/') && file.endsWith('.json'));
    });
    const guideFiles = await inputs.listFiles('docs/guides');
    if(guideFiles.includes('docs/guides/native-whisper-openvino.md')){
        selectedFiles.push('docs/guides/native-whisper-openvino.md');
    }
    const markdownInputs=[];
    const inventoryInputs=[];
    // Different documents may be read concurrently; keep Git process fan-out bounded.
    for (let index = 0; index < selectedFiles.length; index += 4) {
        const batch = selectedFiles.slice(index, index + 4);
        const contents = await Promise.all(batch.map(inputs.readText));
        for (const [offset, source] of batch.entries()) {
            if (source.endsWith('.md')) {
                markdownInputs.push({
                    source,
                    output:outputForReferenceSource(source),
                    route:referenceRouteForSource(source),
                    markdown:contents[offset]
                });
            } else {
                const output=`site/reference/inventory/${path.posix.basename(source)}`;
                inventoryInputs.push({source,output,route:routeForOutput(output),contents:contents[offset]});
            }
        }
    }
    return {markdownInputs,inventoryInputs};
}

export async function createReferenceSite({sourceRef, inputs:providedInputs} = {}){
    const inputs = providedInputs ?? await createReferenceInputs({repositoryRoot, sourceRef});
    const packageDocument = JSON.parse(await inputs.readText('package.json'));
    const publishedVersions = {sdk:packageDocument.version,runtime:'0.8.12',protocol:'arcane/1'};
    const {markdownInputs,inventoryInputs}=await collectInputs(inputs);
    const runtimeModuleInventoryInput=inventoryInputs.find(input=>
        input.source==='docs/reference/inventory/runtime-modules.json'
    );
    if(!runtimeModuleInventoryInput){
        throw new Error('The runtime module inventory is required.');
    }
    const runtimeModuleInventory=JSON.parse(runtimeModuleInventoryInput.contents);
    const runtimeModuleRecords=runtimeModuleInventory.artifacts;
    if(!is.array(runtimeModuleRecords)){
        throw new Error('The runtime module inventory must contain an artifacts array.');
    }
    const runtimeContracts=await verifyRuntimeReferenceContracts({
        repositoryRoot,
        requireVm:false,
        inputs
    });
    const semanticContracts=createReferenceModuleContractMap(runtimeModuleRecords);
    const sourceContracts=new Map(runtimeContracts.modules.map(contract=>[
        contract.name,contract
    ]));
    if(runtimeModuleRecords.some(record=>!sourceContracts.has(record.name))){
        throw new Error('A runtime module is missing its source contract.');
    }
    const moduleSlugs=runtimeModuleRecords.map(record=>runtimeModuleSlug(record.name));
    if(new Set(moduleSlugs).size!==moduleSlugs.length){
        throw new Error('Runtime module route slugs must be unique.');
    }
    const targets=new Map();
    for(const input of markdownInputs)targets.set(input.source,input.output);
    for(const input of inventoryInputs)targets.set(input.source,input.output);
    targets.set(
        'docs/reference/inventory',
        'site/reference/inventory/index.html'
    );
    targets.set(
        'docs/reference/core/reference/arcane-api',
        'site/reference/core/reference/arcane-api/index.html'
    );
    targets.set('@reference/ai','site/reference/ai/index.html');
    targets.set('@reference/core/capabilities','site/reference/core/capabilities/index.html');
    for(const record of runtimeModuleRecords){
        targets.set(
            `@reference/module/${runtimeModuleSlug(record.name)}`,
            runtimeModuleOutput(record.name)
        );
    }

    const expectedFiles=new Map();
    const pages=[];
    for(const input of markdownInputs){
        const metadata=sourceMetadata(input.markdown,input.source);
        const rendered=renderMarkdown(input.markdown,{
            source:input.source,
            output:input.output,
            targets,
            metadata
        });
        const moduleDirectory=input.source==='docs/reference/runtime-modules.md'
            ?`<h2 id="runtime-module-directory">Search all ${String(runtimeModuleRecords.length)} runtime artifacts</h2><p>Every shipped artifact has one first-party contract page. Search by exact filename, export, behavior, availability, transport, or normalization boundary.</p>${moduleDirectoryBody({records:runtimeModuleRecords,output:input.output,targets,idPrefix:'runtime-module-index'})}`
            :'';
        const body=`${aiPreamble({source:input.source,output:input.output,targets})}${moduleDirectory}${rendered.body}`;
        const tableOfContents=moduleDirectory
            ?[{id:'runtime-module-directory',label:`Search all ${String(runtimeModuleRecords.length)} runtime artifacts`},...rendered.tableOfContents]
            :rendered.tableOfContents;
        const html=renderPage({
            publishedVersions,
            output:input.output,
            route:input.route,
            source:input.source,
            title:metadata.title,
            titleId:metadata.titleId,
            description:metadata.description,
            body,
            tableOfContents,
            targets
        });
        expectedFiles.set(input.output,html);
        const page=outputRecord({
            source:input.source,
            output:input.output,
            route:input.route,
            kind:'markdown'
        });
        pages.push(page);
    }

    for(const record of runtimeModuleRecords){
        const output=runtimeModuleOutput(record.name);
        const sourceContract=sourceContracts.get(record.name);
        const semanticContract=semanticContracts.get(record.name);
        const html=renderPage({
            publishedVersions,
            output,
            route:routeForOutput(output),
            source:record.file,
            title:record.name,
            titleId:`${githubHeadingBase(record.name)}-module`,
            description:descriptionText(record.summary),
            body:renderRuntimeModulePage(record,{
                output,
                targets,
                sourceContract,
                semanticContract
            }),
            tableOfContents:[
                {id:'overview',label:'Overview'},
                {id:'import-and-lifecycle',label:'Import and lifecycle'},
                {id:'exports-signatures-parameters-results',label:'Exports, signatures, parameters, and results'},
                {id:'events-side-effects-and-errors',label:'Events, side effects, and errors'},
                {id:'availability-and-capabilities',label:'Availability and capabilities'},
                {id:'example',label:'Example'},
                {id:'related',label:'Related reference'}
            ],
            targets,
            kind:'runtime-module'
        });
        expectedFiles.set(output,html);
        const page=outputRecord({
            source:record.file,
            output,
            route:routeForOutput(output),
            kind:'runtime-module'
        });
        pages.push({
            ...page,
            moduleClassification:semanticContract.classification,
            contractCounts:{
                exports:sourceContract.exports.length,
                reviewedCallables:sourceContract.reviewedCallables.length,
                publicMembers:sourceContract.publicMembers.length,
                literalCustomEvents:sourceContract.events.length,
                directCodedFailures:sourceContract.directCodedFailures.length,
                exportedErrorSubclasses:sourceContract.errorSubclasses.length
            }
        });
    }

    const aiOutput=targets.get('@reference/ai');
    const aiSource='tools/build-reference-site.mjs#normalized-ai-guide';
    const aiHtml=renderPage({
        publishedVersions,
        output:aiOutput,
        route:routeForOutput(aiOutput),
        source:aiSource,
        title:'Normalized AI',
        titleId:'normalized-ai',
        description:'Choose the application-facing AI.js or globalThis.Arcane.ai contract before provider-specific APIs.',
        body:aiDecisionBody({output:aiOutput,targets}),
        tableOfContents:[
            {id:'choose-the-normalized-surface',label:'Choose the normalized surface'},
            {id:'provider-runtime-and-state',label:'Provider runtime and normalized state'},
            {id:'runtime-ai-module',label:'Runtime AI module'},
            {id:'core-ai-chat',label:'Core Arcane.ai'},
            {id:'browser-wasm-local-text-inference',label:'Browser-WASM local text inference'},
            {id:'browser-speech-providers',label:'Browser speech providers'},
            {id:'durable-chat-and-retrieval',label:'Durable chat and retrieval'},
            {id:'advanced-provider-apis',label:'Advanced provider APIs'},
            {id:'availability-errors-and-fallback',label:'Availability, errors, and fallback'}
        ],
        targets,
        kind:'decision-guide'
    });
    expectedFiles.set(aiOutput,aiHtml);
    pages.push(outputRecord({
        source:aiSource,
        output:aiOutput,
        route:routeForOutput(aiOutput),
        kind:'generated'
    }));

    const capabilitiesOutput=targets.get('@reference/core/capabilities');
    const capabilitiesSource='tools/build-reference-site.mjs#capability-policy';
    const capabilitiesHtml=renderPage({
        publishedVersions,
        output:capabilitiesOutput,
        route:routeForOutput(capabilitiesOutput),
        source:capabilitiesSource,
        title:'Core capabilities and method admission',
        titleId:'core-capabilities-and-method-admission',
        description:`All ${String(capabilityPolicyRecords.length)} Core RPC capability-policy strings, their exact methods, host projections, and additional application restrictions.`,
        body:capabilityPolicyBody({output:capabilitiesOutput,targets}),
        tableOfContents:[
            {id:'how-to-read-this-policy',label:'How to read this policy'},
            ...capabilityPolicyRecords.map(record=>({
                id:`capability-${githubHeadingBase(record.capability)}`,
                label:record.capability
            })),
            {id:'capability-free-rpc-methods',label:'Capability-free RPC methods'}
        ],
        targets,
        kind:'capability-policy'
    });
    expectedFiles.set(capabilitiesOutput,capabilitiesHtml);
    pages.push(outputRecord({
        source:capabilitiesSource,
        output:capabilitiesOutput,
        route:routeForOutput(capabilitiesOutput),
        kind:'generated'
    }));

    const inventoryCollectionOutput='site/reference/inventory/index.html';
    const inventoryCollectionSource='docs/reference/inventory/';
    const inventoryCollectionBody=collectionBodyForInventories({
        output:inventoryCollectionOutput,
        inventoryInputs
    });
    const inventoryCollectionHtml=renderPage({
        publishedVersions,
        output:inventoryCollectionOutput,
        route:routeForOutput(inventoryCollectionOutput),
        source:inventoryCollectionSource,
        sourceDirectory:true,
        title:'Reference inventories',
        titleId:'reference-inventories',
        description:'Machine-readable package, runtime module, entity, and component inventories for the Arcane OS SDK.',
        body:inventoryCollectionBody,
        tableOfContents:[{id:'machine-readable-inventories',label:'Machine-readable inventories'}],
        targets,
        kind:'inventory-collection'
    });
    expectedFiles.set(inventoryCollectionOutput,inventoryCollectionHtml);
    pages.push(outputRecord({
        source:inventoryCollectionSource,
        output:inventoryCollectionOutput,
        route:routeForOutput(inventoryCollectionOutput),
        kind:'collection'
    }));

    const coreMemberInputs=markdownInputs
        .filter(input=>input.source.startsWith(
            'docs/reference/core/reference/arcane-api/'
        ))
        .map(input=>({...input,title:titleFromSource(input.markdown,input.source)}));
    const coreCollectionOutput=
        'site/reference/core/reference/arcane-api/index.html';
    const coreCollectionSource='docs/reference/core/reference/arcane-api/';
    const coreCollectionHtml=renderPage({
        publishedVersions,
        output:coreCollectionOutput,
        route:routeForOutput(coreCollectionOutput),
        source:coreCollectionSource,
        sourceDirectory:true,
        title:'Arcane Core member guides',
        titleId:'arcane-core-member-guides',
        description:'Focused, capability-first Arcane Core member guides with stable deep links and safe examples.',
        body:collectionBodyForCoreMembers({
            output:coreCollectionOutput,
            memberInputs:coreMemberInputs
        }),
        tableOfContents:[{id:'focused-core-member-guides',label:'Focused Core member guides'}],
        targets,
        kind:'core-member-collection'
    });
    expectedFiles.set(coreCollectionOutput,coreCollectionHtml);
    pages.push(outputRecord({
        source:coreCollectionSource,
        output:coreCollectionOutput,
        route:routeForOutput(coreCollectionOutput),
        kind:'collection'
    }));

    const inventories=[];
    for(const input of inventoryInputs){
        expectedFiles.set(input.output,input.contents);
        inventories.push(outputRecord({
            source:input.source,
            output:input.output,
            route:input.route
        }));
    }

    expectedFiles.set(referenceCssOutput,referenceCss);
    expectedFiles.set(referenceScriptOutput,referenceScript);
    for (const output of authoredVersionPages) {
        const contents = await inputs.readText(output);
        expectedFiles.set(output, currentPackageVersionText(contents, publishedVersions.sdk));
    }
    const assets=[outputRecord({
        source:'tools/build-reference-site.mjs#reference-css',
        output:referenceCssOutput,
        route:routeForOutput(referenceCssOutput)
    }),outputRecord({
        source:'tools/build-reference-site.mjs#reference-script',
        output:referenceScriptOutput,
        route:routeForOutput(referenceScriptOutput)
    })];

    const landingOutput='site/reference/index.html';
    const landingSource=await inputs.readText(landingOutput);
    const landingBody=`<section id="modules"><h2>Every runtime module</h2><p>Search the entire shipped module directory here, or open the <a href="runtime-modules/">full module index</a>. Each result leads to a first-party page with exact load form, bindings, callable signatures and parameters, lifecycle, literal public events and coded failures, availability, normalization, a copyable contract example, and related Arcane surfaces.</p>${moduleDirectoryBody({records:runtimeModuleRecords,output:landingOutput,targets,compact:true,idPrefix:'reference-module-directory'})}</section>`;
    const landingContents=replaceGeneratedRegion(
        landingSource,
        '<!-- generated:runtime-module-directory:start -->',
        '<!-- generated:runtime-module-directory:end -->',
        landingBody
    );
    expectedFiles.set(landingOutput,landingContents);

    pages.sort((left,right)=>left.route.localeCompare(right.route));
    inventories.sort((left,right)=>left.route.localeCompare(right.route));
    const sitemapOutput='site/sitemap.xml';
    const sitemapSource=await inputs.readText(sitemapOutput);
    const referenceRoutes=[
        'reference/',
        ...pages.map(page=>page.route)
    ].sort();
    const sitemapReferenceBody=referenceRoutes.map(route=>
        `  <url><loc>${escapeHtml(canonicalUrl(route))}</loc></url>`
    ).join('\n');
    const sitemapContents=replaceGeneratedRegion(
        sitemapSource,
        '<!-- generated:reference-routes:start -->',
        '<!-- generated:reference-routes:end -->',
        sitemapReferenceBody
    );
    expectedFiles.set(sitemapOutput,sitemapContents);
    const manifest={
        schema:'arcane-reference-site/1',
        generatedBy:'tools/build-reference-site.mjs',
        canonicalRoot,
        versions:{...publishedVersions},
        counts:{
            markdownPages:markdownInputs.length,
            collectionPages:2,
            generatedPages:runtimeModuleRecords.length+2,
            runtimeModulePages:runtimeModuleRecords.length,
            htmlPages:pages.length,
            inventories:inventories.length
        },
        pages,
        inventories,
        assets
    };
    const manifestContents=`${JSON.stringify(manifest,null,2)}\n`;
    expectedFiles.set(manifestOutput,manifestContents);
    return {
        expectedFiles,
        manifest,
        summary:{...manifest.counts,files:expectedFiles.size}
    };
}

async function existingFiles(directory){
    try{
        return await filesUnder(directory);
    }catch(error){
        if(error?.code==='ENOENT')return [];
        throw error;
    }
}

function managedRoots(expectedFiles){
    const roots=new Set();
    for(const output of expectedFiles.keys()){
        if(!output.startsWith('site/reference/'))continue;
        const rest=output.slice('site/reference/'.length);
        if(!rest.includes('/'))continue;
        roots.add(`site/reference/${rest.split('/',1)[0]}`);
    }
    return [...roots].sort();
}

async function priorManagedOutputs(){
    try{
        const prior=JSON.parse(await readFile(
            safeRepositoryPath(manifestOutput),
            'utf8'
        ));
        return [...(prior.pages??[]),...(prior.inventories??[]),...(prior.assets??[])]
            .map(record=>record.output)
            .filter(output=>is.string(output)&&output.startsWith('site/reference/'));
    }catch(error){
        if(error?.code==='ENOENT'||error instanceof SyntaxError)return [];
        throw error;
    }
}

async function unexpectedManagedFiles(expectedFiles){
    const expected=new Set(expectedFiles.keys());
    const candidates=new Set(await priorManagedOutputs());
    for(const root of managedRoots(expectedFiles)){
        for(const file of await existingFiles(safeRepositoryPath(root))){
            candidates.add(repositoryRelative(file));
        }
    }
    return [...candidates]
        .filter(output=>!expected.has(output)&&output!=='site/reference/index.html')
        .sort();
}

async function removeEmptyParents(file){
    let directory=path.dirname(file);
    while(directory!==referenceOutputRoot&&directory.startsWith(referenceOutputRoot)){
        try{
            await rmdir(directory);
        }catch(error){
            if(error?.code==='ENOTEMPTY'||error?.code==='ENOENT')return;
            throw error;
        }
        directory=path.dirname(directory);
    }
}

export async function writeReferenceSite(options={}){
    const plan=await createReferenceSite(options);
    for(const output of await unexpectedManagedFiles(plan.expectedFiles)){
        const file=safeRepositoryPath(output);
        await unlink(file);
        await removeEmptyParents(file);
    }
    for(const [output,contents] of plan.expectedFiles){
        const file=safeRepositoryPath(output);
        await mkdir(path.dirname(file),{recursive:true});
        await writeFile(file,contents,'utf8');
    }
    return plan.summary;
}

async function main(){
    const [mode,...extra]=process.argv.slice(2);
    if(mode!=='--write'||(extra.length!==0&&(extra.length!==2||extra[0]!=='--source-ref'))){
        throw new Error(
            'Usage: node tools/build-reference-site.mjs --write [--source-ref <commit>]'
        );
    }
    process.stdout.write('Generating the selected reference site.\n');
    const summary=await writeReferenceSite({sourceRef:extra[1]});
    process.stdout.write(
        `Wrote ${String(summary.htmlPages)} reference pages, `+
        `${String(summary.inventories)} inventories, and `+
        `${String(summary.files)} managed files.\n`
    );
}

if(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(scriptPath)){
    main().catch(error=>{
        process.stderr.write(`${error.stack??error.message??String(error)}\n`);
        process.exitCode=1;
    });
}
