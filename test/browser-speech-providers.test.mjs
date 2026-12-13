import assert from "node:assert/strict";
import {setTimeout as waitForCloudSpeechWindow} from 'node:timers/promises';

import test from '../src/testing.mjs';
import {
  createBrowserKokoroProvider,
  createBrowserSpeechArtifactGraph,
  createBrowserSpeechAuthority,
  createBrowserWhisperProvider,
  createDbopfsSpeechArtifactStore,
  createTwinCloudTTSProvider,
} from "../browser-runtime/ai/browser-speech.mjs";
import {
  createSpeechWorkerRuntime,
  normalizeSpeechWorkerErrorEnvelope,
  SPEECH_WORKER_PROTOCOL,
} from "../browser-runtime/ai/speech-worker-runtime.mjs";
import { createSpeechWorkerClient } from "../browser-runtime/ai/speech-worker-client.mjs";
import { createSpeechWorkerContract } from "./browser-speech-workers.contract.mjs";

function notFound() {
  const error = new Error("not found");
  error.name = "NotFoundError";
  return error;
}

function createMemoryLockManager() {
  const tails = new Map();
  const held = new Set();
  return {
    async request(name, options, callback) {
      if (typeof options === "function") {
        callback = options;
        options = { mode: "exclusive" };
      }
      if (options?.mode !== "exclusive") {
        throw new Error("speech test locks must be exclusive");
      }
      if (options?.ifAvailable === true) {
        if (held.has(name)) return callback(null);
        held.add(name);
        try {
          return await callback({ name, mode: "exclusive" });
        } finally {
          held.delete(name);
        }
      }
      const signal = options?.signal;
      if (signal?.aborted) {
        const error = new Error("Aborted");
        error.name = "AbortError";
        throw error;
      }
      const previous = tails.get(name) ?? Promise.resolve();
      const run = previous.then(async () => {
        if (signal?.aborted) {
          const error = new Error("Aborted");
          error.name = "AbortError";
          throw error;
        }
        held.add(name);
        try {
          return await callback({ name, mode: "exclusive" });
        } finally {
          held.delete(name);
        }
      });
      const tail = run.catch(() => {});
      tails.set(name, tail);
      return run.finally(() => {
        if (tails.get(name) === tail) tails.delete(name);
      });
    },
  };
}

function createMemoryDbopfs() {
  const entries = new Map();
  const mutations = [];
  const lockManager = createMemoryLockManager();
  const directory = {
    async getFileHandle(name, { create = false } = {}) {
      if (!entries.has(name) && !create) throw notFound();
      return {
        async getFile() {
          if (!entries.has(name)) throw notFound();
          return entries.get(name);
        },
        async createWritable() {
          const chunks = [];
          return {
            async write(chunk) {
              chunks.push(chunk);
            },
            async close() {
              entries.set(name, new Blob(chunks));
              mutations.push({ operation: "write", name });
            },
            async abort() {
              entries.delete(name);
            },
          };
        },
      };
    },
    async removeEntry(name) {
      if (!entries.delete(name)) throw notFound();
      mutations.push({ operation: "remove", name });
    },
  };
  return {
    readyPromise: Promise.resolve(),
    getTableHandle: async () => directory,
    lockManager,
    entries,
    mutations,
  };
}

function responseAt(url, body, init = {}) {
  const response = new Response(body, init);
  Object.defineProperties(response, {
    redirected: { configurable: true, value: init.redirected === true },
    url: { configurable: true, value: String(url) },
  });
  return response;
}

function providerFile(role, path, mediaType) {
  return {
    path,
    url: `https://speech.example/${role}/${path}`,
    mediaType,
  };
}

function providerOptions(role, store) {
  return {
    store,
    runtime: {
      adapter: role === "stt" ? "transformers-whisper" : "kokoro-js",
      version: role === "stt" ? "4.2.0" : "1.2.1",
      revision: role === "stt" ? "transformers-source" : "kokoro-source",
      entry: "runtime.mjs",
      files: [providerFile(role, "runtime.mjs", "text/javascript")],
    },
    model: {
      id: role === "stt" ? "whisper-test" : "kokoro-test",
      repository: role === "stt" ? "example/whisper" : "example/kokoro",
      revision: role === "stt" ? "whisper-revision" : "kokoro-revision",
      dtype: "q8",
      defaultVoice: role === "tts" ? "af_heart" : undefined,
      files: [providerFile(role, "model.onnx", "application/octet-stream")],
    },
  };
}

function sourceContent(role) {
  return role === "stt"
    ? {
      runtime: "export const completeRuntimeSource = 'whisper runtime content';",
      model: new Uint8Array([1, 2, 3, 4]),
    }
    : {
      runtime: "export const completeRuntimeSource = 'kokoro runtime content';",
      model: new Uint8Array([5, 6, 7, 8]),
    };
}

function sourceMap(roles) {
  const sources = new Map();
  for (const role of roles) {
    const options = providerOptions(role, null);
    const content = sourceContent(role);
    sources.set(options.runtime.files[0].url, content.runtime);
    sources.set(options.model.files[0].url, content.model);
  }
  return sources;
}

function createMemoryStore(roles, {
  dbopfs = createMemoryDbopfs(),
  fetchImpl = null,
  materialized = [],
} = {}) {
  const sources = sourceMap(roles);
  let objectUrl = 0;
  const store = createDbopfsSpeechArtifactStore({
    dbopfs,
    fetchImpl: fetchImpl ?? (async (url) => {
      if (!sources.has(String(url))) return responseAt(url, null, { status: 404 });
      return responseAt(url, sources.get(String(url)), { status: 200 });
    }),
    objectUrlFactory: {
      create(blob) {
        materialized.push(blob);
        objectUrl += 1;
        return `blob:arcane-speech-${String(objectUrl)}`;
      },
      revoke() {},
    },
  });
  return { dbopfs, materialized, sources, store };
}

function installContractWorker(t, createContract) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Worker");
  Object.defineProperty(globalThis, "Worker", {
    configurable: true,
    writable: true,
    value: function ContractWorker(url, options) {
      return createContract({ url, options }).worker;
    },
  });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, "Worker", descriptor);
    else delete globalThis.Worker;
  });
}

function selection(provider) {
  return {
    providerId: provider.id,
    modelId: provider.catalog()[0].id,
    role: provider.role,
    localOnly: true,
  };
}

function selfContainedWorkerConfiguration(source, role = "stt") {
  const moduleUrl = `data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`;
  return {
    role,
    runtime: {
      adapter: role === "stt" ? "transformers-whisper" : "kokoro-js",
      moduleGraph: "self-contained",
      entry: "runtime.mjs",
      files: [{
        path: "runtime.mjs",
        sourceUrl: `https://speech.example/${role}/runtime.mjs`,
        moduleUrl,
        mediaType: "text/javascript",
      }],
    },
    model: {
      id: role === "stt" ? "complete-whisper" : "complete-kokoro",
      repository: role === "stt" ? "example/complete-whisper" : "example/complete-kokoro",
      revision: "caller-selected-revision",
      dtype: "q8",
      defaultVoice: role === "tts" ? "af_heart" : undefined,
      files: [],
    },
  };
}

function whisperRuntimeSource(operationSource) {
  return `
    export const env = {
      allowLocalModels: true,
      allowRemoteModels: false,
      useBrowserCache: true,
      useFSCache: false,
      useCustomCache: false,
      customCache: null,
      backends: { onnx: { wasm: {} } },
    };
    export async function pipeline(_task, _repository, options) {
      globalThis.__arcaneSelectedSpeechDtype = options.dtype;
      globalThis.__arcaneSelectedSpeechDevice = options.device;
      ${operationSource}
    }
  `;
}

function kokoroRuntimeSource(operationSource) {
  return `
    export const env = { wasmPaths: null };
    class BaseTokenizer extends Function {
      constructor() {
        super();
        const self = (...args) => self._call(...args);
        Object.setPrototypeOf(self, new.target.prototype);
        self.model_max_length = 512;
        return self;
      }
      _call(text) {
        return { input_ids: Array.from(String(text), (ch) => ch.charCodeAt(0)) };
      }
      static async from_pretrained() {
        return new this();
      }
    }
    export class KokoroTTS {
      constructor(model, tokenizer) {
        this.model = model;
        this.tokenizer = tokenizer;
      }
      generate(input, options) {
        return this.model.generate(input, options);
      }
      dispose() {
        return this.model.dispose?.();
      }
      static async from_pretrained(_repository, options) {
        globalThis.__arcaneSelectedSpeechDtype = options.dtype;
        globalThis.__arcaneSelectedSpeechDevice = options.device;
        const impl = await (async () => { ${operationSource} })();
        return new KokoroTTS(impl, new BaseTokenizer());
      }
    }
  `;
}

function ordinaryArtifactGraphFixture() {
  const runtimeRevision = "runtime-selection";
  const modelRevision = "model-selection";
  const entrySource = `
    import "runtime-package";
    import { helper } from "./helper.mjs";
    const fetch = (value) => value;
    export async function load() {
      fetch("../model/model.onnx");
      await globalThis.fetch("../model/model.onnx");
      return helper;
    }
  `;
  const sources = new Map([
    ["https://speech.example/runtime/entry.mjs", entrySource],
    ["https://speech.example/runtime/helper.mjs", "export const helper = 'complete helper';"],
    ["https://speech.example/runtime/ort.mjs", "export const wasm = {};"],
    ["https://speech.example/runtime/ort.wasm", new Uint8Array([0, 97, 115, 109])],
    ["https://speech.example/model/model.onnx", new Uint8Array([1, 2, 3])],
  ]);
  const file = (kind, path, revision, mediaType) => ({
    kind,
    path,
    sourceUrl: `https://speech.example/${path}`,
    revision,
    mediaType,
  });
  const graph = createBrowserSpeechArtifactGraph({
    providerId: "ordinary-graph-whisper",
    role: "stt",
    model: {
      id: "ordinary-graph-model",
      repository: "example/ordinary-graph-model",
      revision: modelRevision,
      dtype: "q8",
      inputSampleRate: 16_000,
    },
    runtime: {
      adapter: "transformers-whisper",
      version: "4.2.0",
      revision: runtimeRevision,
      entrypoint: "runtime/entry.mjs",
      onnxWasm: {
        namespace: "transformers-env-backends-onnx-wasm",
        mjsPath: "runtime/ort.mjs",
        wasmPath: "runtime/ort.wasm",
      },
    },
    files: [
      {
        ...file("runtime-entrypoint-javascript", "runtime/entry.mjs", runtimeRevision, "text/javascript"),
        license: "complete caller-supplied upstream note",
      },
      file("runtime-auxiliary-javascript", "runtime/helper.mjs", runtimeRevision, "text/javascript"),
      file("runtime-auxiliary-javascript", "runtime/ort.mjs", runtimeRevision, "text/javascript"),
      file("runtime-wasm-binary", "runtime/ort.wasm", runtimeRevision, "application/wasm"),
      file("model-onnx-binary", "model/model.onnx", modelRevision, "application/octet-stream"),
    ],
  });
  return { graph, sources };
}

test("browser speech authority preserves complete caller metadata and q8", () => {
  const options = providerOptions("stt", null);
  const authority = createBrowserSpeechAuthority({
    providerId: "complete-whisper",
    role: "stt",
    model: options.model,
    runtime: options.runtime,
  });

  assert.equal(authority.dtype, "q8");
  assert.deepEqual(authority.runtime.files, [{
    path: "runtime.mjs",
    url: "https://speech.example/stt/runtime.mjs",
    mediaType: "text/javascript",
  }]);
  assert.deepEqual(authority.files, [{
    path: "model.onnx",
    url: "https://speech.example/stt/model.onnx",
    mediaType: "application/octet-stream",
  }]);
  authority.annotation = "caller metadata";
  assert.equal(authority.annotation, "caller metadata");

  assert.throws(
    () => createBrowserSpeechAuthority({
      providerId: "credential-url",
      role: "stt",
      model: options.model,
      runtime: {
        ...options.runtime,
        files: [{
          ...options.runtime.files[0],
          url: "https://example-user:example-secret@speech.example/runtime.mjs",
        }],
      },
    }),
    /must not contain credentials/u,
  );
  assert.throws(
    () => createBrowserSpeechAuthority({
      providerId: "malformed-path",
      role: "stt",
      model: options.model,
      runtime: {
        ...options.runtime,
        entry: "../runtime.mjs",
        files: [{ ...options.runtime.files[0], path: "../runtime.mjs" }],
      },
    }),
    /normalized relative path/u,
  );
});

test("speech Worker preserves q8 and complete mutable transcription content", async function completeWhisperTranscription() {
  const transcript = "  complete transcript\nwith every trailing detail  ";
  const runtime = createSpeechWorkerRuntime({ role: "stt", send() {} });
  await runtime.handleMessage({
    protocol: SPEECH_WORKER_PROTOCOL,
    id: 1,
    op: "load",
    payload: {
      configuration: selfContainedWorkerConfiguration(
        whisperRuntimeSource(`
          const transcriber = async () => ({ text: ${JSON.stringify(transcript)} });
          transcriber.dispose = async () => undefined;
          return transcriber;
        `),
      ),
    },
  });

  const result = await runtime.handleMessage({
    protocol: SPEECH_WORKER_PROTOCOL,
    id: 2,
    op: "use",
    payload: { audio: new Float32Array([0, 0.25]), sampleRate: 16_000 },
  });
  assert.equal(globalThis.__arcaneSelectedSpeechDtype, "q8");
  assert.equal(globalThis.__arcaneSelectedSpeechDevice, "wasm");
  assert.deepEqual(result, { text: transcript });
  result.annotation = "mutable caller result";
  assert.equal(result.annotation, "mutable caller result");

  await runtime.handleMessage({
    protocol: SPEECH_WORKER_PROTOCOL,
    id: 3,
    op: "unload",
    payload: null,
  });
  delete globalThis.__arcaneSelectedSpeechDtype;
  delete globalThis.__arcaneSelectedSpeechDevice;
});

