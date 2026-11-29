/**
 * Pluggable inference adapter contract for Lantern.
 *
 * Right now (model-less offline phase), NoModelAdapter is active and AppLogic
 * routes queries deterministically via OfflineCardStore.
 * When your ML partner finishes the Distil Labs GGUF adapter, drop in a
 * LlamaRnModelAdapter implementing this exact interface — zero UI changes needed.
 */

import { LANTERN_ROUTER_SYSTEM_PROMPT } from "./systemPrompt";

export interface ModelAdapter {
  readonly name: string;
  readonly adapterVersion: number;
  isReady(): boolean;
  /**
   * Returns raw text from the on-device LLM. Expected to be strict JSON:
   *   {"card_ids": ["<canonical-card-id>", ...]}
   */
  predictRawJson(userMessage: string): Promise<string>;
}

/**
 * Default adapter while running the offline app without an LLM loaded.
 */
export class NoModelAdapter implements ModelAdapter {
  readonly name = "offline-no-model";
  readonly adapterVersion = 0;

  isReady(): boolean {
    return false;
  }

  async predictRawJson(): Promise<string> {
    return "";
  }
}

/**
 * Deterministic mock adapter for testing valid JSON routing AND invalid JSON fallback.
 */
export class MockJsonModelAdapter implements ModelAdapter {
  readonly name: string;
  readonly adapterVersion: number;
  private responder: (userMessage: string) => string;

  constructor(
    responder: (userMessage: string) => string,
    name = "mock-json-model",
    adapterVersion = 1
  ) {
    this.responder = responder;
    this.name = name;
    this.adapterVersion = adapterVersion;
  }

  isReady(): boolean {
    return true;
  }

  async predictRawJson(userMessage: string): Promise<string> {
    return this.responder(userMessage);
  }
}

export interface LocalLlamaHttpOptions {
  baseUrl: string;
  name?: string;
  adapterVersion?: number;
  systemPrompt?: string;
  timeoutMs?: number;
}

function isAllowedLocalLlmUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.username || parsed.password) return false;
    if (parsed.protocol === "https:") return true;
    if (parsed.protocol === "http:") {
      const host = parsed.hostname.toLowerCase();
      return (
        host === "localhost" ||
        host === "127.0.0.1" ||
        host === "10.0.2.2" ||
        host === "[::1]" ||
        host === "::1"
      );
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Local OpenAI-compatible adapter for llama.cpp's `llama-server` running
 * `SmolLM2-135M-Instruct-Q4_K_M.gguf` + `--lora adapter-v1.gguf` 100% offline.
 */
export class LocalLlamaHttpModelAdapter implements ModelAdapter {
  readonly name: string;
  readonly adapterVersion: number;
  private readonly baseUrl: string;
  private readonly systemPrompt: string;
  private readonly timeoutMs: number;

  constructor(options: LocalLlamaHttpOptions) {
    const normalized = options.baseUrl.trim().replace(/\/+$/, "");
    this.baseUrl = isAllowedLocalLlmUrl(normalized) ? normalized : "";
    this.name = options.name ?? "SmolLM2-135M + Distil LoRA";
    this.adapterVersion = options.adapterVersion ?? 1;
    this.systemPrompt = options.systemPrompt ?? LANTERN_ROUTER_SYSTEM_PROMPT;
    this.timeoutMs = options.timeoutMs ?? 15000;
  }

  isReady(): boolean {
    return this.baseUrl.length > 0;
  }

  async predictRawJson(userMessage: string): Promise<string> {
    const controller =
      typeof AbortController !== "undefined" ? new AbortController() : undefined;
    const timer = setTimeout(() => controller?.abort(), this.timeoutMs);

    try {
      const res = await fetch(`${this.baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "smollm2-135m-lora",
          temperature: 0,
          max_tokens: 96,
          messages: [
            { role: "system", content: this.systemPrompt },
            { role: "user", content: userMessage },
          ],
        }),
        signal: controller?.signal,
      });

      if (!res.ok) {
        throw new Error(`Local LLM HTTP ${res.status}`);
      }

      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      return data.choices?.[0]?.message?.content?.trim() ?? "";
    } finally {
      clearTimeout(timer);
    }
  }
}
