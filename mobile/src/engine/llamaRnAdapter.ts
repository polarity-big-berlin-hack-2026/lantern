/**
 * On-Device Native `llama.rn` ModelAdapter for Android & iOS.
 *
 * Runs `SmolLM2-135M-Instruct-Q4_K_M.gguf` + hot-swappable Distil Labs LoRA
 * (`adapter-vN.gguf`) 100% locally via `llama.cpp` native C++ bindings — works
 * in Airplane Mode with zero network calls.
 *
 * Hardened for Android emergency triage:
 * - Singleton memoized JSI availability check (no `installJsi()` race)
 * - Strict GBNF grammar constraining output to valid catalog card IDs
 * - Serialized queue across `load()`, `predictRawJson()`, and `release()`
 * - Persistent system-prompt KV cache reuse with one-shot warmup & LoRA
 *   hot-swap invalidation
 * - Safe in Expo Go and Web: lazy-loads `llama.rn` at runtime and reports
 *   unavailability cleanly without crashing.
 */

import { Platform } from "react-native";
import type { ModelAdapter } from "./modelAdapter";
import {
  buildLanternRouterGbnf,
  resolveSafeSystemPrompt,
  stripFileUriScheme,
} from "./routerGrammar";
import {
  CANONICAL_CARD_IDS,
  LANTERN_ROUTER_SYSTEM_PROMPT,
} from "./systemPrompt";

type LlamaRnModule = typeof import("llama.rn");
type LlamaContextInstance = import("llama.rn").LlamaContext;

const MAX_USER_MESSAGE_CHARS = 600;

export interface LlamaRnLoadParams {
  baseModelPath: string;
  adapterPath: string;
  adapterVersion: number;
  adapterSha256?: string;
  systemPrompt?: string;
  cardIds?: readonly string[];
  name?: string;
}

export interface LlamaRnLoadResult {
  ok: boolean;
  unavailableNativeBinary?: boolean;
  error?: string;
}

function loadLlamaRnModule(): LlamaRnModule | null {
  if (Platform.OS !== "android" && Platform.OS !== "ios") {
    return null;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require("llama.rn") as LlamaRnModule;
    if (mod && typeof mod.initLlama === "function") {
      return mod;
    }
    return null;
  } catch {
    return null;
  }
}

let availabilityPromise: Promise<boolean> | null = null;

/**
 * Verifies whether native C++ `llama.rn` JSI bindings are compiled into the app
 * (true in EAS Android/iOS APK & Expo Dev Builds; false in Expo Go / Web).
 * Memoized via a module-level singleton promise so concurrent boot and manual
 * sync checks never race `installJsi()`.
 */
export function checkLlamaRnAvailable(): Promise<boolean> {
  if (!availabilityPromise) {
    availabilityPromise = (async () => {
      const llama = loadLlamaRnModule();
      if (!llama) return false;
      try {
        if (typeof llama.installJsi === "function") {
          await llama.installJsi();
        }
        return true;
      } catch {
        return false;
      }
    })();
  }
  return availabilityPromise;
}

export class LlamaRnModelAdapter implements ModelAdapter {
  private _name = "SmolLM2-135M + Distil LoRA";
  private _adapterVersion = 0;
  private _adapterSha256 = "";
  private _baseModelPath = "";
  private _adapterPath = "";
  private _systemPrompt = LANTERN_ROUTER_SYSTEM_PROMPT;
  private _grammar = buildLanternRouterGbnf(CANONICAL_CARD_IDS);
  private context: LlamaContextInstance | null = null;
  private inferenceQueue: Promise<unknown> = Promise.resolve();

  get name(): string {
    return this._name;
  }

  get adapterVersion(): number {
    return this._adapterVersion;
  }

  get adapterSha256(): string {
    return this._adapterSha256;
  }

  get loadedBaseModelPath(): string {
    return this._baseModelPath;
  }

  get loadedAdapterPath(): string {
    return this._adapterPath;
  }

  isReady(): boolean {
    return this.context !== null;
  }

  /**
   * Rebuilds the constrained GBNF grammar whenever the local card catalog
   * changes via Knowledge Pack delta sync.
   */
  setAllowedCardIds(cardIds: readonly string[]): void {
    this._grammar = buildLanternRouterGbnf(cardIds);
  }

  private enqueue<T>(op: () => Promise<T>): Promise<T> {
    const next = this.inferenceQueue.then(op, op);
    this.inferenceQueue = next.catch(() => {});
    return next;
  }

  private async releaseUnlocked(): Promise<void> {
    const ctx = this.context;
    this.context = null;
    this._baseModelPath = "";
    this._adapterPath = "";
    this._adapterVersion = 0;
    this._adapterSha256 = "";
    if (ctx) {
      try {
        await ctx.release();
      } catch {
        // Ignore native cleanup errors
      }
    }
  }