test("speech Worker preserves complete synthesis text", async () => {
  const text = "  complete synthesis text\nwith every trailing detail  ";
  const runtime = createSpeechWorkerRuntime({ role: "tts", send() {} });
  await runtime.handleMessage({
    protocol: SPEECH_WORKER_PROTOCOL,
    id: 1,
    op: "load",
    payload: {
      configuration: {
        ...selfContainedWorkerConfiguration(
          kokoroRuntimeSource(`
            return {
              async generate(input) {
                globalThis.__arcaneCompleteSynthesisText = input;
                return { audio: new Float32Array([0.25]), sampling_rate: 24_000 };
              },
              async dispose() {},
            };
          `),
          "tts",
        ),
        execution: { device: "webgpu" },
      },
    },
  });

  const result = await runtime.handleMessage({
    protocol: SPEECH_WORKER_PROTOCOL,
    id: 2,
    op: "use",
    payload: { text, voice: "af_heart", speed: 1 },
  });
  assert.equal(globalThis.__arcaneSelectedSpeechDtype, "q8");
  assert.equal(globalThis.__arcaneSelectedSpeechDevice, "webgpu");
  assert.equal(globalThis.__arcaneCompleteSynthesisText, text);
  assert.deepEqual(result, {
    audio: new Float32Array([0.25]),
    sampleRate: 24_000,
    voice: "af_heart",
  });

  await runtime.handleMessage({
    protocol: SPEECH_WORKER_PROTOCOL,
    id: 3,
    op: "unload",
    payload: null,
  });
  delete globalThis.__arcaneSelectedSpeechDtype;
  delete globalThis.__arcaneSelectedSpeechDevice;
  delete globalThis.__arcaneCompleteSynthesisText;
});

test(
    'ordinary Kokoro catalogs preserve complete voice metadata without loading it',
    async function kokoroCatalogMetadata() {
        const memory = createMemoryStore(['tts']);
        const options = providerOptions('tts', memory.store);
        options.id = 'kokoro-catalog';
        options.model.voices = [
            {
                id: 'af_heart',
                name: 'Heart',
                language: 'en-us',
                lang: 'en-US',
                gender: 'Female',
                details: {label: 'Caller metadata stays complete'}
            }
        ];
        const authority = createBrowserSpeechAuthority(
            {
                providerId: options.id,
                role: 'tts',
                model: options.model,
                runtime: options.runtime
            }
        );
        const provider = createBrowserKokoroProvider(options);
        try {
            assert.strictEqual(authority.voices, options.model.voices);
            assert.strictEqual(provider.catalog()[0].voices, options.model.voices);
            assert.equal(provider.status().state, 'unloaded');
            assert.deepEqual(memory.dbopfs.mutations, []);
            assert.deepEqual(memory.materialized, []);
            const prepared = await memory.store.prepare(authority);
            try {
                assert.equal(Object.hasOwn(prepared.model, 'voices'), false);
            } finally {
                prepared.release();
            }
        } finally {
            await provider.dispose();
        }
    }
);

test("Kokoro defaults to automatic GPU selection and a four-Worker pool", async function defaultKokoroWorkerPool(t) {
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { gpu: {} },
  });
  t.after(function restoreNavigatorAfterDefaultKokoroPool() {
    if (navigatorDescriptor) {
      Object.defineProperty(globalThis, "navigator", navigatorDescriptor);
    } else {
      delete globalThis.navigator;
    }
  });

  const { store } = createMemoryStore(["tts"]);
  const workers = [];
  installContractWorker(t, function createDefaultKokoroWorker() {
    const contract = createSpeechWorkerContract({
      role: "tts",
      holdUse: true,
      workerId: workers.length,
    });
    workers.push(contract);
    return contract;
  });
  const kokoro = createBrowserKokoroProvider(providerOptions("tts", store));

  assert.equal(kokoro.maxConcurrentRequests, 4);
  assert.deepEqual(kokoro.status().execution, {
    requestedDevice: "auto",
    selectedDevice: null,
    maxConcurrentRequests: 4,
    activeRequestCount: 0,
  });
  const ready = await kokoro.load({ role: "tts", selection: selection(kokoro) });
  assert.equal(workers.length, 4);
  assert.ok(workers.every(function defaultWorkerSelectedWebGpu(contract) {
    return contract.posted.find(
      function findDefaultWorkerLoad(message) { return message.op === "load"; },
    )?.payload.configuration.execution.device === "webgpu";
  }));
  assert.deepEqual(ready.execution, {
    requestedDevice: "auto",
    selectedDevice: "webgpu",
    maxConcurrentRequests: 4,
    activeRequestCount: 0,
  });

  const useArrivals = workers.map(function waitForDefaultSlotUse(contract) {
    return contract.waitForUse();
  });
  const requests = workers.map(function synthesizeInDefaultSlot(contract, index) {
    return kokoro.request({
      role: "tts",
      operation: "synthesize",
      payload: { text: `Segment ${index + 1}.`, voice: "af_heart", speed: 1 },
    });
  });
  const uses = await Promise.all(useArrivals);
  assert.equal(kokoro.status().execution.activeRequestCount, 4);
  for (let index = workers.length - 1; index >= 0; index -= 1) {
    assert.equal(uses[index].payload.text, `Segment ${index + 1}.`);
    assert.equal(workers[index].releaseUse(uses[index].id), true);
    await requests[index];
  }
  await Promise.all(requests);
  assert.equal(kokoro.status().execution.activeRequestCount, 0);

  await kokoro.unload();
  assert.ok(workers.every(function defaultWorkerTerminated(contract) {
    return contract.terminated;
  }));
});

test("direct Kokoro plain input keeps both public payload forms exact", async function plainKokoroInput(t) {
  const { store } = createMemoryStore(["tts"]);
  const worker = createSpeechWorkerContract({ role: "tts" });
  installContractWorker(t, function createPlainInputWorker() { return worker; });
  const kokoro = createBrowserKokoroProvider({
    ...providerOptions("tts", store),
    execution: { device: "wasm", maxConcurrentRequests: 1 },
  });
  t.after(async function disposePlainInputProvider() { await kokoro.dispose(); });
  await kokoro.load({ role: "tts", selection: selection(kokoro) });
  const input = "  **Moon raccoons launch.**\nThe *##* comet follows.  ";
  const cases = [
    { text: input, textFormat: "plain", voice: "af_heart", speed: 0.875 },
    { model: kokoro.catalog()[0].id, input, textFormat: "plain", responseFormat: "wav", voice: "af_heart", speed: 0.875 },
    { text: input, voice: "af_heart", speed: 0.875 },
  ];
  for(const payload of cases) {
    const original = structuredClone(payload);
    const result = await kokoro.request({ role: "tts", operation: "synthesize", payload });
    const use = worker.posted.filter(function synthesisMessage(message) { return message.op === "use"; }).at(-1);
    assert.deepEqual(use.payload, {
      text: payload.textFormat === "plain" ? input : "  Moon raccoons launch.\nThe ** comet follows.  ",
      voice: "af_heart",
      speed: 0.875,
    });
    assert.deepEqual(payload, original);
    assert.ok(result.audio instanceof (Object.hasOwn(payload, "input") ? Uint8Array : Float32Array));
  }
});

test("automatic Kokoro execution replaces a rejected WebGPU pool with WASM", async (t) => {
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { gpu: {} },
  });
  t.after(function restoreNavigatorAfterKokoroFallback() {
    if (navigatorDescriptor) {
      Object.defineProperty(globalThis, "navigator", navigatorDescriptor);
    } else {
      delete globalThis.navigator;
    }
  });

  const rejectedLoad = {
    protocol: "arcane-ai-speech-worker-error/1",
    code: "ARCANE_AI_PROVIDER_REQUEST_FAILED",
    message: "The speech engine operation was rejected.",
    reason: "tts-worker-model-load-rejected",
  };
  const { store, materialized } = createMemoryStore(["tts"]);
  const workers = [];
  installContractWorker(t, function createWebGpuThenWasmWorker() {
    const contract = createSpeechWorkerContract({
      role: "tts",
      workerId: workers.length,
      responseError: function rejectOnlyWebGpuLoad(message) {
        return message.op === "load"
          && message.payload?.configuration.execution.device === "webgpu"
          ? rejectedLoad
          : null;
      },
    });
    workers.push(contract);
    return contract;
  });
  const kokoro = createBrowserKokoroProvider(providerOptions("tts", store));

  const ready = await kokoro.load({ role: "tts", selection: selection(kokoro) });
  assert.equal(workers.length, 5);
  assert.equal(materialized.length, 2, "GPU fallback must reuse one prepared artifact set.");
  assert.equal(workers[0].terminated, true);
  assert.ok(workers.slice(1).every(function replacementWorkerSelectedWasm(contract) {
    return contract.posted.find(function findReplacementLoad(message) {
      return message.op === "load";
    })?.payload.configuration.execution.device === "wasm";
  }));
  assert.equal(ready.execution.selectedDevice, "wasm");

  await kokoro.unload();
  assert.ok(workers.every(function allCandidateWorkersWereTerminated(contract) {
    return contract.terminated;
  }));
});

test("speech execution options retain one STT slot and bounded TTS capacity", function speechExecutionContracts() {
  const { store } = createMemoryStore(["stt", "tts"]);
  const whisperOptions = providerOptions("stt", store);
  const kokoroOptions = providerOptions("tts", store);

  const whisper = createBrowserWhisperProvider(whisperOptions);
  assert.equal(whisper.maxConcurrentRequests, 1);
  assert.deepEqual(whisper.status().execution, {
    requestedDevice: "auto",
    selectedDevice: null,
    maxConcurrentRequests: 1,
    activeRequestCount: 0,
  });
  for (const device of ["webnn-npu", "webgpu", "wasm"]) {
    const configuredWhisper = createBrowserWhisperProvider({
      ...whisperOptions,
      execution: { device, maxConcurrentRequests: 1 },
    });
    assert.equal(configuredWhisper.status().execution.requestedDevice, device);
    assert.equal(configuredWhisper.maxConcurrentRequests, 1);
  }
  assert.throws(
    function rejectConcurrentWhisper() {
      return createBrowserWhisperProvider({
        ...whisperOptions,
        execution: { device: "webnn-npu", maxConcurrentRequests: 2 },
      });
    },
    /safe integer from 1 through 1/u,
  );
  assert.throws(
    () => createBrowserKokoroProvider({
      ...kokoroOptions,
      execution: { device: "cpu", maxConcurrentRequests: 2 },
    }),
    /must be "auto", "webnn-npu", "webgpu", or "wasm"/u,
  );
  assert.throws(
    () => createBrowserKokoroProvider({
      ...kokoroOptions,
      execution: { device: "wasm", maxConcurrentRequests: 5 },
    }),
    /safe integer from 1 through 4/u,
  );
  const singleKokoro = createBrowserKokoroProvider({
    ...kokoroOptions,
    execution: { device: "wasm", maxConcurrentRequests: 1 },
  });
  assert.equal(singleKokoro.maxConcurrentRequests, 1);
  assert.deepEqual(singleKokoro.status().execution, {
    requestedDevice: "wasm",
    selectedDevice: null,
    maxConcurrentRequests: 1,
    activeRequestCount: 0,
  });
  for (const maxConcurrentRequests of [2, 3, 4]) {
    const configuredKokoro = createBrowserKokoroProvider({
      ...kokoroOptions,
      execution: { device: "wasm", maxConcurrentRequests },
    });
    assert.equal(configuredKokoro.maxConcurrentRequests, maxConcurrentRequests);
    assert.equal(configuredKokoro.status().execution.maxConcurrentRequests, maxConcurrentRequests);
  }
});

test("speech automatically tries NPU then GPU then CPU with one prepared model", async function automaticSpeechDevicePriority(t) {
  for (const role of ["stt", "tts"]) {
    for (const scenario of [
      { name: "NPU available", ml: true, gpu: true, rejected: [], devices: ["webnn-npu"] },
      { name: "NPU unavailable", ml: true, gpu: true, rejected: ["webnn-npu"], devices: ["webnn-npu", "webgpu"] },
      { name: "both accelerators unavailable", ml: true, gpu: true, rejected: ["webnn-npu", "webgpu"], devices: ["webnn-npu", "webgpu", "wasm"] },
      { name: "GPU API only", ml: false, gpu: true, rejected: [], devices: ["webgpu"] },
      { name: "CPU API only", ml: false, gpu: false, rejected: [], devices: ["wasm"] },
    ]) {
      await t.test(`${role}: ${scenario.name}`, async function selectSpeechDevice(caseContext) {
        const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
        Object.defineProperty(globalThis, "navigator", {
          configurable: true,
          value: {
            ...(scenario.ml ? { ml: { createContext() { throw new Error("Provider must let the upstream model own its NPU context."); } } } : {}),
            ...(scenario.gpu ? { gpu: {} } : {}),
          },
        });
        caseContext.after(function restoreSpeechPriorityNavigator() {
          if (navigatorDescriptor) Object.defineProperty(globalThis, "navigator", navigatorDescriptor);
          else delete globalThis.navigator;
        });
        const { store, materialized } = createMemoryStore([role]);
        const workers = [];
        const attempts = [];
        const diagnostics = [];
        const originalWarn = console.warn;
        console.warn = function recordSpeechFallbackDiagnostic(...args) { diagnostics.push(args); };
        caseContext.after(function restoreSpeechPriorityDiagnostics() { console.warn = originalWarn; });
        installContractWorker(caseContext, function createPrioritizedSpeechWorker() {
          const contract = createSpeechWorkerContract({
            role,
            responseError: function rejectUnavailableSpeechBackend(message) {
              if (message.op !== "load") return null;
              const configuration = message.payload.configuration;
              attempts.push(configuration);
              if (!scenario.rejected.includes(configuration.execution.device)) return null;
              return {
                protocol: "arcane-ai-speech-worker-error/1",
                code: "ARCANE_AI_PROVIDER_REQUEST_FAILED",
                message: `Complete ${configuration.execution.device} load failure.`,
                reason: `${role}-worker-model-load-rejected`,
              };
            },
          });
          workers.push(contract);
          return contract;
        });
        const factory = role === "stt" ? createBrowserWhisperProvider : createBrowserKokoroProvider;
        const provider = factory({
          ...providerOptions(role, store),
          execution: { device: "auto", maxConcurrentRequests: 1 },
        });
        caseContext.after(function disposePrioritizedSpeechProvider() { return provider.dispose(); });
        const ready = await provider.load({ role, selection: selection(provider) });
        assert.deepEqual(attempts.map(function attemptedDevice(configuration) {
          return configuration.execution.device;
        }), scenario.devices);
        assert.equal(materialized.length, 2, "Backend attempts reuse one prepared runtime/model set.");
        for (const configuration of attempts) {
          assert.equal(configuration.model, attempts[0].model);
          assert.equal(configuration.runtime, attempts[0].runtime);
          assert.equal(configuration.model.dtype, "q8");
        }
        assert.equal(ready.execution.selectedDevice, scenario.devices.at(-1));
        assert.equal(ready.execution.maxConcurrentRequests, 1);
        assert.equal(diagnostics.length, scenario.rejected.length);
        assert.equal(ready.warnings.length, scenario.rejected.length);
        for (const [index, diagnostic] of diagnostics.entries()) {
          assert.equal(diagnostic[1].message, `Complete ${scenario.rejected[index]} load failure.`);
        }
        for (const worker of workers) {
          assert.equal(worker.terminated, worker !== workers.at(-1));
        }
      });
    }
  }
});

