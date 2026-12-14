import { ZaoApiError, ZaoTimeoutError } from "./errors.js";
import type { FetchLike, RequestOptions, ZaoClientOptions } from "./types.js";

const DEFAULT_BASE_URL = "https://zao.pics";
const DEFAULT_CLIENT_NAME = "@zao-pics/sdk";
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_RETRY_BASE_DELAY_MS = 300;
const MAX_RETRY_DELAY_MS = 30_000;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("Request aborted"));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(signal?.reason ?? new Error("Request aborted"));
    };
    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function parseRetryAfterSeconds(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (!trimmed) return undefined;
  const numeric = Number(trimmed);
  if (Number.isFinite(numeric) && numeric >= 0) {
    return numeric;
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, Math.ceil((dateMs - Date.now()) / 1000));
  }
  return undefined;
}

function mergeSignals(timeoutMs: number, externalSignal?: AbortSignal): {
  signal: AbortSignal;
  cleanup: () => void;
  didTimeout: () => boolean;
} {
  const controller = new AbortController();
  let timedOut = false;
  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort(new ZaoTimeoutError(`Request timed out after ${timeoutMs}ms`, timeoutMs));
        }, timeoutMs)
      : null;

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason ?? new Error("Request aborted"));
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      if (timer !== null) clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    },
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class HttpTransport {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly clientName: string;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly retryBaseDelayMs: number;
  readonly fetchImpl: FetchLike;
  readonly defaultHeaders: Record<string, string>;

  constructor(options: ZaoClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.apiKey = (options.apiKey ?? "").trim();
    this.clientName = (options.clientName ?? DEFAULT_CLIENT_NAME).trim() || DEFAULT_CLIENT_NAME;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxRetries = Math.max(0, options.maxRetries ?? DEFAULT_MAX_RETRIES);
    this.retryBaseDelayMs = Math.max(0, options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS);
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.defaultHeaders = { ...(options.headers ?? {}) };
  }

  buildUrl(path: string, query?: Record<string, string | number | boolean | undefined | null>): string {
    const cleanPath = path.startsWith("/") ? path : `/${path}`;
    const url = new URL(`${this.baseUrl}${cleanPath}`);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null && v !== "") {
          url.searchParams.set(k, String(v));
        }
      }
    }
    return url.toString();
  }

  private buildHeaders(options?: RequestOptions, hasBody = false): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      "X-Client": this.clientName,
      ...this.defaultHeaders,
      ...(options?.headers ?? {}),
    };
    if (this.apiKey && !headers.Authorization && !headers.authorization) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }
    if (hasBody && !headers["Content-Type"] && !headers["content-type"]) {
      headers["Content-Type"] = "application/json";
    }
    if (options?.idempotencyKey) {
      headers["Idempotency-Key"] = options.idempotencyKey;
    }
    return headers;
  }

  private computeRetryDelayMs(attempt: number, retryAfterSec?: number): number {
    if (retryAfterSec !== undefined) {
      return Math.min(MAX_RETRY_DELAY_MS, Math.max(0, retryAfterSec * 1000));
    }
    const exp = this.retryBaseDelayMs * Math.pow(2, attempt);
    const jitter = Math.floor(Math.random() * Math.min(100, this.retryBaseDelayMs + 1));
    return Math.min(MAX_RETRY_DELAY_MS, exp + jitter);
  }

  private canRetryStatus(method: string, status: number, hasIdempotencyKey: boolean): boolean {
    if (status === 429) return true;
    if (status === 500 || status === 502 || status === 503 || status === 504) {
      return method === "GET" || hasIdempotencyKey;
    }
    return false;
  }

  async requestJson<T>(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    args: {
      query?: Record<string, string | number | boolean | undefined | null>;
      body?: object;
      options?: RequestOptions;
    } = {},
  ): Promise<T> {
    const options = args.options;
    const url = this.buildUrl(path, args.query);
    const maxRetries = Math.max(0, options?.maxRetries ?? this.maxRetries);
    const timeoutMs = options?.timeoutMs ?? this.timeoutMs;
    const hasIdempotencyKey = Boolean(options?.idempotencyKey);

    const encodedBody = args.body !== undefined ? JSON.stringify(args.body) : undefined;
    const headers = this.buildHeaders(options, encodedBody !== undefined);

    for (let attempt = 0; ; attempt++) {
      const { signal, cleanup, didTimeout } = mergeSignals(timeoutMs, options?.signal);
      let resp: Response;
      try {
        resp = await this.fetchImpl(url, {
          method,
          headers,
          ...(encodedBody !== undefined ? { body: encodedBody } : {}),
          signal,
        });
      } catch (err) {
        cleanup();
        if (didTimeout()) {
          throw new ZaoTimeoutError(`Request to ${path} timed out after ${timeoutMs}ms`, timeoutMs);
        }
        if (options?.signal?.aborted) {
          throw err;
        }
        const canRetryNetwork = (method === "GET" || hasIdempotencyKey) && attempt < maxRetries;
        if (!canRetryNetwork) {
          throw err;
        }
        await sleep(this.computeRetryDelayMs(attempt), options?.signal);
        continue;
      }

      const rawText = await resp.text().catch(() => "");
      cleanup();

      let parsedBody: unknown = null;
      if (rawText) {
        try {
          parsedBody = JSON.parse(rawText);
        } catch {
          parsedBody = rawText;
        }
      }

      if (resp.ok) {
        return parsedBody as T;
      }

      const retryAfterSec = parseRetryAfterSeconds(resp.headers.get("retry-after"));
      const requestId = resp.headers.get("x-request-id");
      const errObj =
        isPlainRecord(parsedBody) && isPlainRecord(parsedBody.error) ? parsedBody.error : null;

      const apiError = new ZaoApiError({
        status: resp.status,
        message:
          (typeof errObj?.message === "string" && errObj.message) ||
          (typeof parsedBody === "string" && parsedBody.slice(0, 200)) ||
          `Zao API request failed with HTTP ${resp.status}`,
        code: typeof errObj?.code === "string" ? errObj.code : `http_${resp.status}`,
        type: typeof errObj?.type === "string" ? errObj.type : "api_error",
        param: typeof errObj?.param === "string" ? errObj.param : null,
        retryAfterSec,
        requestId,
        body: parsedBody,
      });

      if (attempt < maxRetries && this.canRetryStatus(method, resp.status, hasIdempotencyKey)) {
        await sleep(this.computeRetryDelayMs(attempt, retryAfterSec), options?.signal);
        continue;
      }

      throw apiError;
    }
  }

  async requestBinary(
    method: "GET",
    path: string,
    args: {
      query?: Record<string, string | number | boolean | undefined | null>;
      options?: RequestOptions;
    } = {},
  ): Promise<Uint8Array> {
    const options = args.options;
    const url = this.buildUrl(path, args.query);
    const timeoutMs = options?.timeoutMs ?? this.timeoutMs;
    const headers = this.buildHeaders(options, false);
    headers.Accept = "*/*";
    const { signal, cleanup, didTimeout } = mergeSignals(timeoutMs, options?.signal);
    try {
      const resp = await this.fetchImpl(url, { method, headers, signal });
      if (!resp.ok) {
        const text = await resp.text().catch(() => "");
        let parsedBody: unknown = text;
        try {
          parsedBody = JSON.parse(text);
        } catch {
          // Keep text
        }
        const errObj =
          isPlainRecord(parsedBody) && isPlainRecord(parsedBody.error) ? parsedBody.error : null;
        throw new ZaoApiError({
          status: resp.status,
          message:
            (typeof errObj?.message === "string" && errObj.message) ||
            `Zao API download failed with HTTP ${resp.status}`,
          code: typeof errObj?.code === "string" ? errObj.code : `http_${resp.status}`,
          type: typeof errObj?.type === "string" ? errObj.type : "api_error",
          requestId: resp.headers.get("x-request-id"),
          body: parsedBody,
        });
      }
      return new Uint8Array(await resp.arrayBuffer());
    } catch (err) {
      if (didTimeout()) {
        throw new ZaoTimeoutError(`Download from ${path} timed out after ${timeoutMs}ms`, timeoutMs);
      }
      throw err;
    } finally {
      cleanup();
    }
  }

  async putRaw(
    url: string,
    data: Uint8Array | ArrayBuffer,
    headers: Record<string, string>,
    options?: RequestOptions,
  ): Promise<void> {
    const timeoutMs = options?.timeoutMs ?? this.timeoutMs;
    const { signal, cleanup, didTimeout } = mergeSignals(timeoutMs, options?.signal);
    const bodyBytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    try {
      const resp = await this.fetchImpl(url, {
        method: "PUT",
        headers,
        body: bodyBytes as BodyInit,
        signal,
      });
      if (!resp.ok) {
        throw new ZaoApiError({
          status: resp.status,
          message: `Upload PUT failed with HTTP ${resp.status}`,
          code: "upload_put_failed",
          type: "api_error",
        });
      }
    } catch (err) {
      if (didTimeout()) {
        throw new ZaoTimeoutError(`Upload PUT timed out after ${timeoutMs}ms`, timeoutMs);
      }
      throw err;
    } finally {
      cleanup();
    }
  }
}