  /**
   * Prefills the ~569-token system prompt into the KV cache with a non-fatal
   * 1-token warmup so even the first emergency query hits a warm KV prefix.
   */
  private async warmupSystemPromptPrefix(
    ctx: LlamaContextInstance
  ): Promise<void> {
    try {
      await ctx.completion({
        messages: [
          { role: "system", content: this._systemPrompt },
          { role: "user", content: "hi" },
        ],
        temperature: 0,
        n_predict: 1,
        force_pure_content: true,
        enable_thinking: false,
      });
    } catch {
      // Non-fatal: first live query will still prefill cleanly if warmup fails
    }
  }

  /**
   * Loads the base GGUF + LoRA adapter into native `llama.cpp`, or hot-swaps
   * the LoRA adapter in-place if the same base GGUF is already loaded.
   * Serialized through `inferenceQueue` so background syncs never collide with
   * live emergency inference.
   */
  async load(params: LlamaRnLoadParams): Promise<LlamaRnLoadResult> {
    return this.enqueue(async (): Promise<LlamaRnLoadResult> => {
      const llama = loadLlamaRnModule();
      if (!llama) {
        return {
          ok: false,
          unavailableNativeBinary: true,
          error:
            "Native llama.rn module requires an Android/iOS dev build or APK.",
        };
      }

      if (params.cardIds && params.cardIds.length > 0) {
        this._grammar = buildLanternRouterGbnf(params.cardIds);
      }

      const baseModelPath = stripFileUriScheme(params.baseModelPath);
      const adapterPath = stripFileUriScheme(params.adapterPath);
      const nextSha256 = (params.adapterSha256 ?? "").trim().toLowerCase();
      const nextName = params.name || "SmolLM2-135M + Distil LoRA";
      const nextPrompt = resolveSafeSystemPrompt(params.systemPrompt);

      // Hot-swap path: base GGUF already loaded, swap LoRA adapter without reloading ~105 MB weights
      if (this.context && this._baseModelPath === baseModelPath) {
        if (
          this._adapterPath === adapterPath &&
          this._adapterVersion === params.adapterVersion &&
          this._adapterSha256 === nextSha256
        ) {
          const promptChanged = this._systemPrompt !== nextPrompt;
          this._systemPrompt = nextPrompt;
          this._name = nextName;
          if (promptChanged) {
            try {
              await this.context.clearCache(false);
            } catch {
              // Non-fatal
            }
            await this.warmupSystemPromptPrefix(this.context);
          }
          return { ok: true };
        }
        try {
          await this.context.applyLoraAdapters([
            { path: adapterPath, scaled: 1.0 },
          ]);
          // Invalidate stale KV tensors computed under the previous LoRA weights
          await this.context.clearCache(false);
          this._adapterPath = adapterPath;
          this._adapterVersion = params.adapterVersion;
          this._adapterSha256 = nextSha256;
          this._systemPrompt = nextPrompt;
          this._name = nextName;
          await this.warmupSystemPromptPrefix(this.context);
          return { ok: true };
        } catch {
          // Fall back to full re-init if hot-swap fails
          await this.releaseUnlocked();
        }
      } else if (this.context) {
        await this.releaseUnlocked();
      }

      try {
        const ctx = await llama.initLlama({
          model: baseModelPath,
          lora: adapterPath,
          lora_scaled: 1.0,
          n_ctx: 1024,
          n_batch: 512,
          n_ubatch: 512,
          n_parallel: 1,
          n_threads: 4,
          n_gpu_layers: 0,
          no_gpu_devices: true,
          flash_attn_type: "off",
          use_mmap: true,
          use_mlock: false,
          ctx_shift: false,
        });

        this.context = ctx;
        this._baseModelPath = baseModelPath;
        this._adapterPath = adapterPath;
        this._adapterVersion = params.adapterVersion;
        this._adapterSha256 = nextSha256;
        this._systemPrompt = nextPrompt;
        this._name = nextName;

        await this.warmupSystemPromptPrefix(ctx);
        return { ok: true };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const isExpoGoMissing =
          /RNLlama|TurboModule|JSI|native module|cannot find|not linked/i.test(
            msg
          );
        return {
          ok: false,
          unavailableNativeBinary: isExpoGoMissing,
          error: msg,
        };
      }
    });
  }

  async predictRawJson(userMessage: string): Promise<string> {
    return this.enqueue(async (): Promise<string> => {
      const ctx = this.context;
      if (!ctx) {
        throw new Error("Native LlamaContext is not loaded.");
      }

      const trimmedMessage = userMessage
        .trim()
        .slice(0, MAX_USER_MESSAGE_CHARS);

      const result = await ctx.completion({
        messages: [
          { role: "system", content: this._systemPrompt },
          { role: "user", content: trimmedMessage },
        ],
        grammar: this._grammar,
        temperature: 0,
        top_k: 1,
        seed: 42,
        n_predict: 64,
        force_pure_content: true,
        enable_thinking: false,
        stop: ["<|im_end|>", "<|endoftext|>"],
      });

      if (result.interrupted) {
        throw new Error("Native inference was interrupted.");
      }

      return (result.content || result.text || "").trim();
    });
  }

  async release(): Promise<void> {
    return this.enqueue(() => this.releaseUnlocked());
  }
}