test("explicit speech devices and cancelled accelerator loading never fall back", async function explicitSpeechDeviceAndCancellation(t) {
  for (const role of ["stt", "tts"]) {
    for (const device of ["webnn-npu", "webgpu"]) {
      await t.test(`${role}: explicit ${device}`, async function explicitSpeechBackend(caseContext) {
        const { store } = createMemoryStore([role]);
        const workers = [];
        installContractWorker(caseContext, function createRejectedExplicitSpeechWorker() {
          const contract = createSpeechWorkerContract({
            role,
            responseError: {
              protocol: "arcane-ai-speech-worker-error/1",
              code: "ARCANE_AI_PROVIDER_REQUEST_FAILED",
              message: `Selected ${device} is unavailable.`,
              reason: `${role}-worker-model-load-rejected`,
            },
          });
          workers.push(contract);
          return contract;
        });
        const factory = role === "stt" ? createBrowserWhisperProvider : createBrowserKokoroProvider;
        const provider = factory({
          ...providerOptions(role, store),
          execution: { device, maxConcurrentRequests: 1 },
        });
        caseContext.after(function disposeExplicitSpeechProvider() { return provider.dispose(); });
        await assert.rejects(provider.load({ role, selection: selection(provider) }), {
          message: `Selected ${device} is unavailable.`,
        });
        assert.equal(workers.length, 1);
        assert.equal(workers[0].terminated, true);
        assert.equal(provider.status().execution.selectedDevice, null);
      });
    }
    await t.test(`${role}: cancellation during NPU loading`, async function cancelAcceleratedSpeechLoad(caseContext) {
      const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: { ml: { createContext() {} }, gpu: {} },
      });
      caseContext.after(function restoreCancelledSpeechNavigator() {
        if (navigatorDescriptor) Object.defineProperty(globalThis, "navigator", navigatorDescriptor);
        else delete globalThis.navigator;
      });
      const { store } = createMemoryStore([role]);
      const controller = new AbortController();
      const workers = [];
      installContractWorker(caseContext, function createCancelledNpuWorker() {
        const contract = createSpeechWorkerContract({
          role,
          responseError: function cancelSelectedNpuLoad(message) {
            if (message.op === "load") controller.abort("cancel selected NPU load");
            return null;
          },
        });
        workers.push(contract);
        return contract;
      });
      const factory = role === "stt" ? createBrowserWhisperProvider : createBrowserKokoroProvider;
      const provider = factory({
        ...providerOptions(role, store),
        execution: { device: "auto", maxConcurrentRequests: 1 },
      });
      caseContext.after(function disposeCancelledSpeechProvider() { return provider.dispose(); });
      await assert.rejects(provider.load({ role, selection: selection(provider), signal: controller.signal }), {
        code: "ARCANE_AI_REQUEST_ABORTED",
      });
      await provider.unload();
      assert.equal(workers.length, 1);
      assert.equal(workers[0].terminated, true);
      assert.equal(provider.status().execution.selectedDevice, null);
    });
  }
});

test("speech Workers forward each concrete backend to the selected upstream engine", async function concreteSpeechWorkerDevices(t) {
  for (const role of ["stt", "tts"]) {
    for (const device of ["webnn-npu", "webgpu", "wasm"]) {
      await t.test(`${role}: ${device}`, async function forwardConcreteSpeechBackend(caseContext) {
        const runtime = createSpeechWorkerRuntime({ role, send() {} });
        const source = role === "stt"
          ? whisperRuntimeSource("return Object.assign(async function transcribe() { return {text:'complete transcript'}; }, {async dispose() {}});")
          : kokoroRuntimeSource("return {async generate() { return {audio:new Float32Array([0]),sampling_rate:24000}; },async dispose() {}};");
        caseContext.after(async function releaseConcreteSpeechRuntime() {
          await runtime.handleMessage({ protocol: SPEECH_WORKER_PROTOCOL, id: 2, op: "unload", payload: null });
          delete globalThis.__arcaneSelectedSpeechDevice;
          delete globalThis.__arcaneSelectedSpeechDtype;
        });
        await runtime.handleMessage({
          protocol: SPEECH_WORKER_PROTOCOL,
          id: 1,
          op: "load",
          payload: {
            configuration: {
              ...selfContainedWorkerConfiguration(source, role),
              execution: { device },
            },
          },
        });
        assert.equal(globalThis.__arcaneSelectedSpeechDevice, device);
        assert.equal(globalThis.__arcaneSelectedSpeechDtype, "q8");
      });
    }
  }
});

test("ordinary artifact graph routing preserves native imports and local bindings", async () => {
  const fixture = ordinaryArtifactGraphFixture();
  const materialized = [];
  const store = createDbopfsSpeechArtifactStore({
    dbopfs: createMemoryDbopfs(),
    fetchImpl: async (url) => responseAt(url, fixture.sources.get(String(url)), { status: 200 }),
    objectUrlFactory: {
      create(blob) {
        const moduleUrl = `blob:ordinary-graph-${String(materialized.length + 1)}`;
        materialized.push({ blob, moduleUrl });
        return moduleUrl;
      },
      revoke() {},
    },
  });
  const prepared = await store.prepare(fixture.graph);
  try {
    assert.equal(
      fixture.graph.files.find((file) => file.path === "runtime/entry.mjs")?.license,
      "complete caller-supplied upstream note",
    );
    assert.equal(
      prepared.runtime.files.some((file) => Object.hasOwn(file, "license")),
      false,
    );
    const sources = await Promise.all(materialized.map(async ({ blob }) => blob.text()));
    const entry = sources.find((source) => source.includes('import "runtime-package"'));
    assert.ok(entry);
    assert.match(entry, /from "blob:ordinary-graph-/u);
    assert.match(entry, /fetch\("[.][.]\/model\/model[.]onnx"\)/u);
    assert.match(
      entry,
      /globalThis[.]__arcaneBrowserSpeechModuleRouterV1[.]fetch\("runtime\/entry[.]mjs","[.][.]\/model\/model[.]onnx"\)/u,
    );
  } finally {
    prepared.release();
  }
});

test("ordinary provider loading materializes complete source content", async (t) => {
  const materialized = [];
  const { dbopfs, store } = createMemoryStore(["stt"], { materialized });
  const contract = createSpeechWorkerContract({ role: "stt" });
  installContractWorker(t, () => contract);
  const whisper = createBrowserWhisperProvider(providerOptions("stt", store));

  const ready = await whisper.load({
    role: "stt",
    selection: selection(whisper),
  });
  assert.equal(ready.state, "ready");
  ready.annotation = "mutable ready state";
  assert.equal(ready.annotation, "mutable ready state");
  const loadRequest = contract.posted.find((message) => message.op === "load");
  assert.equal(loadRequest.payload.configuration.model.dtype, "q8");

  const runtimeBlob = materialized.find((blob) => blob.type === "text/javascript");
  assert.ok(runtimeBlob);
  assert.equal(await runtimeBlob.text(), sourceContent("stt").runtime);
  assert.equal(dbopfs.entries.size > 0, true);

  const response = await whisper.request({
    role: "stt",
    operation: "transcribe",
    payload: { audio: new Float32Array([0]), sampleRate: 16_000 },
  });
  assert.deepEqual(response, { text: "hello from whisper" });
  response.annotation = "mutable provider response";
  assert.equal(response.annotation, "mutable provider response");
  await whisper.dispose();
});

test("speech Worker exposes complete local errors through SDK-owned envelopes", async () => {
  const completeFailure = "provider failure with complete diagnostic context and every trailing detail";
  const messages = [];
  const runtime = createSpeechWorkerRuntime({
    role: "stt",
    send(message) {
      messages.push(message);
    },
  });
  await runtime.handleMessage({
    protocol: SPEECH_WORKER_PROTOCOL,
    id: 1,
    op: "load",
    payload: {
      configuration: selfContainedWorkerConfiguration(
        whisperRuntimeSource(`
          const transcriber = async () => {
            const failure = new Error(${JSON.stringify(completeFailure)});
            failure.code = "ARCANE_AI_PROVIDER_DETAIL";
            failure.cause = failure;
            throw failure;
          };
          transcriber.dispose = async () => undefined;
          return transcriber;
        `),
      ),
    },
  });

  await assert.rejects(
    runtime.handleMessage({
      protocol: SPEECH_WORKER_PROTOCOL,
      id: 2,
      op: "use",
      payload: { audio: new Float32Array([0]), sampleRate: 16_000 },
    }),
    (error) => error?.code === "ARCANE_AI_PROVIDER_REQUEST_FAILED"
      && error?.reason === "stt-transcription-engine-operation-rejected"
      && error?.cause?.message === completeFailure,
  );
  const envelope = messages.find((message) => message.id === 2 && message.ok === false);
  assert.equal(envelope?.error?.protocol, "arcane-ai-speech-worker-error/1");
  assert.equal(envelope?.error?.code, "ARCANE_AI_PROVIDER_REQUEST_FAILED");
  assert.equal(envelope?.error?.message, "The speech engine operation was rejected.");
  assert.equal(envelope?.error?.reason, "stt-transcription-engine-operation-rejected");
  assert.equal(envelope?.error?.cause?.name, "Error");
  assert.equal(envelope?.error?.cause?.message, completeFailure);
  assert.equal(envelope?.error?.cause?.code, "ARCANE_AI_PROVIDER_DETAIL");
  assert.equal(envelope?.error?.cause?.cause, envelope?.error?.cause);
  const clonedEnvelope = structuredClone(envelope.error);
  assert.equal(clonedEnvelope.cause.cause, clonedEnvelope.cause);
  const admitted = normalizeSpeechWorkerErrorEnvelope(envelope.error, "stt", "use");
  assert.equal(admitted?.reason, "stt-transcription-engine-operation-rejected");
  assert.equal(admitted?.cause?.message, completeFailure);
  const { cause: ignoredCause, ...causeFreeEnvelope } = envelope.error;
  void ignoredCause;
  assert.equal(
    normalizeSpeechWorkerErrorEnvelope(causeFreeEnvelope, "stt", "use")?.reason,
    "stt-transcription-engine-operation-rejected",
  );
  assert.equal(normalizeSpeechWorkerErrorEnvelope({
    ...envelope.error,
    extra: true,
  }, "stt", "use"), null);
});

test("speech Worker client retains the admitted cross-Worker cause", async (t) => {
  const diagnostic = {
    name: "Error",
    message: "complete Kokoro diagnostic",
    stack: "complete Kokoro stack",
    code: "KOKORO_RUNTIME_FAILURE",
  };
  installContractWorker(t, () => createSpeechWorkerContract({
    role: "tts",
    responseError: {
      protocol: "arcane-ai-speech-worker-error/1",
      code: "ARCANE_AI_PROVIDER_REQUEST_FAILED",
      message: "The speech engine operation was rejected.",
      reason: "tts-synthesis-engine-operation-rejected",
      cause: diagnostic,
    },
  }));
  const client = createSpeechWorkerClient({ role: "tts" });
  await assert.rejects(
    client.request("use", { text: "complete speech" }),
    (error) => error?.code === "ARCANE_AI_PROVIDER_REQUEST_FAILED"
      && error?.reason === "tts-synthesis-engine-operation-rejected"
      && error?.cause?.message === diagnostic.message
      && error?.cause?.stack === diagnostic.stack,
  );
  await client.terminate();
});

test("speech Worker rejects unknown operations and unavailable runtime capabilities", async () => {
  const client = createSpeechWorkerClient({ role: "stt" });
  await assert.rejects(
    client.request("unknown-operation", null),
    (error) => error?.code === "ARCANE_AI_INVALID_REQUEST"
      && error?.reason === "stt-worker-operation-unknown",
  );

  const runtime = createSpeechWorkerRuntime({ role: "stt", send() {} });
  await assert.rejects(
    runtime.handleMessage({
      protocol: SPEECH_WORKER_PROTOCOL,
      id: 1,
      op: "load",
      payload: {
        configuration: selfContainedWorkerConfiguration(`
          export const env = {};
          export async function pipeline() {
            return async () => ({ text: "unused" });
          }
        `),
      },
    }),
    (error) => error?.code === "ARCANE_AI_PROVIDER_UNAVAILABLE"
      && error?.reason === "transformers-env-backends-onnx-wasm-unavailable",
  );
});

test("browser speech rejects malformed Worker error envelopes", async (t) => {
  const rejectedEnvelopes = [
    {
      protocol: "arcane-ai-speech-worker-error/1",
      code: "ARCANE_AI_UNKNOWN",
      message: "foreign Worker error",
      reason: "unknown-worker-error",
    },
    {},
    {
      protocol: "arcane-ai-speech-worker-error/1",
      code: "ARCANE_AI_PROVIDER_REQUEST_FAILED",
      message: "The speech engine operation was rejected.",
      reason: "stt-worker-model-load-rejected",
      extra: true,
    },
  ];
  const contracts = [];
  installContractWorker(t, () => {
    const responseError = rejectedEnvelopes[contracts.length];
    const contract = createSpeechWorkerContract({ role: "stt", responseError });
    contracts.push(contract);
    return contract;
  });
  const { store } = createMemoryStore(["stt"]);

  for (let index = 0; index < rejectedEnvelopes.length; index += 1) {
    const whisper = createBrowserWhisperProvider(providerOptions("stt", store));
    await assert.rejects(
      whisper.load({ role: "stt", selection: selection(whisper) }),
      (error) => error?.code === "ARCANE_AI_WORKER_MESSAGE_ERROR"
        && error?.reason === "stt-worker-error-envelope-rejected",
    );
    assert.equal(whisper.status().state, "error");
    assert.equal(whisper.status().errorCode, "ARCANE_AI_WORKER_MESSAGE_ERROR");
    assert.equal(contracts[index].terminated, true);
    await whisper.dispose();
  }
});

test("Whisper and Kokoro use independent ordinary Workers and mutable complete results", async (t) => {
  const { store } = createMemoryStore(["stt", "tts"]);
  const workers = { stt: [], tts: [] };
  installContractWorker(t, ({ options }) => {
    const role = options.name.includes("whisper") ? "stt" : "tts";
    const contract = createSpeechWorkerContract({ role });
    workers[role].push(contract);
    return contract;
  });
  const whisper = createBrowserWhisperProvider(providerOptions("stt", store));
  const kokoro = createBrowserKokoroProvider(providerOptions("tts", store));

  await whisper.load({ role: "stt", selection: selection(whisper) });
  await kokoro.load({ role: "tts", selection: selection(kokoro) });
  assert.equal(workers.stt.length, 1);
  assert.equal(workers.tts.length, 4);
  assert.notEqual(workers.stt[0].worker, workers.tts[0].worker);
  assert.notEqual(workers.tts[0].worker, workers.tts[1].worker);
  assert.equal(
    workers.stt[0].posted.find((message) => message.op === "load")
      .payload.configuration.model.dtype,
    "q8",
  );

  const alreadyAborted = new AbortController();
  alreadyAborted.abort("caller cancelled before transcription");
  await assert.rejects(whisper.request({
    role: "stt",
    operation: "transcribe",
    payload: { audio: new Float32Array([0]), sampleRate: 16_000 },
    signal: alreadyAborted.signal,
  }), (error) => error?.code === "ARCANE_AI_REQUEST_ABORTED"
    && error?.reason === "stt-transcription-cancelled"
    && error?.cause === "caller cancelled before transcription");
  assert.equal(workers.stt[0].terminated, false);

  const transcription = await whisper.request({
    role: "stt",
    operation: "transcribe",
    payload: { audio: new Float32Array([0, 0.25]), sampleRate: 16_000 },
  });
  assert.deepEqual(transcription, { text: "hello from whisper" });
  transcription.annotation = "complete transcription";
  assert.equal(transcription.annotation, "complete transcription");

  const speech = await kokoro.request({
    role: "tts",
    operation: "synthesize",
    payload: { text: "Complete spoken content", voice: "af_heart", speed: 1 },
  });
  assert.equal(speech.sampleRate, 24_000);
  assert.equal(speech.voice, "af_heart");
  speech.annotation = "complete synthesis";
  assert.equal(speech.annotation, "complete synthesis");
  assert.ok(speech.audio.every(Number.isFinite));

  await kokoro.unload();
  assert.equal(kokoro.status().state, "unloaded");
  assert.equal(whisper.status().state, "ready");
  assert.ok(workers.tts.every((contract) => contract.terminated));
  assert.equal(workers.stt[0].terminated, false);
  await whisper.dispose();
  await kokoro.dispose();
});

test("shared speech requests preserve complete text and platform capability errors", async (t) => {
  const offlineDescriptor = Object.getOwnPropertyDescriptor(globalThis, "OfflineAudioContext");
  const webkitDescriptor = Object.getOwnPropertyDescriptor(globalThis, "webkitOfflineAudioContext");
  Object.defineProperty(globalThis, "OfflineAudioContext", {
    configurable: true,
    writable: true,
    value: undefined,
  });
  Object.defineProperty(globalThis, "webkitOfflineAudioContext", {
    configurable: true,
    writable: true,
    value: undefined,
  });
  t.after(() => {
    if (offlineDescriptor) {
      Object.defineProperty(globalThis, "OfflineAudioContext", offlineDescriptor);
    } else {
      delete globalThis.OfflineAudioContext;
    }
    if (webkitDescriptor) {
      Object.defineProperty(globalThis, "webkitOfflineAudioContext", webkitDescriptor);
    } else {
      delete globalThis.webkitOfflineAudioContext;
    }
  });

  const { store } = createMemoryStore(["stt", "tts"]);
  const workers = { stt: [], tts: [] };
  installContractWorker(t, ({ options }) => {
    const role = options.name.includes("whisper") ? "stt" : "tts";
    const contract = createSpeechWorkerContract({ role });
    workers[role].push(contract);
    return contract;
  });
  const whisper = createBrowserWhisperProvider(providerOptions("stt", store));
  const kokoro = createBrowserKokoroProvider(providerOptions("tts", store));
  await whisper.load({ role: "stt", selection: selection(whisper) });
  await kokoro.load({ role: "tts", selection: selection(kokoro) });

  const encodedAudio = new Blob([new Uint8Array([9, 8, 7])], { type: "audio/webm" });
  const sharedTranscription = {
    audio: encodedAudio,
    mimeType: "audio/webm; codecs=opus",
    model: whisper.catalog()[0].id,
  };
  await assert.rejects(whisper.request({
    role: "stt",
    selection: selection(whisper),
    operation: "transcribe",
    payload: sharedTranscription,
  }), (error) => error?.code === "ARCANE_AI_AUDIO_DECODE_UNAVAILABLE");
  assert.equal(whisper.status().state, "ready");

  const channels = [
    new Float32Array([0.25, -0.5]),
    new Float32Array([0.75, 0.5]),
  ];
  Object.defineProperty(globalThis, "OfflineAudioContext", {
    configurable: true,
    writable: true,
    value: function ContractOfflineAudioContext() {
      this.decodeAudioData = async function decodeContractAudio() {
        return {
          sampleRate: 16_000,
          length: channels[0].length,
          numberOfChannels: channels.length,
          getChannelData(index) {
            return channels[index];
          },
        };
      };
    },
  });
  assert.deepEqual(await whisper.request({
    role: "stt",
    selection: selection(whisper),
    operation: "transcribe",
    payload: sharedTranscription,
  }), { text: "hello from whisper" });
  const sharedSttUse = workers.stt[0].posted.filter((message) => message.op === "use").at(-1);
  assert.deepEqual([...sharedSttUse.payload.audio], [0.5, 0]);

  const completeInput = "  Speak every word\nand preserve surrounding whitespace.  ";
  const wav = await kokoro.request({
    role: "tts",
    selection: selection(kokoro),
    operation: "synthesize",
    payload: {
      model: kokoro.catalog()[0].id,
      voice: "af_heart",
      input: completeInput,
      responseFormat: "wav",
      speed: 1.25,
    },
  });
  const sharedTtsUse = workers.tts
    .flatMap((contract) => contract.posted)
    .find((message) => message.op === "use");
  assert.deepEqual(sharedTtsUse.payload, {
    text: completeInput,
    voice: "af_heart",
    speed: 1.25,
  });
  assert.equal(wav.contentType, "audio/wav");
  assert.equal(wav.audio instanceof Uint8Array, true);
  assert.equal(new TextDecoder().decode(wav.audio.subarray(0, 4)), "RIFF");
  assert.equal(new TextDecoder().decode(wav.audio.subarray(8, 12)), "WAVE");
  const wavView = new DataView(
    wav.audio.buffer,
    wav.audio.byteOffset,
    wav.audio.byteLength,
  );
  assert.equal(wavView.getUint32(24, true), 24_000);
  assert.equal(wavView.getInt16(44, true), 0);
  assert.equal(wavView.getInt16(46, true), 8192);
  assert.equal(wavView.getInt16(48, true), -8192);
  wav.annotation = "mutable WAV result";
  assert.equal(wav.annotation, "mutable WAV result");

  await whisper.dispose();
  await kokoro.dispose();
});

test("coalesced speech loads preserve each caller and isolate cancellation", async (t) => {
  const options = providerOptions("stt", null);
  const sources = sourceMap(["stt"]);
  let releaseFetch;
  const fetchGate = new Promise((resolve) => {
    releaseFetch = resolve;
  });
  const { store } = createMemoryStore(["stt"], {
    fetchImpl: async (url) => {
      await fetchGate;
      return responseAt(url, sources.get(String(url)), { status: 200 });
    },
  });
  const contract = createSpeechWorkerContract({ role: "stt" });
  installContractWorker(t, () => contract);
  const whisper = createBrowserWhisperProvider({ ...options, store });

  const first = whisper.load({ role: "stt", selection: selection(whisper) });
  const second = whisper.load({ role: "stt", selection: selection(whisper) });
  const controller = new AbortController();
  const cancelled = whisper.load({
    role: "stt",
    selection: selection(whisper),
    signal: controller.signal,
  });
  controller.abort("one caller cancelled while shared loading continued");
  await assert.rejects(
    cancelled,
    (error) => error?.code === "ARCANE_AI_REQUEST_ABORTED"
      && error?.reason === "stt-load-cancelled"
      && error?.cause === "one caller cancelled while shared loading continued",
  );
  releaseFetch();
  const [firstStatus, secondStatus] = await Promise.all([first, second]);
  assert.equal(firstStatus.state, "ready");
  assert.deepEqual(secondStatus, firstStatus);
  assert.equal(contract.posted.filter((message) => message.op === "load").length, 1);
  await whisper.unload();
});

test("unload supersedes an in-flight ordinary artifact fetch", async () => {
  const options = providerOptions("stt", null);
  let fetchStarted;
  const started = new Promise((resolve) => {
    fetchStarted = resolve;
  });
  const { store } = createMemoryStore(["stt"], {
    fetchImpl: async (_url, { signal }) => {
      fetchStarted();
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          const error = new Error("artifact fetch cancelled");
          error.name = "AbortError";
          reject(error);
        }, { once: true });
      });
    },
  });
  const whisper = createBrowserWhisperProvider({ ...options, store });
  const loading = whisper.load({ role: "stt", selection: selection(whisper) });
  await started;
  const unloading = whisper.unload();
  await assert.rejects(
    loading,
    (error) => error?.code === "ARCANE_AI_OPERATION_SUPERSEDED"
      && error?.reason === "stt-load-superseded-by-unload",
  );
  assert.equal((await unloading).lifecycleReason, "stt-unload-completed");
});

