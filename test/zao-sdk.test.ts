import { describe, expect, it } from "vitest";
import {
  ZaoApiError,
  ZaoClient,
  ZaoTimeoutError,
  signWebhookPayload,
  verifyWebhookSignature,
} from "../src/index.js";

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("@zao-pics/sdk (unified /v1/generations gateway)", () => {
  it("sends typed requests across generations, models, voices, uploads, and account", async () => {
    const calls: Array<{ method: string; url: string; headers: Record<string, string>; body: unknown }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      const rawBody = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body ?? null;
      calls.push({ method, url, headers, body: rawBody });

      if (url.endsWith("/v1/models")) {
        return jsonResponse({ object: "list", data: [{ id: "m1", kind: "image" }, { id: "zao/cutout", kind: "tool" }] });
      }
      if (url.endsWith("/v1/models/zao/cutout")) {
        return jsonResponse({ data: { id: "zao/cutout", kind: "tool", input_schema: { type: "object" } } });
      }
      if (url.endsWith("/v1/account")) {
        return jsonResponse({
          object: "account",
          credits: { unlimited: false, available: 420, next_expiry: 1_800_000_000 },
          credential: {
            id: "key_1",
            name: "MyApp",
            kind: "app",
            scopes: ["image", "video", "audio"],
            monthly_cap: 500,
            period_used: 80,
            period_remaining: 420,
          },
          limits: { max_concurrent_tasks: 5, running_tasks: 1 },
        });
      }
      if (url.endsWith("/v1/generations/quote")) {
        return jsonResponse({ data: { model: "seedance-2.5", model_name: "Seedance 2.5", kind: "video", credits: 40, valid: true } });
      }
      if (url.endsWith("/v1/uploads")) {
        return jsonResponse({
          id: "up_1",
          kind: "image",
          upload_url: "https://storage.example.com/put/1",
          method: "PUT",
          headers: { "Content-Type": "image/png" },
          file_url: "https://cdn.example.com/1.png",
          expires_in: 900,
          file_expires_at: 1_800_000_000,
          max_size: 10_000_000,
        });
      }
      if (url === "https://storage.example.com/put/1") return new Response(null, { status: 200 });
      if (url.endsWith("/v1/generations") && method === "POST") {
        return jsonResponse(
          {
            data: {
              id: "gen_1",
              object: "generation",
              model: (rawBody as { model: string }).model,
              kind: "image",
              status: "queued",
              created_at: 1,
              finished_at: null,
              cost: { credits: 10, refunded: 0 },
              output: null,
              error: null,
            },
          },
          202,
        );
      }
      if (url.includes("/v1/generations?") || (url.endsWith("/v1/generations") && method === "GET")) {
        return jsonResponse({ data: [{ id: "gen_1", object: "generation", status: "succeeded" }], has_more: false, next_cursor: null });
      }
      if (url.includes("/v1/generations/gen_1/content")) {
        return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { "Content-Type": "image/png" } });
      }
      if (url.includes("/v1/generations/gen_1")) {
        return jsonResponse({
          data: {
            id: "gen_1",
            object: "generation",
            model: "m1",
            kind: "image",
            status: "succeeded",
            created_at: 1,
            finished_at: 2,
            cost: { credits: 10, refunded: 0 },
            output: { items: [{ kind: "image", url: "https://cdn.example.com/out.png", content_type: "image/png", expires_at: null }] },
            error: null,
          },
        });
      }
      if (url.includes("/v1/voices")) {
        return jsonResponse({
          object: "list",
          data: [{ id: "v_zh_1", name: "Xiao" }],
          pagination: { page: 1, page_size: 10, total: 1, has_more: false },
        });
      }

      return jsonResponse({ error: { message: "not found", code: "not_found" } }, 404);
    };

    const client = new ZaoClient({
      apiKey: "sk-zao-test",
      baseUrl: "https://zao.example.com/",
      clientName: "MyApp/1.0",
      fetch: mockFetch,
    });

    expect((await client.models.list()).data).toHaveLength(2);
    expect((await client.models.get("zao/cutout")).data.id).toBe("zao/cutout");
    const account = await client.account.get();
    expect(account.credits.unlimited).toBe(false);
    expect(account.credits.available).toBe(420);
    expect(account.credential.monthly_cap).toBe(500);
    expect(account.credential.period_remaining).toBe(420);
    expect(account.limits.max_concurrent_tasks).toBe(5);
    expect((await client.generations.quote({ model: "seedance-2.5", input: { duration: 5 } })).data.credits).toBe(40);

    const uploaded = await client.uploads.uploadBuffer({
      kind: "image",
      contentType: "image/png",
      data: new Uint8Array([1, 2, 3]),
    });
    expect(uploaded.fileUrl).toBe("https://cdn.example.com/1.png");

    const created = await client.generations.create(
      {
        model: "m1",
        input: { prompt: "ceramic vase", aspect_ratio: "16:9" },
        max_credits: 20,
        webhook_url: "https://hook.example.com/cb",
      },
      { idempotencyKey: "idem-gen-1" },
    );
    expect(created.data.id).toBe("gen_1");
    expect(created.data.status).toBe("queued");

    const done = await client.generations.wait("gen_1", { waitSeconds: 10 });
    expect(done.status).toBe("succeeded");
    expect(done.output?.items[0]?.url).toBe("https://cdn.example.com/out.png");

    const bytes = await client.generations.download("gen_1");
    expect(Array.from(bytes)).toEqual([1, 2, 3, 4]);

    const list = await client.generations.list({ kind: "image", limit: 10 });
    expect(list.data).toHaveLength(1);

    const voices = await client.voices.list({ language: "zh", favorites_only: true, page_size: 10 });
    expect(voices.data[0].id).toBe("v_zh_1");

    const genCall = calls.find((c) => c.url.endsWith("/v1/generations") && c.method === "POST");
    expect(genCall?.headers.authorization).toBe("Bearer sk-zao-test");
    expect(genCall?.headers["x-client"]).toBe("MyApp/1.0");
    expect(genCall?.headers["idempotency-key"]).toBe("idem-gen-1");
    expect(genCall?.body).toMatchObject({
      model: "m1",
      max_credits: 20,
      webhook_url: "https://hook.example.com/cb",
    });
  });

  it("retries safely on 429 / idempotent 5xx without retrying non-idempotent POST", async () => {
    let rateAttempts = 0;
    const client = new ZaoClient({
      apiKey: "sk-test",
      baseUrl: "https://zao.example.com",
      retryBaseDelayMs: 1,
      maxRetries: 2,
      fetch: async () => {
        rateAttempts += 1;
        if (rateAttempts === 1) {
          return jsonResponse(
            { error: { message: "slow down", code: "rate_limit_exceeded", type: "rate_limit_error" } },
            429,
            { "Retry-After": "0", "X-Request-Id": "req_429" },
          );
        }
        return jsonResponse({ object: "list", data: [] });
      },
    });
    expect((await client.models.list()).data).toEqual([]);
    expect(rateAttempts).toBe(2);

    let postAttempts = 0;
    const noRetryClient = new ZaoClient({
      apiKey: "sk-test",
      baseUrl: "https://zao.example.com",
      retryBaseDelayMs: 1,
      maxRetries: 2,
      fetch: async () => {
        postAttempts += 1;
        return jsonResponse(
          { error: { message: "boom", code: "server_error", type: "server_error" } },
          500,
          { "X-Request-Id": "req_500" },
        );
      },
    });
    await expect(
      noRetryClient.generations.create({ model: "m1", input: { prompt: "fox" } }),
    ).rejects.toMatchObject({
      name: "ZaoApiError",
      status: 500,
      code: "server_error",
      requestId: "req_500",
    });
    expect(postAttempts).toBe(1);

    let idemAttempts = 0;
    const idemClient = new ZaoClient({
      apiKey: "sk-test",
      baseUrl: "https://zao.example.com",
      retryBaseDelayMs: 1,
      maxRetries: 2,
      fetch: async () => {
        idemAttempts += 1;
        if (idemAttempts < 2) {
          return jsonResponse({ error: { message: "502", code: "bad_gateway" } }, 502);
        }
        return jsonResponse({ data: { id: "gen_ok", object: "generation", status: "queued" } }, 202);
      },
    });
    const ok = await idemClient.generations.create(
      { model: "m1", input: { prompt: "fox" } },
      { idempotencyKey: "safe-key-1" },
    );
    expect(ok.data.id).toBe("gen_ok");
    expect(idemAttempts).toBe(2);
  });

  it("handles generations.wait() failures and timeouts cleanly", async () => {
    const client = new ZaoClient({
      apiKey: "sk-test",
      baseUrl: "https://zao.example.com",
      fetch: async (input) => {
        const url = String(input);
        if (url.includes("/v1/generations/fail_1")) {
          return jsonResponse({
            data: {
              id: "fail_1",
              object: "generation",
              status: "failed",
              error: { code: "generation_failed", message: "safety block" },
            },
          });
        }
        return jsonResponse({
          data: { id: "slow_1", object: "generation", status: "running" },
        });
      },
    });

    await expect(
      client.generations.wait("fail_1", { pollIntervalMs: 10, throwOnFailure: true }),
    ).rejects.toBeInstanceOf(ZaoApiError);

    await expect(
      client.generations.wait("slow_1", { pollIntervalMs: 15, timeoutMs: 40 }),
    ).rejects.toBeInstanceOf(ZaoTimeoutError);
  });

  it("verifies HMAC-SHA256 generation webhook signatures", async () => {
    const secret = "whsec_test_super_secret_key_12345";
    const payload = JSON.stringify({ event: "generation.succeeded", data: { id: "gen_123", status: "succeeded" } });
    const nowSec = 1_700_000_500;

    const { signature } = await signWebhookPayload(payload, secret, nowSec);
    expect(signature).toMatch(/^t=1700000500,v1=[0-9a-f]{64}$/);
    expect(await verifyWebhookSignature(payload, signature, secret, 300, { nowSec: nowSec + 120 })).toBe(true);
    expect(await verifyWebhookSignature(`${payload} `, signature, secret, 300, { nowSec })).toBe(false);
  });
});
