# `@zao-pics/sdk`

Zero-dependency TypeScript / JavaScript SDK for the **Zao (造像) `/v1/generations` Unified Multimodal Gateway** — image generation & editing, video generation (T2V / I2V / R2V), audio (TTS / SFX / Music), built-in deterministic media tools (`zao/cutout`, `zao/upscale`, `zao/concat`, `zao/render-overlay`, `zao/smart-crop`, `zao/media-inspect`), presigned uploads, and HMAC webhook verification.

[Website](https://zao.pics) · [API Docs](https://zao.pics/docs) · [OpenAPI Spec](https://zao.pics/openapi.json)

## Installation

```bash
npm install @zao-pics/sdk
```

Requires Node.js >= 18 (or any runtime with standard `fetch` and Web Crypto).

## Quick Start

```ts
import { randomUUID } from "node:crypto";
import { ZaoClient } from "@zao-pics/sdk";

const zao = new ZaoClient({
  apiKey: process.env.ZAO_API_KEY!,
});

// 1. Free dry-run quote
const { data: quote } = await zao.generations.quote({
  model: "seedance-2.5",
  input: {
    prompt: "A slow push-in on a ceramic vase in soft morning light",
    resolution: "720p",
    duration: 5,
  },
});
console.log("Estimated credits:", quote.credits);

// 2. Submit + long-poll until complete (with budget cap & idempotency)
const result = await zao.generations.run(
  {
    model: "seedance-2.5",
    input: {
      prompt: "A slow push-in on a ceramic vase in soft morning light",
      resolution: "720p",
      duration: 5,
    },
    max_credits: quote.credits,
  },
  { idempotencyKey: randomUUID() },
);

console.log(result.output?.items[0]?.url);
```

## Tools as Models

Built-in deterministic media tools run through the exact same `POST /v1/generations` lifecycle:

```ts
const cropped = await zao.generations.run({
  model: "zao/smart-crop",
  input: {
    generation_id: hero.id,
    aspect_ratios: ["16:9", "9:16", "1:1"],
  },
});
```

## Webhook Verification

```ts
import { verifyWebhookSignature } from "@zao-pics/sdk";

const valid = await verifyWebhookSignature(
  rawBody,
  req.headers["x-zao-signature"] ?? "",
  process.env.ZAO_WEBHOOK_SECRET!,
);
```

## Development

```bash
npm install
npm run typecheck
npm run build
npm test
```

## License

[Apache-2.0](./LICENSE)