test("Kokoro pool isolates one cancelled use and unloads every active slot", async (t) => {
  const { store } = createMemoryStore(["tts"]);
  const workers = [];
  installContractWorker(t, () => {
    const contract = createSpeechWorkerContract({
      role: "tts",
      holdUse: true,
      workerId: workers.length,
    });
    workers.push(contract);
    return contract;
  });
  const kokoro = createBrowserKokoroProvider({
    ...providerOptions("tts", store),
    execution: { device: "wasm", maxConcurrentRequests: 2 },
  });
  await kokoro.load({ role: "tts", selection: selection(kokoro) });
  assert.equal(workers.length, 2);

  const firstText = "  First complete synthesis text.\n";
  const secondText = "Second complete synthesis text with trailing space.  ";
  const firstController = new AbortController();
  const firstUseArrival = workers[0].waitForUse();
  const secondUseArrival = workers[1].waitForUse();
  const firstRequest = kokoro.request({
    role: "tts",
    operation: "synthesize",
    payload: { text: firstText, voice: "af_heart", speed: 1 },
    signal: firstController.signal,
  });
  const secondRequest = kokoro.request({
    role: "tts",
    operation: "synthesize",
    payload: { text: secondText, voice: "af_heart", speed: 1 },
  });
  const [firstUse, secondUse] = await Promise.all([
    firstUseArrival,
    secondUseArrival,
  ]);
  assert.equal(firstUse.payload.text, firstText);
  assert.equal(secondUse.payload.text, secondText);
  assert.deepEqual(kokoro.status().execution, {
    requestedDevice: "wasm",
    selectedDevice: "wasm",
    maxConcurrentRequests: 2,
    activeRequestCount: 2,
  });
  await assert.rejects(
    kokoro.request({
      role: "tts",
      operation: "synthesize",
      payload: { text: "Capacity overflow.", voice: "af_heart", speed: 1 },
    }),
    (error) => error?.code === "ARCANE_AI_PROVIDER_BUSY",
  );

  const firstCancellation = assert.rejects(
    firstRequest,
    (error) => error?.code === "ARCANE_AI_REQUEST_ABORTED"
      && error?.reason === "tts-synthesis-cancelled"
      && error?.cause === "cancel only the first synthesis",
  );
  firstController.abort("cancel only the first synthesis");
  await firstCancellation;
  assert.deepEqual(workers[0].cancelledUseIds, [firstUse.id]);
  assert.equal(workers[0].terminated, false);
  assert.equal(workers[1].terminated, false);
  assert.deepEqual(workers[1].heldUseIds(), [secondUse.id]);
  assert.equal(workers[1].releaseUse(secondUse.id), true);
  const secondResult = await secondRequest;
  assert.equal(secondResult.voice, "af_heart");
  assert.equal(kokoro.status().execution.activeRequestCount, 0);

  const unloadFirstArrival = workers[0].waitForUse();
  const unloadSecondArrival = workers[1].waitForUse();
  const unloadFirst = kokoro.request({
    role: "tts",
    operation: "synthesize",
    payload: { text: "Unload the first active use.", voice: "af_heart", speed: 1 },
  });
  const unloadSecond = kokoro.request({
    role: "tts",
    operation: "synthesize",
    payload: { text: "Unload the second active use.", voice: "af_heart", speed: 1 },
  });
  const [unloadFirstUse, unloadSecondUse] = await Promise.all([
    unloadFirstArrival,
    unloadSecondArrival,
  ]);
  const unloading = kokoro.unload();
  const settlements = await Promise.allSettled([unloadFirst, unloadSecond]);
  assert.ok(settlements.every((settlement) => settlement.status === "rejected"
    && settlement.reason?.code === "ARCANE_AI_OPERATION_SUPERSEDED"));
  assert.equal((await unloading).state, "unloaded");
  assert.ok(workers[0].cancelledUseIds.includes(unloadFirstUse.id));
  assert.ok(workers[1].cancelledUseIds.includes(unloadSecondUse.id));
  assert.ok(workers.every((contract) => contract.terminated));
});

test("STT request cancellation terminates its role Worker", async (t) => {
  const { store } = createMemoryStore(["stt"]);
  const contract = createSpeechWorkerContract({ role: "stt", holdUse: true });
  installContractWorker(t, () => contract);
  const whisper = createBrowserWhisperProvider(providerOptions("stt", store));
  await whisper.load({ role: "stt", selection: selection(whisper) });

  const controller = new AbortController();
  const request = whisper.request({
    role: "stt",
    operation: "transcribe",
    payload: { audio: new Float32Array([0]), sampleRate: 16_000 },
    signal: controller.signal,
  });
  for (let attempt = 0; attempt < 10
    && !contract.posted.some((message) => message.op === "use"); attempt += 1) {
    await Promise.resolve();
  }
  assert.equal(contract.posted.some((message) => message.op === "use"), true);
  controller.abort("cancel only this transcription");
  await assert.rejects(
    request,
    (error) => error?.code === "ARCANE_AI_REQUEST_ABORTED"
      && error?.reason === "stt-transcription-cancelled"
      && error?.cause === "cancel only this transcription",
  );
  assert.equal(contract.terminated, true);
  assert.equal(whisper.status().state, "unloaded");
});

