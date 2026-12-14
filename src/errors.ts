export interface ZaoApiErrorInit {
  status: number;
  message: string;
  code?: string;
  type?: string;
  param?: string | null;
  retryAfterSec?: number;
  requestId?: string | null;
  body?: unknown;
}

export class ZaoApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly type: string;
  readonly param: string | null;
  readonly retryAfterSec?: number;
  readonly requestId: string | null;
  readonly body?: unknown;

  constructor(init: ZaoApiErrorInit) {
    super(init.message);
    this.name = "ZaoApiError";
    this.status = init.status;
    this.code = init.code ?? "api_error";
    this.type = init.type ?? "api_error";
    this.param = init.param ?? null;
    this.retryAfterSec = init.retryAfterSec;
    this.requestId = init.requestId ?? null;
    this.body = init.body;
  }

  get isRetryable(): boolean {
    return this.status === 429 || this.status === 500 || this.status === 502 || this.status === 503 || this.status === 504;
  }
}

export class ZaoTimeoutError extends Error {
  readonly taskId?: string;
  readonly timeoutMs: number;

  constructor(message: string, timeoutMs: number, taskId?: string) {
    super(message);
    this.name = "ZaoTimeoutError";
    this.timeoutMs = timeoutMs;
    this.taskId = taskId;
  }
}
