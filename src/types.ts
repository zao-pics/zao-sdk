export type FetchLike = typeof fetch;

export interface ZaoClientOptions {
  apiKey?: string;
  baseUrl?: string;
  clientName?: string;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  fetch?: FetchLike;
  headers?: Record<string, string>;
}

export interface RequestOptions {
  idempotencyKey?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxRetries?: number;
  headers?: Record<string, string>;
}

export interface ApiErrorPayload {
  error?: {
    message?: string;
    type?: string;
    code?: string;
    param?: string | null;
  };
}

export type GenerationKind = "image" | "video" | "audio" | "tool";
export type GenerationStatus = "queued" | "running" | "succeeded" | "failed";

export interface GenerationOutputItem {
  kind: "image" | "video" | "audio";
  url: string;
  content_type: string;
  expires_at: number | null;
  width?: number;
  height?: number;
  duration?: number;
  aspect_ratio?: string;
  has_alpha?: boolean;
  cover_url?: string;
  transcript?: { srt_url: string | null; json_url: string | null };
  lyrics_url?: string;
}

export interface GenerationOutput {
  items: GenerationOutputItem[];
  result?: Record<string, unknown>;
}

export interface Generation {
  id: string;
  object: "generation";
  model: string;
  kind: GenerationKind;
  status: GenerationStatus;
  created_at: number;
  finished_at: number | null;
  cost: {
    credits: number;
    refunded: number;
  };
  output: GenerationOutput | null;
  error: { code: string; message: string } | null;
  metadata?: Record<string, unknown>;
}

export interface GenerationCreateRequest {
  model: string;
  input: Record<string, unknown>;
  webhook_url?: string;
  webhook_secret?: string;
  max_credits?: number;
}

export interface GenerationCreateResponse {
  data: Generation;
  webhook_secret?: string;
}

export interface GenerationGetResponse {
  data: Generation;
}

export interface GenerationListQuery {
  limit?: number;
  cursor?: string;
  kind?: GenerationKind;
  status?: GenerationStatus;
  model?: string;
}

export interface GenerationListResponse {
  data: Generation[];
  has_more: boolean;
  next_cursor: string | null;
}

export interface GenerationQuoteRequest {
  model: string;
  input: Record<string, unknown>;
}

export interface GenerationQuote {
  model: string;
  model_name: string;
  kind: GenerationKind;
  credits: number;
  valid: boolean;
  resolved_spec?: Record<string, unknown>;
  breakdown?: Record<string, number | string | null>;
  notes?: string[];
  account?: {
    unlimited: boolean;
    available_credits: number | null;
    monthly_cap: number | null;
    monthly_remaining: number | null;
    affordable: boolean;
    missing_scopes: string[];
  };
}

export interface GenerationQuoteResponse {
  data: GenerationQuote;
}

export interface GenerationWaitOptions {
  /** Per-request server long-poll duration in seconds (1..60, default 30). */
  waitSeconds?: number;
  /** Fallback delay between consecutive poll requests in ms (default 500). */
  pollIntervalMs?: number;
  /** Overall wait timeout in ms (default 900_000 = 15 min). */
  timeoutMs?: number;
  /** Throw ZaoApiError when the generation finishes with status "failed" (default true). */
  throwOnFailure?: boolean;
  signal?: AbortSignal;
  onUpdate?: (generation: Generation) => void;
}

export interface GatewayModel {
  id: string;
  object: "model";
  created: number;
  owned_by: "zao";
  kind: GenerationKind;
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  capabilities: Record<string, unknown>;
  pricing: Record<string, unknown>;
}

export interface ModelsListResponse {
  object: "list";
  data: GatewayModel[];
}

export interface ModelGetResponse {
  data: GatewayModel;
}

export type CredentialScope = "image" | "video" | "audio";

export interface AccountStatusResponse {
  object: "account";
  user?: {
    id: string;
    email: string;
  } | null;
  credits: {
    unlimited: boolean;
    available: number | null;
    next_expiry: number | null;
  };
  credential: {
    id: string;
    name: string;
    kind: "primary" | "app";
    scopes: CredentialScope[];
    monthly_cap: number | null;
    period_used: number;
    period_remaining: number | null;
  };
  limits: {
    max_concurrent_tasks: number;
    running_tasks: number;
  };
}

export interface UploadGrantRequest {
  kind: "image" | "video" | "audio";
  content_type: string;
  size: number;
}

export interface UploadGrantResponse {
  id: string;
  kind: "image" | "video" | "audio";
  upload_url: string;
  method: "PUT";
  headers: Record<string, string>;
  file_url: string;
  expires_in: number;
  file_expires_at: number;
  max_size: number;
}

export interface UploadBufferInput {
  kind: "image" | "video" | "audio";
  contentType: string;
  data: Uint8Array | ArrayBuffer | Blob;
}

export interface UploadBufferResult {
  id: string;
  fileUrl: string;
  expiresAt: number;
}

export interface VoiceItem {
  id: string;
  name: string;
  language?: string;
  gender?: string;
  category?: string;
  preview_url?: string;
  [key: string]: unknown;
}

export interface VoiceListQuery {
  search?: string;
  language?: string;
  gender?: string;
  category?: string;
  favorites_only?: boolean;
  page?: number;
  page_size?: number;
}

export interface VoiceListResponse {
  object: "list";
  data: VoiceItem[];
  pagination: {
    page: number;
    page_size: number;
    total: number;
    has_more: boolean;
  };
}

export interface GenerationWebhookEvent {
  id: string;
  event: "generation.succeeded" | "generation.failed" | "generation.canceled";
  created_at: number;
  data: Omit<Generation, "status"> & {
    status: "succeeded" | "failed" | "canceled";
  };
}