test("unload supersedes pre-Worker audio decoding", async (t) => {
  const { store } = createMemoryStore(["stt"]);
  const contract = createSpeechWorkerContract({ role: "stt" });
  installContractWorker(t, () => contract);
  const decoderDescriptor = Object.getOwnPropertyDescriptor(globalThis, "OfflineAudioContext");
  let decodingStarted;
  const started = new Promise((resolve) => {
    decodingStarted = resolve;
  });
  Object.defineProperty(globalThis, "OfflineAudioContext", {
    configurable: true,
    writable: true,
    value: function PendingSpeechDecoder() {
      this.decodeAudioData = () => {
        decodingStarted();
        return new Promise(() => undefined);
      };
    },
  });
  t.after(() => {
    if (decoderDescriptor) {
      Object.defineProperty(globalThis, "OfflineAudioContext", decoderDescriptor);
    } else {
      delete globalThis.OfflineAudioContext;
    }
  });
  const whisper = createBrowserWhisperProvider(providerOptions("stt", store));
  await whisper.load({ role: "stt", selection: selection(whisper) });
  const request = whisper.request({
    role: "stt",
    operation: "transcribe",
    selection: selection(whisper),
    payload: {
      audio: new Blob([new Uint8Array([1, 2, 3])], { type: "audio/wav" }),
      mimeType: "audio/wav",
      model: whisper.catalog()[0].id,
    },
  });
  await started;
  const unloading = whisper.unload();
  await assert.rejects(
    request,
    (error) => error?.code === "ARCANE_AI_OPERATION_SUPERSEDED"
      && error?.reason === "stt-transcription-superseded-by-unload",
  );
  assert.equal((await unloading).state, "unloaded");
});

test("an unexpected ready speech Worker crash remains visible", async (t) => {
  const { store } = createMemoryStore(["stt"]);
  const contract = createSpeechWorkerContract({ role: "stt" });
  installContractWorker(t, () => contract);
  const whisper = createBrowserWhisperProvider(providerOptions("stt", store));
  await whisper.load({ role: "stt", selection: selection(whisper) });

  contract.crash();
  await new Promise((resolve) => queueMicrotask(resolve));

  assert.equal(whisper.status().state, "error");
  assert.equal(whisper.status().errorCode, "ARCANE_AI_WORKER_CRASHED");
  assert.equal(contract.terminated, true);
});

import {createDigitalOceanFalTTSProvider} from '../browser-runtime/ai/digitalocean-speech.mjs';
import {createTwinCloudTTSProvider as createCanonicalTwinCloudTTSProvider} from '../browser-runtime/ai/twin-cloud-speech.mjs';

function cloudSpeechFixture(fetchImpl, options = {}) {
    return createTwinCloudTTSProvider(
        {
            id: 'cloud-narrator',
            model: {
                id: 'fal-ai/elevenlabs/tts/multilingual-v2',
                defaultVoice: 'Rachel'
            },
            getApiKey: function readSyntheticSpeechKey() {
                return 'synthetic-inference-key';
            },
            fetch: fetchImpl,
            ...options
        }
    );
}

function cloudSpeechRequest(input, options = {}) {
    return {
        role: 'tts',
        operation: 'synthesize',
        payload: {input},
        ...options
    };
}

function completedCloudSpeech(url) {
    return Response.json(
        {status: 'COMPLETED', output: {audio: {url}}}
    );
}

function deferredCloudSpeech() {
    let resolve;
    const promise = new Promise(function retainCloudSpeechResult(accept) {
        resolve = accept;
    });
    return {promise, resolve};
}

test('TWiN Cloud speech preserves its previous factory as the same public function', function cloudSpeechFactoryCompatibility() {
    assert.equal(createTwinCloudTTSProvider, createCanonicalTwinCloudTTSProvider);
    assert.equal(createDigitalOceanFalTTSProvider, createTwinCloudTTSProvider);
});

test(
    'cloud speech keeps four whole-job slots through queued status, running status and the complete download',
    async function cloudSpeechWholeJobCapacity(context) {
        const statusBodies = Array.from({length: 4}, deferredCloudSpeech);
        const audioBodies = Array.from({length: 6}, deferredCloudSpeech);
        const fourStatuses = deferredCloudSpeech();
        const fourDownloads = deferredCloudSpeech();
        const fifthSubmission = deferredCloudSpeech();
        const sixthSubmission = deferredCloudSpeech();
        const submissions = [];
        const downloads = [];
        const statusReads = new Map();
        let heldStatuses = 0;
        const provider = cloudSpeechFixture(
            async function wholeJobCapacityFetch(url, options) {
                if (options.method === 'POST') {
                    const input = JSON.parse(options.body).input.text;
                    submissions.push(input);
                    if (submissions.length === 5) fifthSubmission.resolve();
                    if (submissions.length === 6) sixthSubmission.resolve();
                    return Response.json({status: 'QUEUED', request_id: input});
                }
                const input = url.split('/').at(-1).replace('.mp3', '');
                const index = Number(input.split('-').at(-1));
                if (options.method === 'GET') {
                    const reads = (statusReads.get(input) ?? 0) + 1;
                    statusReads.set(input, reads);
                    if (reads === 1) return Response.json({status: 'IN_PROGRESS', request_id: input});
                    return {
                        ok: true,
                        status: 200,
                        headers: new Headers(),
                        async json() {
                            if (index < statusBodies.length) {
                                heldStatuses += 1;
                                if (heldStatuses === 4) fourStatuses.resolve();
                                await statusBodies[index].promise;
                            }
                            return {status: 'COMPLETED', output: {audio: {url: `https://audio.example/${input}.mp3`}}};
                        }
                    };
                }
                return {
                    ok: true,
                    status: 200,
                    headers: new Headers(),
                    async blob() {
                        downloads.push(input);
                        if (downloads.length === 4) fourDownloads.resolve();
                        await audioBodies[index].promise;
                        return new Blob([input], {type: 'audio/mpeg'});
                    }
                };
            },
            {followUpQueue: {intervalMs: 0}}
        );
        context.after(
            async function releaseWholeJobCapacityBodies() {
                for (const body of statusBodies) body.resolve();
                for (const body of audioBodies) body.resolve();
                await provider.dispose();
            }
        );
        await provider.load();
        const pending = Array.from(
            {length: 6},
            function requestWholeSpeechJob(_, index) {
                return provider.request(cloudSpeechRequest(`squid-${index}`));
            }
        );
        await fourStatuses.promise;
        assert.deepEqual(submissions, ['squid-0', 'squid-1', 'squid-2', 'squid-3']);
        assert.equal(provider.status().execution.activeRequestCount, 4);
        for (const body of statusBodies) body.resolve();
        await fourDownloads.promise;
        assert.equal(submissions.length, 4);
        assert.equal(provider.status().execution.activeRequestCount, 4);
        audioBodies[0].resolve();
        await pending[0];
        await fifthSubmission.promise;
        assert.deepEqual(submissions, ['squid-0', 'squid-1', 'squid-2', 'squid-3', 'squid-4']);
        assert.equal(provider.status().execution.activeRequestCount, 4);
        audioBodies[1].resolve();
        await pending[1];
        await sixthSubmission.promise;
        assert.deepEqual(submissions, ['squid-0', 'squid-1', 'squid-2', 'squid-3', 'squid-4', 'squid-5']);
        for (const body of audioBodies) body.resolve();
        const audio = await Promise.all(pending);
        for (let index = 0; index < audio.length; index += 1) {
            assert.equal(await audio[index].text(), `squid-${index}`);
            assert.equal(statusReads.get(`squid-${index}`), 2);
        }
        assert.equal(provider.status().execution.activeRequestCount, 0);
        assert.equal(provider.status().busy, false);
    }
);

test(
    'cloud speech cancels queued whole jobs before credentials or submission and unload drains its active body',
    async function cloudSpeechQueuedWholeJobCancellation(context) {
        for (const transition of ['caller', 'unload', 'dispose']) {
            const submissionStarted = deferredCloudSpeech();
            const submissionBody = deferredCloudSpeech();
            const calls = [];
            let keyReads = 0;
            const provider = cloudSpeechFixture(
                async function queuedWholeJobCancellationFetch(url, options) {
                    calls.push({url, options});
                    assert.equal(options.method, 'POST');
                    return {
                        ok: true,
                        status: 200,
                        headers: new Headers(),
                        async json() {
                            submissionStarted.resolve();
                            await submissionBody.promise;
                            return {status: 'QUEUED', request_id: 'retired-squid'};
                        }
                    };
                },
                {
                    maxConcurrentRequests: 1,
                    getApiKey: function readQueuedJobCredential() {
                        keyReads += 1;
                        return 'synthetic-queued-job-key';
                    }
                }
            );
            context.after(
                async function releaseCancelledWholeJobBody() {
                    submissionBody.resolve();
                    await provider.dispose();
                }
            );
            await provider.load();
            const active = assert.rejects(
                provider.request(cloudSpeechRequest('Active squid.')),
                {name: 'AbortError'}
            );
            await submissionStarted.promise;
            const controller = new AbortController();
            const queued = assert.rejects(
                provider.request(cloudSpeechRequest('Queued squid.', {signal: controller.signal})),
                {name: 'AbortError'}
            );
            assert.equal(keyReads, 2);
            assert.equal(provider.status().execution.activeRequestCount, 1);
            let retirement;
            if (transition === 'caller') {
                controller.abort('Cancel only the queued squid.');
                await queued;
                assert.equal(calls[0].options.signal.aborted, false);
                retirement = provider.unload();
            } else retirement = provider[transition]();
            await queued;
            assert.equal(calls.length, 1);
            assert.equal(keyReads, 2);
            assert.equal(calls[0].options.signal.aborted, true);
            assert.equal(provider.status().execution.activeRequestCount, 1);
            submissionBody.resolve();
            await Promise.all([active, retirement]);
            assert.equal(calls.length, 1);
            assert.equal(provider.status().state, transition === 'dispose' ? 'disposed' : 'unloaded');
            assert.equal(provider.status().busy, false);
            assert.equal(provider.status().execution.activeRequestCount, 0);
            await provider.dispose();
        }
    }
);

test(
    'cloud speech holds at most four follow-up slots through complete JSON, audio and error bodies while siblings progress',
    async function cloudSpeechResponseBodySlots(context) {
        for (const bodyKind of ['json', 'blob', 'text']) {
            const intervalMs = 20;
            const heldBodies = Array.from({length: 4}, deferredCloudSpeech);
            const fourthBodyStarted = deferredCloudSpeech();
            const starts = [];
            let active = 0;
            let maximumActive = 0;
            let firstSettled = false;
            const provider = cloudSpeechFixture(async function bodyHeldCloudSpeechFetch(url, options) {
                if (options.method === 'POST') {
                    const id = JSON.parse(options.body).input.text;
                    return bodyKind === 'blob'
                        ? completedCloudSpeech(`https://audio.example/${id}.mp3`)
                        : Response.json({status: 'QUEUED', request_id: id});
                }
                const index = starts.length;
                starts.push({url, options, startedAt: Date.now()});
                active += 1;
                maximumActive = Math.max(maximumActive, active);
                const kind = bodyKind === 'text' ? 'text' : options.method === 'GET' ? 'json' : 'blob';
                const response = {
                    ok: kind !== 'text',
                    status: kind === 'text' ? 503 : 200,
                    headers: new Headers(),
                    async [kind]() {
                        if (index === 3) fourthBodyStarted.resolve();
                        try {
                            if (index < heldBodies.length) await heldBodies[index].promise;
                            if (kind === 'text') return `Complete squid rejection for ${url}.\nEvery detail remains.`;
                            if (kind === 'blob') return new Blob([url], {type: 'audio/mpeg'});
                            return {status: 'COMPLETED', output: {audio: {url: `https://audio.example/${url.split('/').at(-1)}.mp3`}}};
                        } finally {
                            active -= 1;
                        }
                    }
                };
                return response;
            }, {maxConcurrentRequests: 6, followUpQueue: {maxConcurrentRequests: 4, intervalMs}});
            context.after(async function releaseHeldCloudSpeechBodies() {
                for (const body of heldBodies) body.resolve();
                await provider.dispose();
            });
            await provider.load();
            const requests = Array.from({length: 6}, function beginBodyHeldSpeech(_, index) {
                return provider.request(cloudSpeechRequest(`squid-${index}`)).then(
                    function speechBodyCompleted(audio) {return {audio};},
                    function speechBodyFailed(error) {return {error};}
                );
            });
            requests[0].then(function recordFirstSpeechSettlement() {firstSettled = true;});
            await fourthBodyStarted.promise;
            await waitForCloudSpeechWindow(intervalMs * 2);
            assert.equal(starts.length, 4);
            assert.equal(active, 4);
            assert.equal(provider.status().execution.activeRequestCount, 6);
            for (const body of heldBodies.slice(1)) body.resolve();
            const siblings = await Promise.all(requests.slice(1));
            assert.equal(firstSettled, false);
            assert.equal(active, 1);
            assert.equal(starts.filter(function firstJobRead(call) {return call.url.endsWith('/squid-0') || call.url.endsWith('/squid-0.mp3');}).length, 1);
            assert.equal(maximumActive, 4);
            for (const result of siblings) {
                if (bodyKind === 'text') {
                    assert.equal(result.error.code, 'ARCANE_AI_CLOUD_SPEECH_HTTP_ERROR');
                    assert.match(result.error.message, /\nEvery detail remains\./u);
                } else assert.equal(result.audio.type, 'audio/mpeg');
            }
            heldBodies[0].resolve();
            await requests[0];
            assert.equal(active, 0);
            for (let index = 1; index < starts.length; index += 1) {
                assert.ok(starts[index].startedAt - starts[index - 1].startedAt >= intervalMs);
            }
            await provider.dispose();
        }
    }
);

test(
    'cloud speech requeues a pending job only after its full status body settles',
    async function cloudSpeechSequentialStatusBodies(context) {
        const firstStatus = deferredCloudSpeech();
        const firstBody = deferredCloudSpeech();
        let bodySettled = false;
        let reads = 0;
        const provider = cloudSpeechFixture(async function sequentialCloudSpeechFetch(url, options) {
            if (options.method === 'POST') {
                const text = JSON.parse(options.body).input.text;
                return text === 'Waiting squid.'
                    ? Response.json({status: 'QUEUED', request_id: 'waiting-squid'})
                    : completedCloudSpeech('https://audio.example/independent-squid.mp3');
            }
            if (options.method !== 'GET') return new Response(url, {headers: {'Content-Type': 'audio/mpeg'}});
            reads += 1;
            assert.equal(url, 'https://inference.do-ai.run/v1/async-invoke/waiting-squid');
            if (reads > 1) {
                assert.equal(bodySettled, true);
                return completedCloudSpeech('https://audio.example/waiting-squid.mp3');
            }
            return {
                ok: true,
                status: 200,
                headers: new Headers(),
                async json() {
                    firstStatus.resolve();
                    await firstBody.promise;
                    bodySettled = true;
                    return {status: 'IN_PROGRESS', request_id: 'waiting-squid'};
                }
            };
        }, {followUpQueue: {maxConcurrentRequests: 4, intervalMs: 20}});
        context.after(async function releaseSequentialSpeechBody() {firstBody.resolve(); await provider.dispose();});
        await provider.load();
        const waiting = provider.request(cloudSpeechRequest('Waiting squid.'));
        await firstStatus.promise;
        const sibling = await provider.request(cloudSpeechRequest('Independent squid.'));
        assert.equal(await sibling.text(), 'https://audio.example/independent-squid.mp3');
        assert.equal(reads, 1);
        firstBody.resolve();
        assert.equal(await (await waiting).text(), 'https://audio.example/waiting-squid.mp3');
        assert.equal(reads, 2);
    }
);

