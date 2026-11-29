/**
 * Expo Config Plugin: Compact Android APK optimizer for Lantern.
 *
 * Shrinks the Android APK from ~134 MB down to ~28-35 MB while keeping full
 * on-device SmolLM2-135M + Distil Labs LoRA (`llama.rn`) speed and offline
 * voice input (`expo-speech-recognition`):
 *
 * 1. Keeps only 2 `llama.rn` ARM64 native variants:
 *      - `librnllama.so` + `librnllama_jni.so` (universal ARM64 fallback, required by RNLlama.java)
 *      - `librnllama_v8_2_dotprod.so` + `librnllama_jni_v8_2_dotprod.so` (fast ARMv8.2 dotprod on modern Android phones)
 *    Excludes the 5 redundant CPU/OpenCL/Hexagon variants (-73.6 MB uncompressed) and
 *    disables `syncRNLlamaHtpAssets` (-4.9 MB unused Qualcomm Hexagon DSP assets).
 * 2. Enables `packaging.jniLibs.useLegacyPackaging = true` so remaining `.so` libraries
 *    (llama.rn + React Native + Hermes + SQLite) are DEFLATE-compressed inside the APK.
 * 3. Enables Android R8 code & resource shrinking (`enableProguardInReleaseBuilds` +
 *    `enableShrinkResourcesInReleaseBuilds`) with keep rules for `com.rnllama.**` and
 *    `expo.modules.speechrecognition.**`.
 */

const fs = require("fs");
const path = require("path");
const {
  withGradleProperties,
  withAppBuildGradle,
  withDangerousMod,
  createRunOncePlugin,
} = require("@expo/config-plugins");

const PLUGIN_NAME = "lantern-compact-android-apk";
const PLUGIN_VERSION = "1.0.0";
const GRADLE_MARKER = "// [lantern-compact-apk]";
const PROGUARD_MARKER = "# [lantern-compact-apk]";

const GRADLE_PROPERTIES_UPDATES = {
  "android.enableProguardInReleaseBuilds": "true",
  "android.enableShrinkResourcesInReleaseBuilds": "true",
  "expo.useLegacyPackaging": "true",
  rnllamaBuildFromSource: "false",
  rnllamaVariants: "rnllama,rnllama_v8_2_dotprod",
};

const COMPACT_APP_GRADLE_BLOCK = `
${GRADLE_MARKER} Shrink Android APK by trimming redundant llama.rn variants and compressing native libs
android {
    packaging {
        jniLibs {
            useLegacyPackaging = true
            excludes += [
                "**/librnllama_v8.so",
                "**/librnllama_v8_2.so",
                "**/librnllama_v8_2_i8mm.so",
                "**/librnllama_v8_2_dotprod_i8mm.so",
                "**/librnllama_v8_2_dotprod_i8mm_hexagon_opencl.so",
                "**/librnllama_jni_v8.so",
                "**/librnllama_jni_v8_2.so",
                "**/librnllama_jni_v8_2_i8mm.so",
                "**/librnllama_jni_v8_2_dotprod_i8mm.so",
                "**/librnllama_jni_v8_2_dotprod_i8mm_hexagon_opencl.so",
                "**/librnllama_x86_64.so",
                "**/librnllama_jni_x86_64.so"
            ]
        }
    }
}

tasks.matching { it.name == "syncRNLlamaHtpAssets" }.configureEach {
    enabled = false
}
`;

const PROGUARD_KEEP_RULES = `
${PROGUARD_MARKER} Preserve native JNI and Expo module bindings under R8
-keep class com.rnllama.** { *; }
-keep class expo.modules.speechrecognition.** { *; }
`;

function upsertGradleProperty(props, key, value) {
  const existing = props.find(
    (item) => item.type === "property" && item.key === key
  );
  if (existing) {
    existing.value = value;
  } else {
    props.push({ type: "property", key, value });
  }
}

const withCompactAndroidApk = (config) => {
  config = withGradleProperties(config, (c) => {
    for (const [key, value] of Object.entries(GRADLE_PROPERTIES_UPDATES)) {
      upsertGradleProperty(c.modResults, key, value);
    }
    return c;
  });

  config = withAppBuildGradle(config, (c) => {
    if (c.modResults.language !== "groovy") {
      return c;
    }
    if (!c.modResults.contents.includes(GRADLE_MARKER)) {
      c.modResults.contents =
        c.modResults.contents.trimEnd() + "\n" + COMPACT_APP_GRADLE_BLOCK;
    }
    return c;
  });

  config = withDangerousMod(config, [
    "android",
    async (c) => {
      const rootDir = path.resolve(c.modRequest.platformProjectRoot);
      const proguardPath = path.resolve(rootDir, "app", "proguard-rules.pro");
      if (!proguardPath.startsWith(rootDir + path.sep)) {
        throw new Error("Invalid proguard-rules.pro path outside project root");
      }
      if (fs.existsSync(proguardPath)) {
        const current = fs.readFileSync(proguardPath, "utf8");
        if (!current.includes(PROGUARD_MARKER)) {
          fs.writeFileSync(
            proguardPath,
            current.trimEnd() + "\n" + PROGUARD_KEEP_RULES,
            "utf8"
          );
        }
      }
      return c;
    },
  ]);

  return config;
};

module.exports = createRunOncePlugin(
  withCompactAndroidApk,
  PLUGIN_NAME,
  PLUGIN_VERSION
);
