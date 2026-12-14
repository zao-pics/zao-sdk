import { ZaoApiError, ZaoTimeoutError } from "./errors.js";
import { HttpTransport } from "./http.js";
import type {
  AccountStatusResponse,
  Generation,
  GenerationCreateRequest,
  GenerationCreateResponse,
  GenerationGetResponse,
  GenerationKind,
  GenerationListQuery,
  GenerationListResponse,
  GenerationQuoteRequest,
  GenerationQuoteResponse,
  GenerationWaitOptions,
  ModelGetResponse,
  ModelsListResponse,
  RequestOptions,
  UploadBufferInput,
  UploadBufferResult,
  UploadGrantRequest,
  UploadGrantResponse,
  VoiceListQuery,
  VoiceListResponse,
  ZaoClientOptions,
} from "./types.js";

const DEFAULT_LONG_POLL_SECONDS = 30;
const DEFAULT_POLL_INTERVAL_MS = 500;
const DEFAULT_WAIT_TIMEOUT_MS = 900_000;

function isTerminalStatus(status: string | undefined): boolean {
  return status === "succeeded" || status === "failed";
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("Polling aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("Polling aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function encodeModelPath(modelId: string): string {
  return modelId
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

export class ZaoClient {
  private readonly http: HttpTransport;

  readonly generations: {
    create: (
      body: GenerationCreateRequest,
      options?: RequestOptions,
    ) => Promise<GenerationCreateResponse>;
    list: (
      query?: GenerationListQuery,
      options?: RequestOptions,
    ) => Promise<GenerationListResponse>;
    quote: (
      body: GenerationQuoteRequest,
      options?: RequestOptions,
    ) => Promise<GenerationQuoteResponse>;
    get: (
      id: string,
      options?: RequestOptions & { wait?: number },
    ) => Promise<GenerationGetResponse>;
    wait: (id: string, options?: GenerationWaitOptions) => Promise<Generation>;
    run: (
      body: GenerationCreateRequest,
      options?: RequestOptions & GenerationWaitOptions,
    ) => Promise<Generation>;
    download: (
      id: string,
      options?: RequestOptions & { index?: number },
    ) => Promise<Uint8Array>;
  };

  readonly models: {
    list: (
      query?: { kind?: GenerationKind },
      options?: RequestOptions,
    ) => Promise<ModelsListResponse>;
    get: (id: string, options?: RequestOptions) => Promise<ModelGetResponse>;
  };

  readonly voices: {
    list: (query?: VoiceListQuery, options?: RequestOptions) => Promise<VoiceListResponse>;
  };

  readonly uploads: {
    createGrant: (body: UploadGrantRequest, options?: RequestOptions) => Promise<UploadGrantResponse>;
    uploadBuffer: (input: UploadBufferInput, options?: RequestOptions) => Promise<UploadBufferResult>;
  };

  readonly account: {
    get: (options?: RequestOptions) => Promise<AccountStatusResponse>;
  };

  constructor(options: ZaoClientOptions = {}) {
    this.http = new HttpTransport(options);

    const getGeneration = (id: string, opts?: RequestOptions & { wait?: number }) => {
      const waitSec = opts?.wait;
      const timeoutMs =
        opts?.timeoutMs ??
        (waitSec !== undefined ? Math.max(this.http.timeoutMs, (waitSec + 10) * 1000) : undefined);
      return this.http.requestJson<GenerationGetResponse>(
        "GET",
        `/v1/generations/${encodeURIComponent(id)}`,
        {
          ...(waitSec !== undefined ? { query: { wait: waitSec } } : {}),
          options: { ...opts, ...(timeoutMs !== undefined ? { timeoutMs } : {}) },
        },
      );
    };

    const waitGeneration = async (
      id: string,
      opts: GenerationWaitOptions = {},
    ): Promise<Generation> => {
      const waitSeconds = Math.max(1, Math.min(60, Math.floor(opts.waitSeconds ?? DEFAULT_LONG_POLL_SECONDS)));
      const pollIntervalMs = Math.max(0, opts.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
      const timeoutMs = opts.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
      const throwOnFailure = opts.throwOnFailure ?? true;
      const deadline = Date.now() + timeoutMs;

      while (true) {
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) {
          throw new ZaoTimeoutError(`Timed out waiting for generation ${id} after ${timeoutMs}ms`, timeoutMs);
        }
        const effectiveWait = Math.max(1, Math.min(waitSeconds, Math.ceil(remainingMs / 1000)));
        const { data: gen } = await getGeneration(id, {
          wait: effectiveWait,
          signal: opts.signal,
        });
        opts.onUpdate?.(gen);

        if (isTerminalStatus(gen.status)) {
          if (gen.status === "failed" && throwOnFailure) {
            throw new ZaoApiError({
              status: 500,
              message: gen.error?.message || `Generation ${id} failed`,
              code: gen.error?.code || "generation_failed",
              type: "server_error",
              body: gen,
            });
          }
          return gen;
        }

        const nextRemaining = deadline - Date.now();
        if (nextRemaining <= 0) {
          throw new ZaoTimeoutError(`Timed out waiting for generation ${id} after ${timeoutMs}ms`, timeoutMs);
        }
        await sleep(Math.min(pollIntervalMs, nextRemaining), opts.signal);
      }
    };

    this.generations = {
      create: (body, reqOpts) =>
        this.http.requestJson<GenerationCreateResponse>("POST", "/v1/generations", {
          body,
          options: reqOpts,
        }),
      list: (query, reqOpts) =>
        this.http.requestJson<GenerationListResponse>("GET", "/v1/generations", {
          query: query as Record<string, string | number | boolean | undefined>,
          options: reqOpts,
        }),
      quote: (body, reqOpts) =>
        this.http.requestJson<GenerationQuoteResponse>("POST", "/v1/generations/quote", {
          body,
          options: reqOpts,
        }),
      get: getGeneration,
      wait: waitGeneration,
      run: async (body, opts) => {
        const created = await this.generations.create(body, opts);
        return waitGeneration(created.data.id, opts);
      },
      download: (id, opts) =>
        this.http.requestBinary("GET", `/v1/generations/${encodeURIComponent(id)}/content`, {
          ...(opts?.index !== undefined ? { query: { index: opts.index } } : {}),
          options: opts,
        }),
    };

    this.models = {
      list: (query, reqOpts) =>
        this.http.requestJson<ModelsListResponse>("GET", "/v1/models", {
          query: query as Record<string, string | undefined>,
          options: reqOpts,
        }),
      get: (id, reqOpts) =>
        this.http.requestJson<ModelGetResponse>("GET", `/v1/models/${encodeModelPath(id)}`, {
          options: reqOpts,
        }),
    };

    this.voices = {
      list: (query, reqOpts) =>
        this.http.requestJson<VoiceListResponse>("GET", "/v1/voices", {
          query: query as Record<string, string | number | boolean | undefined>,
          options: reqOpts,
        }),
    };

    this.uploads = {
      createGrant: (body, reqOpts) =>
        this.http.requestJson<UploadGrantResponse>("POST", "/v1/uploads", {
          body,
          options: reqOpts,
        }),
      uploadBuffer: async (input, reqOpts) => {
        const bytes =
          input.data instanceof Blob
            ? new Uint8Array(await input.data.arrayBuffer())
            : input.data instanceof ArrayBuffer
              ? new Uint8Array(input.data)
              : input.data;
        const grant = await this.uploads.createGrant(
          { kind: input.kind, content_type: input.contentType, size: bytes.byteLength },
          reqOpts,
        );
        await this.http.putRaw(
          grant.upload_url,
          bytes,
          grant.headers || { "Content-Type": input.contentType },
          reqOpts,
        );
        return {
          id: grant.id,
          fileUrl: grant.file_url,
          expiresAt: grant.file_expires_at,
        };
      },
    };

    this.account = {
      get: (reqOpts) =>
        this.http.requestJson<AccountStatusResponse>("GET", "/v1/account", {
          options: reqOpts,
        }),
    };
  }
}