test(
    'cloud speech pending responses and bounded retries rejoin the follow-up queue before later sibling work',
    async function cloudSpeechImmediateFollowUpRequeue(context) {
        for (const outcome of ['pending', 'rate-limit', 'network']) {
            const firstAttempt = deferredCloudSpeech();
            const followUps = [];
            let reads = 0;
            const provider = cloudSpeechFixture(async function immediateRequeueSpeechFetch(url, options) {
                if (options.method === 'POST') {
                    return JSON.parse(options.body).input.text === 'First squid.'
                        ? Response.json({status: 'QUEUED', request_id: 'first-squid'})
                        : completedCloudSpeech('https://audio.example/later-sibling.mp3');
                }
                followUps.push({url, startedAt: Date.now()});
                if (options.method !== 'GET') return new Response(url, {headers: {'Content-Type': 'audio/mpeg'}});
                if (++reads > 1) return completedCloudSpeech('https://audio.example/first-squid.mp3');
                firstAttempt.resolve();
                if (outcome === 'network') throw new TypeError('The first status fetch was interrupted.');
                if (outcome === 'rate-limit') return new Response('Retry this read once.', {status: 429});
                return Response.json({status: 'IN_PROGRESS', request_id: 'first-squid'});
            }, {followUpQueue: {maxConcurrentRequests: 1, intervalMs: 50}});
            context.after(async function disposeImmediateRequeueProvider() {await provider.dispose();});
            await provider.load();
            const first = provider.request(cloudSpeechRequest('First squid.'));
            await firstAttempt.promise;
            // Let the settled fetch/body promise rejoin the queue before the later job arrives.
            await waitForCloudSpeechWindow(0);
            const sibling = provider.request(cloudSpeechRequest('Later sibling.'));
            await Promise.all([first, sibling]);
            assert.equal(reads, 2);
            assert.equal(followUps[0].url, 'https://inference.do-ai.run/v1/async-invoke/first-squid');
            assert.equal(followUps[1].url, followUps[0].url);
            for (let index = 1; index < followUps.length; index += 1) {
                assert.ok(followUps[index].startedAt - followUps[index - 1].startedAt >= 50);
            }
            await provider.dispose();
        }
    }
);

test(
    'cloud speech preserves pending-job Retry-After and shares a status 429 cooldown',
    async function cloudSpeechLocalStatusEligibility(context) {
        for (const status of [200, 429]) {
            const firstRead = deferredCloudSpeech();
            const reads = [];
            const siblingStarts = [];
            const provider = cloudSpeechFixture(async function eligibleCloudSpeechFetch(url, options) {
                if (options.method === 'POST') {
                    if (JSON.parse(options.body).input.text === 'Eligible sibling.') siblingStarts.push(Date.now());
                    return JSON.parse(options.body).input.text === 'Delayed squid.'
                        ? Response.json({status: 'QUEUED', request_id: 'delayed-squid'})
                        : completedCloudSpeech('https://audio.example/eligible-sibling.mp3');
                }
                if (options.method !== 'GET') return new Response(url, {headers: {'Content-Type': 'audio/mpeg'}});
                reads.push({url, startedAt: Date.now()});
                if (reads.length > 1) return completedCloudSpeech('https://audio.example/delayed-squid.mp3');
                firstRead.resolve();
                const headers = {'Retry-After': '1'};
                return status === 429
                    ? new Response('Queued speech operations must wait.', {status, headers})
                    : Response.json({status: 'IN_PROGRESS', request_id: 'delayed-squid'}, {headers});
            }, {followUpQueue: {maxConcurrentRequests: 4, intervalMs: 20}});
            context.after(async function disposeEligibleSpeechProvider() {await provider.dispose();});
            await provider.load();
            const delayed = provider.request(cloudSpeechRequest('Delayed squid.'));
            await firstRead.promise;
            await waitForCloudSpeechWindow(0);
            const sibling = await provider.request(cloudSpeechRequest('Eligible sibling.'));
            assert.equal(await sibling.text(), 'https://audio.example/eligible-sibling.mp3');
            if (status === 200) assert.equal(reads.length, 1);
            else assert.ok(siblingStarts[0] - reads[0].startedAt >= 1000);
            assert.equal(await (await delayed).text(), 'https://audio.example/delayed-squid.mp3');
            assert.equal(reads.length, 2);
            assert.equal(reads[0].url, reads[1].url);
            assert.ok(reads[1].startedAt - reads[0].startedAt >= 1000);
            await provider.dispose();
        }
    }
);

test(
    'cloud speech does not retry JSON or body-parser failures as network failures',
    async function cloudSpeechParserFailureBoundary(context) {
        for (const failure of [new SyntaxError('The complete JSON document is malformed.'), new TypeError('The status body parser failed.')]) {
            const calls = [];
            const provider = cloudSpeechFixture(async function malformedCloudSpeechStatus(url, options) {
                calls.push({url, options});
                if (options.method === 'POST') return Response.json({status: 'QUEUED', request_id: 'malformed-squid'});
                return {ok: true, status: 200, headers: new Headers(), async json() {throw failure;}};
            });
            context.after(async function disposeMalformedSpeechProvider() {await provider.dispose();});
            await provider.load();
            await assert.rejects(provider.request(cloudSpeechRequest('Read the complete document.')), function originalParserFailure(error) {return error === failure;});
            assert.deepEqual(calls.map(function parserRequestMethod(call) {return call.options.method;}), ['POST', 'GET']);
            assert.equal(provider.status().execution.activeRequestCount, 0);
            await provider.dispose();
        }
    }
);

test(
    'cloud speech cancels queued GETs without fetching and retains an aborted active slot until its body settles',
    async function cloudSpeechQueuedAndActiveCancellation(context) {
        const bodyStarted = deferredCloudSpeech();
        const retainedBody = deferredCloudSpeech();
        const submissions = [];
        const downloads = [];
        const provider = cloudSpeechFixture(async function cancellableQueuedSpeechFetch(url, options) {
            if (options.method === 'POST') {
                const input = JSON.parse(options.body).input.text;
                submissions.push(input);
                return completedCloudSpeech(`https://audio.example/${input}.mp3`);
            }
            downloads.push({url, options});
            if (!url.endsWith('/active.mp3')) return new Response(url, {headers: {'Content-Type': 'audio/mpeg'}});
            return {
                ok: true,
                status: 200,
                headers: new Headers(),
                async blob() {
                    bodyStarted.resolve();
                    await retainedBody.promise;
                    return new Blob(['The late active recording.'], {type: 'audio/mpeg'});
                }
            };
        }, {followUpQueue: {maxConcurrentRequests: 1, intervalMs: 20}});
        context.after(async function releaseCancelledSpeechBody() {retainedBody.resolve(); await provider.dispose();});
        await provider.load();
        const activeController = new AbortController();
        const queuedController = new AbortController();
        const active = assert.rejects(provider.request(cloudSpeechRequest('active', {signal: activeController.signal})), {name: 'AbortError'});
        await bodyStarted.promise;
        const queued = assert.rejects(provider.request(cloudSpeechRequest('queued', {signal: queuedController.signal})), {name: 'AbortError'});
        const sibling = provider.request(cloudSpeechRequest('sibling'));
        await waitForCloudSpeechWindow(40);
        assert.deepEqual(submissions, ['active', 'queued', 'sibling']);
        queuedController.abort('Cancel the queued audio retrieval.');
        await queued;
        activeController.abort('Cancel the active audio retrieval.');
        await waitForCloudSpeechWindow(40);
        assert.equal(downloads.length, 1);
        assert.equal(downloads[0].options.signal.aborted, true);
        retainedBody.resolve();
        await active;
        assert.equal(await (await sibling).text(), 'https://audio.example/sibling.mp3');
        assert.deepEqual(downloads.map(function downloadedSpeechUrl(call) {return call.url;}), ['https://audio.example/active.mp3', 'https://audio.example/sibling.mp3']);
        assert.equal(downloads[1].options.signal.aborted, false);
        assert.equal(downloads[1].options.headers, undefined);
        assert.equal(provider.status().state, 'ready');
        assert.equal(provider.status().busy, false);
    }
);

test(
    'cloud speech unload aborts active and queued follow-ups without starting queued downloads',
    async function cloudSpeechUnloadQueuedFollowUps(context) {
        const bodyStarted = deferredCloudSpeech();
        const bodyReleased = deferredCloudSpeech();
        const allSubmitted = deferredCloudSpeech();
        const submissions = [];
        const downloads = [];
        const provider = cloudSpeechFixture(async function unloadQueuedSpeechFetch(url, options) {
            if (options.method === 'POST') {
                const input = JSON.parse(options.body).input.text;
                submissions.push({input, signal: options.signal});
                if (submissions.length === 3) allSubmitted.resolve();
                return completedCloudSpeech(`https://audio.example/${input}.mp3`);
            }
            downloads.push({url, signal: options.signal});
            return {
                ok: true,
                status: 200,
                headers: new Headers(),
                async blob() {
                    bodyStarted.resolve();
                    await bodyReleased.promise;
                    return new Blob(['The retired recording.'], {type: 'audio/mpeg'});
                }
            };
        }, {followUpQueue: {maxConcurrentRequests: 4, intervalMs: 60000}});
        context.after(async function releaseUnloadedSpeechBody() {bodyReleased.resolve(); await provider.dispose();});
        await provider.load();
        const rejections = ['active', 'queued-one', 'queued-two'].map(function startRetiringSpeech(input) {
            return assert.rejects(provider.request(cloudSpeechRequest(input)), {name: 'AbortError'});
        });
        await Promise.all([bodyStarted.promise, allSubmitted.promise]);
        await waitForCloudSpeechWindow(0);
        // Make queued siblings eligible before their timer callback runs. An
        // abort listener must not dispatch them from inside unload's abort loop.
        const readClock = Date.now;
        let unloading;
        try {
            Date.now = function elapsedCloudSpeechCadence() {return readClock() + 60000;};
            unloading = provider.unload();
        } finally {
            Date.now = readClock;
        }
        await waitForCloudSpeechWindow(40);
        assert.equal(downloads.length, 1);
        for (const submission of submissions) assert.equal(submission.signal.aborted, true);
        assert.equal(downloads[0].signal.aborted, true);
        bodyReleased.resolve();
        const unloaded = await unloading;
        await Promise.all(rejections);
        await waitForCloudSpeechWindow(40);
        assert.deepEqual(downloads.map(function retiredSpeechUrl(call) {return call.url;}), ['https://audio.example/active.mp3']);
        assert.equal(unloaded.state, 'unloaded');
        assert.equal(unloaded.busy, false);
        assert.equal(unloaded.execution.activeRequestCount, 0);
    }
);

test(
    'cloud speech retries a readable submission rejection once with the complete original body and no Retry-After header',
    async function retryReadableCloudSpeechSubmission(context) {
        const calls = [];
        const input = '  Read every squid report.\nPreserve the final space. ';
        const provider = cloudSpeechFixture(async function rejectedThenAcceptedSpeech(url, options) {
            calls.push({url, options, startedAt: Date.now()});
            assert.equal(provider.status().execution.activeRequestCount, 1);
            if (options.method === 'POST') {
                if (calls.length === 1) return new Response('Concurrent job capacity is occupied.', {status: 429});
                return completedCloudSpeech('https://audio.example/retried-squid.mp3');
            }
            return new Response('The complete recovered recording.', {headers: {'Content-Type': 'audio/mpeg'}});
        }, {maxConcurrentRequests: 1});
        context.after(async function disposeReadableRetryProvider() {await provider.dispose();});
        await provider.load();
        const audio = await provider.request(cloudSpeechRequest(input));
        assert.equal(await audio.text(), 'The complete recovered recording.');
        assert.deepEqual(calls.map(function requestMethod(call) {return call.options.method;}), ['POST', 'POST', undefined]);
        assert.ok(calls[1].startedAt - calls[0].startedAt >= 1000);
        assert.equal(calls[1].url, calls[0].url);
        assert.equal(calls[1].options.body, calls[0].options.body);
        assert.equal(JSON.parse(calls[1].options.body).input.text, input);
        assert.equal(calls[1].options.signal, calls[0].options.signal);
        assert.equal(calls[1].options.signal.aborted, false);
        assert.equal(calls[2].options.headers, undefined);
        assert.equal(provider.status().state, 'ready');
        assert.equal(provider.status().execution.activeRequestCount, 0);
    }
);

test(
    'cloud speech submission Retry-After pauses queued sibling submissions and its bounded retry',
    async function sharedCloudSpeechSubmissionCooldown(context) {
        const calls = [];
        let announceFirstSubmission;
        const firstSubmission = new Promise(function firstSubmissionStarted(resolve) {announceFirstSubmission = resolve;});
        let firstAttempts = 0;
        const provider = cloudSpeechFixture(async function cooldownSpeechFetch(url, options) {
            if (options.method !== 'POST') return new Response(url, {headers: {'Content-Type': 'audio/mpeg'}});
            const input = JSON.parse(options.body).input.text;
            calls.push({url, options, input, startedAt: Date.now()});
            if (input === 'First squid.' && ++firstAttempts === 1) {
                announceFirstSubmission();
                return new Response('Wait before retrying this submission.', {status: 429, headers: {'Retry-After': '2'}});
            }
            return completedCloudSpeech(input === 'First squid.'
                ? 'https://audio.example/first-cooldown.mp3' : 'https://audio.example/sibling-cooldown.mp3');
        });
        context.after(async function disposeSharedCooldownProvider() {await provider.dispose();});
        await provider.load();
        const first = provider.request(cloudSpeechRequest('First squid.'));
        await firstSubmission;
        await waitForCloudSpeechWindow(0);
        const sibling = provider.request(cloudSpeechRequest('Sibling squid.'));
        await waitForCloudSpeechWindow(50);
        assert.equal(calls.length, 1);
        const siblingAudio = await sibling;
        assert.equal(await siblingAudio.text(), 'https://audio.example/sibling-cooldown.mp3');
        const firstAudio = await first;
        assert.equal(await firstAudio.text(), 'https://audio.example/first-cooldown.mp3');
        assert.equal(calls.length, 3);
        assert.equal(calls.filter(function firstRequest(call) {return call.input === 'First squid.';}).length, 2);
        assert.equal(calls.filter(function siblingRequest(call) {return call.input === 'Sibling squid.';}).length, 1);
        assert.deepEqual(calls.map(function submissionInput(call) {return call.input;}), ['First squid.', 'First squid.', 'Sibling squid.']);
        assert.ok(calls[1].startedAt - calls[0].startedAt >= 2000);
        assert.ok(calls[2].startedAt - calls[0].startedAt >= 2000);
        assert.equal(provider.status().state, 'ready');
        assert.equal(provider.status().busy, false);
    }
);

