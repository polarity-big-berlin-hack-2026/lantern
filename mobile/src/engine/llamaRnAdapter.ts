/**
 * On-Device Native `llama.rn` ModelAdapter for Android & iOS.
 *
 * Runs `SmolLM2-135M-Instruct-Q4_K_M.gguf` + hot-swappable Distil Labs LoRA
 * (`adapter-vN.gguf`) 100% locally via `llama.cpp` native C++ bindings — works
 * in Airplane Mode with zero network calls.
 *
 * Safe in Expo Go and Web: lazy-loads `llama.rn` at runtime and reports
 * unavailability cleanly without crashing so the app falls back to offline search.
 */

import { Platform } from "react-native";
import type { ModelAdapter } from "./modelAdapter";
import { LANTERN_ROUTER_SYSTEM_PROMPT } from "./systemPrompt";

type LlamaRnModule = typeof import("llama.rn");
type LlamaContextInstance = import("llama.rn").LlamaContext;

export interface LlamaRnLoadParams {
  baseModelPath: string;
  adapterPath: string;
  adapterVersion: number;
  systemPrompt?: string;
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

/**
 * Verifies whether native C++ `llama.rn` JSI bindings are compiled into the app
 * (true in EAS Android/iOS APK & Expo Dev Builds; false in Expo Go / Web).
 * Call before downloading the ~105 MB GGUF weights so Expo Go never wastes storage.
 */
export async function checkLlamaRnAvailable(): Promise<boolean> {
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
}

export class LlamaRnModelAdapter implements ModelAdapter {
  private _name = "SmolLM2-135M + Distil LoRA";
  private _adapterVersion = 0;
  private _baseModelPath = "";
  private _adapterPath = "";
  private _systemPrompt = LANTERN_ROUTER_SYSTEM_PROMPT;
  private context: LlamaContextInstance | null = null;
  private inferenceQueue: Promise<unknown> = Promise.resolve();

  get name(): string {
    return this._name;
  }

  get adapterVersion(): number {
    return this._adapterVersion;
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
   * Loads the base GGUF + LoRA adapter into native `llama.cpp`, or hot-swaps
   * the LoRA adapter in-place if the same base GGUF is already loaded.
   */
  async load(params: LlamaRnLoadParams): Promise<LlamaRnLoadResult> {
    const llama = loadLlamaRnModule();
    if (!llama) {
      return {
        ok: false,
        unavailableNativeBinary: true,
        error: "Native llama.rn module requires an Android/iOS dev build or APK.",
      };
    }

    const nextName = params.name || "SmolLM2-135M + Distil LoRA";
    const nextPrompt = params.systemPrompt || LANTERN_ROUTER_SYSTEM_PROMPT;

    // Hot-swap path: base GGUF already loaded, swap LoRA adapter without reloading ~105 MB weights
    if (this.context && this._baseModelPath === params.baseModelPath) {
      if (
        this._adapterPath === params.adapterPath &&
        this._adapterVersion === params.adapterVersion
      ) {
        this._systemPrompt = nextPrompt;
        this._name = nextName;
        return { ok: true };
      }
      try {
        await this.context.applyLoraAdapters([
          { path: params.adapterPath, scaled: 1.0 },
        ]);
        this._adapterPath = params.adapterPath;
        this._adapterVersion = params.adapterVersion;
        this._systemPrompt = nextPrompt;
        this._name = nextName;
        return { ok: true };
      } catch {
        // Fall back to full re-init if hot-swap fails
        await this.release();
      }
    } else if (this.context) {
      await this.release();
    }

    try {
      const ctx = await llama.initLlama({
        model: params.baseModelPath,
        n_ctx: 2048,
        n_gpu_layers: 0,
        use_mmap: true,
        lora: params.adapterPath,
        lora_scaled: 1.0,
      });

      this.context = ctx;
      this._baseModelPath = params.baseModelPath;
      this._adapterPath = params.adapterPath;
      this._adapterVersion = params.adapterVersion;
      this._systemPrompt = nextPrompt;
      this._name = nextName;
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isExpoGoMissing =
        /RNLlama|TurboModule|JSI|native module|cannot find|not linked/i.test(msg);
      return {
        ok: false,
        unavailableNativeBinary: isExpoGoMissing,
        error: msg,
      };
    }
  }

  async predictRawJson(userMessage: string): Promise<string> {
    const run = async (): Promise<string> => {
      const ctx = this.context;
      if (!ctx) {
        throw new Error("Native LlamaContext is not loaded.");
      }

      try {
        await ctx.clearCache(false);
      } catch {
        // Continue even if cache clear is a no-op
      }

      const result = await ctx.completion({
        messages: [
          { role: "system", content: this._systemPrompt },
          { role: "user", content: userMessage },
        ],
        temperature: 0,
        n_predict: 96,
        force_pure_content: true,
        stop: ["<|im_end|>", "<|endoftext|>"],
      });

      return (result.content || result.text || "").trim();
    };

    const next = this.inferenceQueue.then(run, run);
    this.inferenceQueue = next.catch(() => {});
    return next;
  }

  async release(): Promise<void> {
    const ctx = this.context;
    this.context = null;
    this._baseModelPath = "";
    this._adapterPath = "";
    this._adapterVersion = 0;
    if (ctx) {
      try {
        await ctx.release();
      } catch {
        // Ignore native cleanup errors
      }
    }
  }
}