test(
    'cloud speech retries a transient status network failure using the same accepted job ID',
    async function retryIdentifiedCloudSpeechRead(context) {
        const calls = [];
        let reads = 0;
        const requestId = 'squid job/alpha';
        const provider = cloudSpeechFixture(async function interruptedSpeechStatus(url, options) {
            calls.push({url, options, startedAt: Date.now()});
            if (options.method === 'POST') return Response.json({status: 'QUEUED', request_id: requestId});
            if (options.method === 'GET') {
                if (++reads === 1) throw new TypeError('The first job status response was interrupted.');
                return completedCloudSpeech('https://audio.example/known-job.mp3');
            }
            return new Response('The same accepted job completed.', {headers: {'Content-Type': 'audio/mpeg'}});
        });
        context.after(async function disposeIdentifiedRetryProvider() {await provider.dispose();});
        await provider.load();
        const audio = await provider.request(cloudSpeechRequest('Keep the accepted job.'));
        assert.equal(await audio.text(), 'The same accepted job completed.');
        assert.deepEqual(calls.map(function requestMethod(call) {return call.options.method;}), ['POST', 'GET', 'GET', undefined]);
        const expectedUrl = `https://inference.do-ai.run/v1/async-invoke/${encodeURIComponent(requestId)}`;
        assert.equal(calls[1].url, expectedUrl);
        assert.equal(calls[2].url, expectedUrl);
        assert.equal(calls[1].options.signal, calls[2].options.signal);
        assert.equal(calls[2].options.signal.aborted, false);
        assert.ok(calls[2].startedAt - calls[1].startedAt >= 250);
        assert.equal(provider.status().execution.activeRequestCount, 0);
    }
);

test(
    'cloud speech stops after the second rejected or interrupted status read without resubmitting its job',
    async function boundedCloudSpeechStatusRetry(context) {
        for (const failure of ['rate-limit', 'network']) {
            const calls = [];
            const interruptions = [new TypeError('First status interruption.'), new TypeError('Second status interruption.')];
            let reads = 0;
            const provider = cloudSpeechFixture(async function repeatedlyUnavailableSpeechStatus(url, options) {
                calls.push({url, options, startedAt: Date.now()});
                if (options.method === 'POST') return Response.json({status: 'QUEUED', request_id: `bounded-${failure}`});
                assert.equal(options.method, 'GET');
                reads += 1;
                if (failure === 'network') throw interruptions[reads - 1];
                return new Response(`Complete status rejection ${reads}.\nRetain this diagnostic.`, {status: 429});
            });
            context.after(async function disposeBoundedStatusProvider() {await provider.dispose();});
            await provider.load();
            await assert.rejects(provider.request(cloudSpeechRequest('Preserve the finite failure.')), function finalStatusError(error) {
                return failure === 'network' ? error === interruptions[1]
                    : error.code === 'ARCANE_AI_CLOUD_SPEECH_HTTP_ERROR'
                        && error.message.includes('Complete status rejection 2.\nRetain this diagnostic.');
            });
            assert.deepEqual(calls.map(function requestMethod(call) {return call.options.method;}), ['POST', 'GET', 'GET']);
            assert.equal(reads, 2);
            assert.equal(calls[1].url, calls[2].url);
            assert.ok(calls[2].startedAt - calls[1].startedAt >= 250);
            assert.equal(provider.status().state, 'ready');
            assert.equal(provider.status().busy, false);
            await provider.dispose();
        }
    }
);

test(
    'cloud speech never repeats a submission after a network, JSON or rejection-body read failure',
    async function ambiguousCloudSpeechSubmission(context) {
        for (const phase of ['fetch', 'json', 'text']) {
            const failure = new TypeError(`The complete POST ${phase} result could not be read.`);
            const calls = [];
            const provider = cloudSpeechFixture(
                async function ambiguousSpeechFetch(url, options) {
                    calls.push({url, options});
                    if (phase === 'fetch') throw failure;
                    return {
                        ok: phase === 'json',
                        status: phase === 'json' ? 200 : 429,
                        headers: new Headers(),
                        async [phase]() {throw failure;}
                    };
                }
            );
            context.after(
                async function disposeAmbiguousSubmissionProvider() {await provider.dispose();}
            );
            await provider.load();
            await assert.rejects(
                provider.request(cloudSpeechRequest('Submit this recording only once.')),
                function originalSubmissionError(error) {return error === failure;}
            );
            assert.equal(calls.length, 1);
            assert.equal(calls[0].options.method, 'POST');
            assert.equal(provider.status().state, 'ready');
            assert.equal(provider.status().execution.activeRequestCount, 0);
            await provider.dispose();
        }
    }
);

test(
    'cloud speech cancellation during a submission retry delay prevents a late resubmission',
    async function cancelCloudSpeechSubmissionRetry(context) {
        const calls = [];
        const rejectionRead = deferredCloudSpeech();
        const provider = cloudSpeechFixture(async function cancelledRetrySpeechFetch(url, options) {
            calls.push({url, options});
            assert.equal(options.method, 'POST');
            const response = new Response('The concurrency slot is unavailable.', {status: 429});
            const readError = response.text.bind(response);
            response.text = async function observeReadableRejection() {
                const detail = await readError();
                rejectionRead.resolve();
                return detail;
            };
            return response;
        });
        context.after(async function disposeCancelledRetryProvider() {await provider.dispose();});
        await provider.load();
        const controller = new AbortController();
        const pending = provider.request(cloudSpeechRequest('Cancel the waiting recording.', {signal: controller.signal}));
        const rejected = assert.rejects(pending, {name: 'AbortError', code: 'ARCANE_AI_REQUEST_ABORTED'});
        await rejectionRead.promise;
        await waitForCloudSpeechWindow(0);
        const siblingController = new AbortController();
        const sibling = assert.rejects(
            provider.request(cloudSpeechRequest('Cancel the queued initial submission.', {signal: siblingController.signal})),
            {name: 'AbortError'}
        );
        await waitForCloudSpeechWindow(0);
        siblingController.abort('The caller stopped the initial submission.');
        await sibling;
        controller.abort('The caller stopped this recording.');
        await rejected;
        await waitForCloudSpeechWindow(1100);
        assert.equal(calls.length, 1);
        assert.equal(provider.status().state, 'ready');
        assert.equal(provider.status().busy, false);
    }
);

test(
    'a failed cloud speech job leaves its accepted sibling polling under its original ID and signal',
    async function preserveAcceptedCloudSpeechSibling(context) {
        const calls = [];
        let announceFirstSubmission;
        const firstSubmission = new Promise(function firstJobAccepted(resolve) {announceFirstSubmission = resolve;});
        let siblingAccepted = false;
        let failureReported = false;
        let siblingReadsAfterFailure = 0;
        const provider = cloudSpeechFixture(async function independentSpeechJobs(url, options) {
            calls.push({url, options});
            if (options.method === 'POST') {
                const sibling = JSON.parse(options.body).input.text === 'Preserve the sibling recording.';
                if (sibling) siblingAccepted = true;
                else announceFirstSubmission();
                return Response.json({status: 'QUEUED', request_id: sibling ? 'sibling-job' : 'failed-job'});
            }
            if (options.method === 'GET') {
                if (url.endsWith('/failed-job')) {
                    if (!siblingAccepted) return Response.json({status: 'IN_PROGRESS', request_id: 'failed-job'});
                    failureReported = true;
                    return Response.json({status: 'FAILED', request_id: 'failed-job', error: {message: 'Only this job failed.'}});
                }
                assert.ok(url.endsWith('/sibling-job'));
                if (!failureReported || ++siblingReadsAfterFailure === 1) {
                    return Response.json({status: 'IN_PROGRESS', request_id: 'sibling-job'});
                }
                return completedCloudSpeech('https://audio.example/surviving-sibling.mp3');
            }
            return new Response('The accepted sibling finished completely.', {headers: {'Content-Type': 'audio/mpeg'}});
        });
        context.after(async function disposeSiblingJobProvider() {await provider.dispose();});
        await provider.load();
        const failed = assert.rejects(provider.request(cloudSpeechRequest('Let only this job fail.')), function failedJobDiagnostic(error) {
            return error.code === 'ARCANE_AI_CLOUD_SPEECH_GENERATION_FAILED' && error.message.includes('Only this job failed.');
        });
        await firstSubmission;
        const sibling = provider.request(cloudSpeechRequest('Preserve the sibling recording.'));
        await failed;
        assert.equal(siblingAccepted, true);
        assert.equal(provider.status().state, 'ready');
        assert.equal(provider.status().execution.activeRequestCount, 1);
        const submission = calls.find(function siblingSubmission(call) {
            return call.options.method === 'POST' && JSON.parse(call.options.body).input.text === 'Preserve the sibling recording.';
        });
        assert.ok(submission);
        assert.equal(submission.options.signal.aborted, false);
        const audio = await sibling;
        assert.equal(await audio.text(), 'The accepted sibling finished completely.');
        const reads = calls.filter(function siblingStatusRead(call) {return call.options.method === 'GET' && call.url.endsWith('/sibling-job');});
        assert.ok(reads.length >= 2);
        for (const read of reads) {
            assert.equal(read.options.signal, submission.options.signal);
            assert.equal(read.options.signal.aborted, false);
        }
        assert.equal(calls.filter(function acceptedSubmission(call) {return call.options.method === 'POST';}).length, 2);
        assert.equal(provider.status().busy, false);
    }
);

test(
    'cloud speech configuration and activation are local and expose no credential',
    async function cloudSpeechActivationContract() {
        const calls = [];
        const provider = cloudSpeechFixture(
            async function unusedCloudSpeechFetch(...argumentsList) {
                calls.push(argumentsList);
                throw new Error('Activation must not call the network.');
            }
        );
        const selected = {
            providerId: provider.id,
            modelId: provider.catalog()[0].id,
            localOnly: false
        };
        assert.equal(provider.protocol, 'arcane-ai-provider/2');
        assert.equal(provider.localOnly, false);
        assert.deepEqual(
            provider.catalog()[0].speech,
            {responseFormats: ['provider-native'], defaultResponseFormat: 'provider-native'}
        );
        assert.equal(provider.status().state, 'unloaded');
        assert.equal(provider.status().execution.selectedDevice, null);
        const inspected = await provider.inspect(
            selected,
            {role: 'tts'}
        );
        assert.equal(inspected.available, true);
        assert.equal(inspected.authority.protocol, 'arcane-ai-model-authority/1');
        assert.equal(inspected.authority.modelId, selected.modelId);
        const loaded = await provider.load(
            {role: 'tts', selection: selected}
        );
        assert.equal(loaded.state, 'ready');
        assert.equal(loaded.loaded, true);
        assert.equal(loaded.execution.selectedDevice, 'remote');
        assert.equal(loaded.execution.maxConcurrentRequests, 4);
        assert.equal(JSON.stringify({inspected, loaded}).includes('synthetic-inference-key'), false);
        assert.deepEqual(calls, []);
        assert.equal((await provider.unload()).state, 'unloaded');
        assert.equal((await provider.dispose()).state, 'disposed');
        await assert.rejects(
            provider.load(),
            {code: 'ARCANE_AI_PROVIDER_DISPOSED'}
        );
        assert.deepEqual(calls, []);
    }
);

test(
    'cloud speech queues excess whole jobs while admitted submissions run concurrently and preserve full input',
    async function cloudSpeechConcurrentRequestContract() {
        const submissions = [];
        const mediaRequests = [];
        const thirdSubmission = deferredCloudSpeech();
        let announceSubmissions;
        const submissionsStarted = new Promise(function waitForBothSpeechSubmissions(resolve) {
            announceSubmissions = resolve;
        });
        const provider = cloudSpeechFixture(
            function deferredCloudSpeechFetch(url, options) {
                if (options.method === 'POST') {
                    return new Promise(
                        function retainSpeechSubmission(resolve) {
                            submissions.push(
                                {url, options, resolve, startedAt: Date.now()}
                            );
                            if (submissions.length === 2) announceSubmissions();
                            if (submissions.length === 3) thirdSubmission.resolve();
                        }
                    );
                }
                mediaRequests.push(
                    {url, options}
                );
                return Promise.resolve(
                    new Response(
                        url,
                        {headers: {'Content-Type': 'audio/mpeg'}}
                    )
                );
            },
            {maxConcurrentRequests: 2}
        );
        await provider.load();
        const firstInput = '  The disco squid says: **complete** text.\nKeep every mark!  ';
        const first = provider.request(
            cloudSpeechRequest(
                firstInput,
                {payload: {input: firstInput, voice: 'Sarah', speed: 0.7, responseFormat: 'provider-native'}}
            )
        );
        const second = provider.request(
            cloudSpeechRequest('Second squid.')
        );
        await waitForCloudSpeechWindow(0);
        assert.equal(submissions.length, 2);
        assert.equal(provider.status().state, 'ready');
        assert.equal(provider.status().busy, true);
        assert.equal(provider.status().execution.activeRequestCount, 2);
        const third = provider.request(
            cloudSpeechRequest('Wait in the provider queue.')
        );
        await submissionsStarted;
        assert.equal(submissions.length, 2);
        assert.deepEqual(mediaRequests, []);
        assert.equal(provider.status().execution.activeRequestCount, 2);
        assert.deepEqual(
            JSON.parse(submissions[0].options.body),
            {
                model_id: 'fal-ai/elevenlabs/tts/multilingual-v2',
                input: {text: firstInput, voice: 'Sarah', speed: 0.7}
            }
        );
        assert.equal(submissions[0].url, 'https://inference.do-ai.run/v1/async-invoke');
        assert.equal(submissions[0].options.headers.Authorization, 'Bearer synthetic-inference-key');
        assert.equal(JSON.parse(submissions[1].options.body).input.voice, 'Rachel');
        submissions[1].resolve(
            completedCloudSpeech('https://audio.example/second.mp3')
        );
        const secondAudio = await second;
        assert.equal(await secondAudio.text(), 'https://audio.example/second.mp3');
        await thirdSubmission.promise;
        assert.equal(provider.status().execution.activeRequestCount, 2);
        assert.equal(JSON.parse(submissions[2].options.body).input.text, 'Wait in the provider queue.');
        submissions[2].resolve(
            completedCloudSpeech('https://audio.example/third.mp3')
        );
        assert.equal(await (await third).text(), 'https://audio.example/third.mp3');
        submissions[0].resolve(
            completedCloudSpeech('https://audio.example/first.mp3')
        );
        const firstAudio = await first;
        assert.equal(await firstAudio.text(), 'https://audio.example/first.mp3');
        assert.equal(firstAudio.type, 'audio/mpeg');
        assert.equal(provider.status().busy, false);
        for (const request of mediaRequests) {
            assert.equal(request.options.headers, undefined);
            assert.equal(JSON.stringify(request).includes('synthetic-inference-key'), false);
        }
        await provider.dispose();
    }
);

test(
    'cloud speech follows queued and running jobs and retries a rate-limited status read once',
    async function cloudSpeechStatusPollingContract() {
        const calls = [];
        let reads = 0;
        const provider = cloudSpeechFixture(
            async function cloudSpeechStatusFetch(url, options) {
                calls.push(
                    {url, method: options.method, startedAt: Date.now()}
                );
                if (options.method === 'POST') {
                    return Response.json(
                        {status: 'QUEUED', request_id: 'squid-job'}
                    );
                }
                if (options.method === 'GET') {
                    assert.equal(url, 'https://inference.do-ai.run/v1/async-invoke/squid-job');
                    assert.equal(options.headers.Authorization, 'Bearer synthetic-inference-key');
                    reads += 1;
                    if (reads === 1) {
                        return new Response(
                            'Try the status again.',
                            {status: 429, headers: {'Retry-After': '0'}}
                        );
                    }
                    if (reads === 2) {
                        return Response.json(
                            {status: 'IN_PROGRESS', request_id: 'squid-job'}
                        );
                    }
                    return completedCloudSpeech('https://audio.example/squid.mp3');
                }
                return new Response(
                    'Finished speech.',
                    {headers: {'Content-Type': 'audio/mpeg'}}
                );
            }
        );
        await provider.load();
        const audio = await provider.request(
            cloudSpeechRequest('Read every tentacle report.')
        );
        assert.equal(await audio.text(), 'Finished speech.');
        assert.deepEqual(
            calls.map(
                function cloudSpeechMethod(call) {
                    return call.method;
                }
            ),
            ['POST', 'GET', 'GET', 'GET', undefined]
        );
        for (let index = 2; index < calls.length; index += 1) {
            assert.ok(calls[index].startedAt - calls[index - 1].startedAt >= 250);
        }
        await provider.dispose();
    }
);

test(
    'cloud speech cancellation aborts an active media request and unload settles all owned work',
    async function cloudSpeechCancellationContract() {
        let announceMedia;
        const mediaStarted = new Promise(
            function captureCloudSpeechMediaStart(resolve) {
                announceMedia = resolve;
            }
        );
        let mediaSignal;
        const provider = cloudSpeechFixture(
            function pendingCloudSpeechMediaFetch(url, options) {
                if (options.method === 'POST') {
                    return Promise.resolve(
                        completedCloudSpeech('https://audio.example/cancel.mp3')
                    );
                }
                mediaSignal = options.signal;
                announceMedia();
                return new Promise(
                    function waitForSpeechMediaAbort(resolve, reject) {
                        options.signal.addEventListener(
                            'abort',
                            function abortSyntheticSpeechMedia() {
                                reject(
                                    new DOMException('Aborted media request.', 'AbortError')
                                );
                            },
                            {once: true}
                        );
                    }
                );
            }
        );
        await provider.load();
        const request = provider.request(
            cloudSpeechRequest('Cancel this squid.')
        );
        const rejected = assert.rejects(
            request,
            {name: 'AbortError', code: 'ARCANE_AI_REQUEST_ABORTED'}
        );
        await mediaStarted;
        const unloaded = await provider.unload();
        await rejected;
        assert.equal(mediaSignal.aborted, true);
        assert.equal(unloaded.state, 'unloaded');
        assert.equal(unloaded.busy, false);
        assert.equal(unloaded.execution.activeRequestCount, 0);
        await provider.dispose();
    }
);

test(
    'cloud speech suppresses late submission headers and a late submission body after cancellation',
    async function cloudSpeechLateResultContract() {
        let resolveSubmission;
        let submissionSignal;
        let announceSubmission;
        const submissionStarted = new Promise(
            function captureLateSpeechSubmissionStart(resolve) {
                announceSubmission = resolve;
            }
        );
        const calls = [];
        const provider = cloudSpeechFixture(
            function retainedCloudSpeechSubmission(url, options) {
                calls.push(url);
                submissionSignal = options.signal;
                return new Promise(
                    function saveCloudSpeechSubmission(resolve) {
                        resolveSubmission = resolve;
                        announceSubmission();
                    }
                );
            }
        );
        await provider.load();
        const controller = new AbortController();
        const request = provider.request(
            cloudSpeechRequest(
                'One complete sentence.',
                {signal: controller.signal}
            )
        );
        const rejected = assert.rejects(
            request,
            {name: 'AbortError', code: 'ARCANE_AI_REQUEST_ABORTED'}
        );
        await submissionStarted;
        controller.abort('The speaker stopped.');
        resolveSubmission(
            completedCloudSpeech('https://audio.example/must-not-fetch.mp3')
        );
        await rejected;
        assert.equal(submissionSignal.aborted, true);
        assert.equal(calls.length, 1);
        assert.equal(provider.status().execution.activeRequestCount, 0);
        await provider.dispose();

        const pollingController = new AbortController();
        let announcePolling;
        const pendingStatus = new Promise(
            function captureSpeechPollingStart(resolve) {
                announcePolling = resolve;
            }
        );
        const submissionBody = deferredCloudSpeech();
        const pollingProvider = cloudSpeechFixture(
            async function cancelledCloudSpeechStatusFetch(url, options) {
                assert.equal(options.method, 'POST');
                return {
                    ok: true,
                    async json() {
                        announcePolling();
                        await submissionBody.promise;
                        return {status: 'QUEUED', request_id: 'cancel-queued-job'};
                    }
                };
            }
        );
        await pollingProvider.load();
        const polling = pollingProvider.request(
            cloudSpeechRequest(
                'Stop the pending job observation.',
                {signal: pollingController.signal}
            )
        );
        const pollingRejected = assert.rejects(
            polling,
            {name: 'AbortError'}
        );
        await pendingStatus;
        pollingController.abort();
        submissionBody.resolve();
        await pollingRejected;
        await pollingProvider.dispose();
    }
);

test(
    'cloud speech reports missing credentials, unsupported speed, failed jobs and complete errors after one rejected-submission retry',
    async function cloudSpeechFailureContract() {
        let calls = 0;
        const missingKey = cloudSpeechFixture(
            async function unexpectedCloudSpeechFetch() {
                calls += 1;
            },
            {
                getApiKey: function missingSpeechKey() {
                    return '';
                }
            }
        );
        await assert.rejects(
            missingKey.inspect(),
            {code: 'ARCANE_AI_CLOUD_SPEECH_KEY_REQUIRED'}
        );
        await assert.rejects(
            missingKey.load(),
            {code: 'ARCANE_AI_CLOUD_SPEECH_KEY_REQUIRED'}
        );
        assert.equal(calls, 0);
        await missingKey.dispose();

        const credentialCause = new Error('The credential store is unavailable.');
        const credentialFailure = new Error(
            'The credential read failed.',
            {cause: credentialCause}
        );
        const unavailableKey = cloudSpeechFixture(
            async function unusedCredentialFailureFetch() {
                calls += 1;
            },
            {
                getApiKey: async function failSpeechCredentialRead() {
                    throw credentialFailure;
                }
            }
        );
        await assert.rejects(
            unavailableKey.inspect(),
            function retainOriginalCredentialFailure(error) {
                return error === credentialFailure && error.cause === credentialCause;
            }
        );
        assert.equal(unavailableKey.status().state, 'unloaded');
        assert.equal(Object.hasOwn(unavailableKey.status(), 'error'), false);
        assert.equal(calls, 0);
        await unavailableKey.dispose();

        const completeError = 'Provider rejected this submission.\nThe whole diagnostic remains available.';
        const provider = cloudSpeechFixture(
            async function rejectedCloudSpeechSubmission() {
                calls += 1;
                return new Response(
                    completeError,
                    {status: 429, headers: {'Retry-After': '0'}}
                );
            }
        );
        await provider.load();
        await assert.rejects(
            provider.request(
                cloudSpeechRequest(
                    'Too quick.',
                    {payload: {input: 'Too quick.', speed: 1.3}}
                )
            ),
            {name: 'RangeError', code: 'ARCANE_AI_TTS_SPEED_INVALID'}
        );
        assert.equal(calls, 0);
        await assert.rejects(
            provider.request(
                cloudSpeechRequest('A rejected submission gets one retry, not an endless loop.')
            ),
            function completeCloudSpeechError(error) {
                return error.code === 'ARCANE_AI_CLOUD_SPEECH_HTTP_ERROR' && error.message.includes(completeError);
            }
        );
        assert.equal(calls, 2);
        await provider.dispose();

        const failed = cloudSpeechFixture(
            async function failedCloudSpeechJob() {
                return Response.json(
                    {status: 'FAILED', error: {message: 'Model unavailable.'}}
                );
            }
        );
        await failed.load();
        await assert.rejects(
            failed.request(
                cloudSpeechRequest('A failed job stays visible.')
            ),
            function reportedFailedSpeechJob(error) {
                return error.code === 'ARCANE_AI_CLOUD_SPEECH_GENERATION_FAILED'
                    && error.message.includes('Model unavailable.');
            }
        );
        await failed.dispose();
    }
);

test(
    'cloud speech waits for the application credential only during inspection, activation and synthesis',
    async function delayedCloudSpeechCredentialContract() {
        const calls = [];
        let keyReads = 0;
        let releaseKey;
        let currentKey = new Promise(
            function retainCloudActivationKey(resolve) {
                releaseKey = resolve;
            }
        );
        const provider = cloudSpeechFixture(
            async function completeCredentialGatedSpeech(url, options) {
                calls.push(
                    {url, options}
                );
                if (options.method === 'POST') {
                    return completedCloudSpeech('https://audio.example/after-key.ogg');
                }
                return new Response(
                    'The patient kraken sings.',
                    {headers: {'Content-Type': 'audio/ogg'}}
                );
            },
            {
                getApiKey: function readApplicationCredentialRefresh() {
                    keyReads += 1;
                    return currentKey;
                }
            }
        );
        provider.catalog();
        provider.status();
        assert.equal(keyReads, 0);
        assert.deepEqual(calls, []);
        const inspection = provider.inspect();
        const activation = provider.load();
        assert.equal(keyReads, 2);
        assert.equal(provider.status().state, 'loading');
        assert.equal(provider.status().loaded, false);
        assert.deepEqual(calls, []);
        releaseKey('synthetic-refreshed-speech-key');
        assert.equal((await inspection).available, true);
        assert.equal((await activation).state, 'ready');
        assert.deepEqual(calls, []);

        currentKey = new Promise(
            function retainCloudInferenceKey(resolve) {
                releaseKey = resolve;
            }
        );
        const speech = provider.request(
            cloudSpeechRequest('The patient kraken sings.')
        );
        assert.equal(keyReads, 3);
        assert.equal(provider.status().busy, true);
        assert.deepEqual(calls, []);
        releaseKey('synthetic-rotated-speech-key');
        const audio = await speech;
        assert.equal(audio.type, 'audio/ogg');
        assert.equal(await audio.text(), 'The patient kraken sings.');
        assert.equal(calls[0].options.method, 'POST');
        assert.equal(calls[0].options.headers.Authorization, 'Bearer synthetic-rotated-speech-key');
        assert.equal(calls[1].options.headers, undefined);
        assert.equal(calls.length, 2);
        assert.equal(JSON.stringify(provider.status()).includes('synthetic-rotated-speech-key'), false);
        await provider.dispose();
    }
);

test(
    'cloud speech cancellation settles before a shared credential refresh and never submits a late request',
    async function cancelledCloudSpeechCredentialContract() {
        for (const operation of ['inspect', 'load', 'request']) {
            let currentKey = 'synthetic-initial-speech-key';
            let releaseKey;
            const calls = [];
            const provider = cloudSpeechFixture(
                async function unexpectedCancelledCredentialFetch(url) {
                    calls.push(url);
                    throw new Error('A cancelled credential wait must not submit speech.');
                },
                {
                    getApiKey: function readSharedSpeechCredential() {
                        return currentKey;
                    }
                }
            );
            if (operation === 'request') await provider.load();
            const sharedRefresh = new Promise(
                function retainSharedCredentialRefresh(resolve) {
                    releaseKey = resolve;
                }
            );
            currentKey = sharedRefresh;
            const controller = new AbortController();
            const pending = operation === 'inspect'
                ? provider.inspect(undefined, {signal: controller.signal})
                : operation === 'load'
                    ? provider.load({signal: controller.signal})
                    : provider.request(
                        cloudSpeechRequest(
                            'This kraken stopped waiting.',
                            {signal: controller.signal}
                        )
                    );
            const rejected = assert.rejects(
                pending,
                {name: 'AbortError', code: 'ARCANE_AI_REQUEST_ABORTED'}
            );
            controller.abort('The caller cancelled its wait.');
            await rejected;
            assert.equal(provider.status().state, operation === 'request' ? 'ready' : 'unloaded');
            assert.equal(provider.status().busy, false);
            assert.deepEqual(calls, []);
            releaseKey('synthetic-late-shared-key');
            assert.equal(await sharedRefresh, 'synthetic-late-shared-key');
            await Promise.resolve();
            assert.deepEqual(calls, []);
            assert.equal(provider.status().state, operation === 'request' ? 'ready' : 'unloaded');
            await provider.dispose();
        }
    }
);

test(
    'cloud speech unload and disposal cancel pending credential activation without resurrecting readiness',
    async function retiredCloudSpeechCredentialContract() {
        for (const transition of ['unload', 'dispose']) {
            let releaseKey;
            const sharedRefresh = new Promise(
                function retainRetiringSpeechCredential(resolve) {
                    releaseKey = resolve;
                }
            );
            const provider = cloudSpeechFixture(
                async function unusedRetiredSpeechFetch() {
                    throw new Error('Retired speech must not fetch.');
                },
                {
                    getApiKey: function readRetiringSpeechCredential() {
                        return sharedRefresh;
                    }
                }
            );
            const inspectionRejected = assert.rejects(
                provider.inspect(),
                {name: 'AbortError'}
            );
            const activationRejected = assert.rejects(
                provider.load(),
                {name: 'AbortError'}
            );
            await provider[transition]();
            await Promise.all([inspectionRejected, activationRejected]);
            const expectedState = transition === 'dispose' ? 'disposed' : 'unloaded';
            assert.equal(provider.status().state, expectedState);
            releaseKey('synthetic-retired-refresh-key');
            assert.equal(await sharedRefresh, 'synthetic-retired-refresh-key');
            await Promise.resolve();
            assert.equal(provider.status().state, expectedState);
            assert.equal(provider.status().loaded, false);
            await provider.dispose();
        }
    }
);
