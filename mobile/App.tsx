import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  BackHandler,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";

import seedCardsData from "./src/data/seedCards.json";
import {
  DEFAULT_LOCAL_PROFILE,
  LanternOfflineBackend,
  LocalLlamaHttpModelAdapter,
  type EmergencyPlanCard,
  type LocalUserProfile,
  type ModelRelease,
  type ThemePreference,
} from "./src";
import {
  checkLlamaRnAvailable,
  LlamaRnModelAdapter,
} from "./src/engine/llamaRnAdapter";
import {
  ensureNativeModelSynced,
  loadCachedNativeModelManifest,
  type NativeModelProgress,
} from "./src/engine/nativeModelManager";
import {
  initLanternSqlite,
  SqliteCardPersistence,
  SqliteKeyValueStorage,
} from "./src/storage/sqliteAdapter";
import {
  createDefaultTtsAdapter,
  type TtsStatusUpdate,
} from "./src/speech/ttsAdapter";
import { getTheme } from "./src/ui/theme";
import { AndroidSimulatorFrame } from "./src/ui/components/AndroidSimulatorFrame";
import { Header } from "./src/ui/components/Header";
import { EmergencyCallModal } from "./src/ui/components/EmergencyCallModal";
import { HelpHomeScreen } from "./src/ui/screens/HelpHomeScreen";
import { DecisionTreeScreen } from "./src/ui/screens/DecisionTreeScreen";
import { BrowseFallbackScreen } from "./src/ui/screens/BrowseFallbackScreen";
import { ProfileSyncScreen } from "./src/ui/screens/ProfileSyncScreen";

type TabKey = "help" | "profile";
type HelpView = "home" | "tree" | "browse";

const BUNDLED_CARDS = seedCardsData as unknown as EmergencyPlanCard[];

function LanternShell() {
  const [backend, setBackend] = useState<LanternOfflineBackend | null>(null);
  const [profile, setProfile] = useState<LocalUserProfile>(
    DEFAULT_LOCAL_PROFILE
  );
  const [tab, setTab] = useState<TabKey>("help");
  const [helpView, setHelpView] = useState<HelpView>("home");
  const [matchedCards, setMatchedCards] = useState<EmergencyPlanCard[]>([]);
  const [activeCard, setActiveCard] = useState<EmergencyPlanCard | null>(null);
  const [activeQuery, setActiveQuery] = useState("");
  const [fallbackQuery, setFallbackQuery] = useState("");
  const [isRouting, setIsRouting] = useState(false);
  const [callModalVisible, setCallModalVisible] = useState(false);
  const [pendingTelemetry, setPendingTelemetry] = useState(0);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncStatusMessage, setSyncStatusMessage] = useState("");
  const [lastRouteSummary, setLastRouteSummary] = useState("");
  const [catalogTick, setCatalogTick] = useState(0);
  const [modelTick, setModelTick] = useState(0);
  const [nativeModelProgress, setNativeModelProgress] =
    useState<NativeModelProgress | null>(null);
  const [isOffline, setIsOffline] = useState<boolean>(() => {
    if (
      Platform.OS === "web" &&
      typeof navigator !== "undefined" &&
      typeof navigator.onLine === "boolean"
    ) {
      return !navigator.onLine;
    }
    return false;
  });
  const nativeAdapterRef = useRef<LlamaRnModelAdapter | null>(null);
  const nativeSyncInFlightRef = useRef(false);

  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const handleOnline = () => setIsOffline(false);
    const handleOffline = () => setIsOffline(true);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  const syncAndLoadNativeModel = useCallback(
    async (
      instance: LanternOfflineBackend,
      release: ModelRelease,
      syncServerUrl: string
    ) => {
      if (Platform.OS !== "android" && Platform.OS !== "ios") return;
      if (nativeSyncInFlightRef.current) return;

      // Skip if the requested adapter version is already loaded in native llama.rn
      const existing = nativeAdapterRef.current;
      if (
        existing &&
        existing.isReady() &&
        existing.adapterVersion >= release.adapter_version
      ) {
        return;
      }

      const nativeAvailable = await checkLlamaRnAvailable();
      if (!nativeAvailable) {
        setNativeModelProgress({
          stage: "unavailable",
          message:
            "On-device GGUF inference activates in a built Android/iOS APK (using Offline search in Expo Go).",
        });
        return;
      }

      nativeSyncInFlightRef.current = true;
      try {
        const manifest = await ensureNativeModelSynced(
          release,
          syncServerUrl,
          (p) => setNativeModelProgress(p)
        );

        setNativeModelProgress({
          stage: "loading",
          message: `Loading on-device AI (LoRA v${manifest.adapterVersion})…`,
        });

        const adapter =
          nativeAdapterRef.current ?? new LlamaRnModelAdapter();
        nativeAdapterRef.current = adapter;

        const shortBase =
          manifest.baseModelId.split("/").pop() || "SmolLM2-135M";
        const loadRes = await adapter.load({
          baseModelPath: manifest.baseModelPath,
          adapterPath: manifest.adapterPath,
          adapterVersion: manifest.adapterVersion,
          systemPrompt: manifest.systemPrompt,
          name: `${shortBase} · On-Device`,
        });

        if (loadRes.ok) {
          instance.setModelAdapter(adapter);
          setModelTick((t) => t + 1);
          setNativeModelProgress({
            stage: "ready",
            message: `On-device AI ready · LoRA v${manifest.adapterVersion} (Airplane-Mode ready)`,
          });
        } else {
          setNativeModelProgress({
            stage: loadRes.unavailableNativeBinary ? "unavailable" : "error",
            message:
              loadRes.error ||
              "Could not initialize on-device model — using Offline search.",
          });
        }
      } catch (err) {
        setNativeModelProgress({
          stage: "error",
          message:
            err instanceof Error
              ? err.message
              : "Model download interrupted — tap Update Knowledge Pack to retry.",
        });
      } finally {
        nativeSyncInFlightRef.current = false;
      }
    },
    []
  );

  // Boot offline backend with SQLite persistence (graceful in-memory fallback)
  useEffect(() => {
    let mounted = true;
    async function boot() {
      let instance: LanternOfflineBackend;
      const localLlmUrl = process.env.EXPO_PUBLIC_LOCAL_LLM_URL?.trim();
      const modelAdapter = localLlmUrl
        ? new LocalLlamaHttpModelAdapter({
            baseUrl: localLlmUrl,
            adapterVersion: 1,
          })
        : undefined;

      try {
        if (Platform.OS === "web") {
          throw new Error("Use in-memory fallback on web");
        }
        // Lazy-load expo-sqlite so web builds never invoke requireNativeModule('ExpoSQLite')
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const SQLite = require("expo-sqlite") as typeof import("expo-sqlite");
        const db = await SQLite.openDatabaseAsync("lantern.db");
        await initLanternSqlite(db);
        instance = new LanternOfflineBackend({
          seedCards: BUNDLED_CARDS,
          cardPersistence: new SqliteCardPersistence(db),
          profileStorage: new SqliteKeyValueStorage(db),
          modelAdapter,
        });
      } catch {
        instance = new LanternOfflineBackend({
          seedCards: BUNDLED_CARDS,
          modelAdapter,
        });
      }
      await instance.init();
      if (!mounted) return;
      setBackend(instance);
      const initialProfile = instance.profile.getProfile();
      setProfile(initialProfile);
      setPendingTelemetry(instance.profile.getPendingTelemetry().length);

      // 1. Offline-first native boot: immediately load cached GGUF + LoRA on Android/iOS (works in Airplane Mode)
      if (
        (Platform.OS === "android" || Platform.OS === "ios") &&
        !localLlmUrl
      ) {
        const nativeAvailable = await checkLlamaRnAvailable();
        if (!mounted) return;
        if (nativeAvailable) {
          const cached = await loadCachedNativeModelManifest();
          if (mounted && cached) {
            setNativeModelProgress({
              stage: "loading",
              message: `Loading cached on-device AI (LoRA v${cached.adapterVersion})…`,
            });
            const adapter = new LlamaRnModelAdapter();
            nativeAdapterRef.current = adapter;
            const shortBase =
              cached.baseModelId.split("/").pop() || "SmolLM2-135M";
            const loadRes = await adapter.load({
              baseModelPath: cached.baseModelPath,
              adapterPath: cached.adapterPath,
              adapterVersion: cached.adapterVersion,
              systemPrompt: cached.systemPrompt,
              name: `${shortBase} · On-Device`,
            });
            if (mounted && loadRes.ok) {
              instance.setModelAdapter(adapter);
              setModelTick((t) => t + 1);
              setNativeModelProgress({
                stage: "ready",
                message: `On-device AI ready · LoRA v${cached.adapterVersion} (Airplane-Mode ready)`,
              });
            }
          }
        } else {
          setNativeModelProgress({
            stage: "unavailable",
            message:
              "On-device GGUF inference activates in a built Android/iOS APK (using Offline search in Expo Go).",
          });
        }
      }

      // 2. Non-blocking startup sync from backend so cards, model metadata & LoRA stay live
      if (initialProfile.syncServerUrl.trim()) {
        const webProxy =
          Platform.OS === "web"
            ? process.env.EXPO_PUBLIC_WEB_API_PROXY_URL?.trim()
            : undefined;
        setIsSyncing(true);
        instance
          .syncNow(webProxy ? { baseUrl: webProxy } : undefined)
          .then((result) => {
            if (!mounted) return;
            const updatedProfile = instance.profile.getProfile();
            setProfile(updatedProfile);
            setPendingTelemetry(instance.profile.getPendingTelemetry().length);
            setSyncStatusMessage(result.message);
            if (result.cardsUpdated > 0 || result.cardsDeleted > 0) {
              setCatalogTick((t) => t + 1);
            }
            if (
              result.ok &&
              result.latestModel &&
              (Platform.OS === "android" || Platform.OS === "ios") &&
              !localLlmUrl
            ) {
              void syncAndLoadNativeModel(
                instance,
                result.latestModel,
                updatedProfile.syncServerUrl
              );
            }
          })
          .finally(() => {
            if (mounted) setIsSyncing(false);
          });
      }
    }
    boot();
    return () => {
      mounted = false;
      void nativeAdapterRef.current?.release();
      nativeAdapterRef.current = null;
    };
  }, [syncAndLoadNativeModel]);

  const canGoBack =
    callModalVisible || tab === "profile" || helpView !== "home";

  const handleHardwareBack = useCallback(() => {
    if (callModalVisible) {
      setCallModalVisible(false);
      return true;
    }
    if (tab === "profile") {
      setTab("help");
      return true;
    }
    if (helpView !== "home") {
      setActiveQuery("");
      setFallbackQuery("");
      setHelpView("home");
      return true;
    }
    return false;
  }, [callModalVisible, tab, helpView]);

  // Android hardware back button handling
  useEffect(() => {
    if (Platform.OS !== "android" || !BackHandler?.addEventListener) return;
    const sub = BackHandler.addEventListener(
      "hardwareBackPress",
      handleHardwareBack
    );
    return () => sub.remove();
  }, [handleHardwareBack]);

  const theme = useMemo(() => getTheme(profile.theme), [profile.theme]);
  const tts = useMemo(() => createDefaultTtsAdapter(), []);
  const [ttsStatus, setTtsStatus] = useState<TtsStatusUpdate>({
    stage: tts.isReady() ? "ready" : "idle",
    label: tts.name,
  });

  // Preload Gradium Phonon 31M offline voice engine in the background
  useEffect(() => {
    tts.warmup?.((status) => setTtsStatus(status));
    return () => {
      tts.dispose?.();
    };
  }, [tts]);

  const handleUpdateProfile = async (patch: Partial<LocalUserProfile>) => {
    setProfile((prev) => ({ ...prev, ...patch }));
    if (backend) {
      const next = await backend.profile.updateProfile(patch);
      setProfile(next);
    }
  };

  const handleChangeTheme = (mode: ThemePreference) => {
    handleUpdateProfile({ theme: mode });
  };

  const handleSubmitMessage = async (text: string) => {
    if (!backend) return;
    setIsRouting(true);
    try {
      const res = await backend.handleUserMessage(text);
      if (res.status === "matched" && res.cards.length > 0) {
        setMatchedCards(res.cards);
        setActiveCard(res.cards[0]);
        setActiveQuery(text);
        setHelpView("tree");
        setLastRouteSummary(
          `${res.cards[0].card_id} · ${res.source} · ${res.latencyMs}ms`
        );
        await backend.logCardSelection({
          queryText: text,
          predictedCardIds: res.cards.map((c) => c.card_id),
          selectedCardId: res.cards[0].card_id,
          latencyMs: res.latencyMs,
        });
        setPendingTelemetry(backend.profile.getPendingTelemetry().length);
      } else {
        setLastRouteSummary(`fallback · ${res.latencyMs}ms`);
        setFallbackQuery(text);
        setHelpView("browse");
      }
    } finally {
      setIsRouting(false);
    }
  };

  const handleOpenCard = (card: EmergencyPlanCard) => {
    setMatchedCards([card]);
    setActiveCard(card);
    setActiveQuery("");
    setTab("help");
    setHelpView("tree");
  };

  const handleSyncNow = async () => {
    if (!backend || isSyncing) return;
    setIsSyncing(true);
    try {
      const webProxy =
        Platform.OS === "web"
          ? process.env.EXPO_PUBLIC_WEB_API_PROXY_URL?.trim()
          : undefined;
      const result = await backend.syncNow(
        webProxy ? { baseUrl: webProxy } : undefined
      );
      const updatedProfile = backend.profile.getProfile();
      setProfile(updatedProfile);
      setPendingTelemetry(backend.profile.getPendingTelemetry().length);
      setSyncStatusMessage(result.message);
      if (result.cardsUpdated > 0 || result.cardsDeleted > 0) {
        setCatalogTick((t) => t + 1);
      }
      if (
        result.ok &&
        result.latestModel &&
        (Platform.OS === "android" || Platform.OS === "ios") &&
        !process.env.EXPO_PUBLIC_LOCAL_LLM_URL?.trim()
      ) {
        void syncAndLoadNativeModel(
          backend,
          result.latestModel,
          updatedProfile.syncServerUrl
        );
      }
    } finally {
      setIsSyncing(false);
    }
  };

  // Recomputed whenever the local Knowledge Pack updates via sync (called before early return)
  const quickCards = useMemo(
    () => (backend ? backend.getQuickSituations(4) : []),
    [backend, catalogTick]
  );
  const totalCards = useMemo(
    () => (backend ? backend.cards.listCards().length : 0),
    [backend, catalogTick]
  );

  const routerDisplayName = useMemo(() => {
    if (!backend) return "Offline search";
    const adapter = backend.getModelAdapter();
    if (adapter.isReady()) {
      return `${adapter.name} (v${adapter.adapterVersion})`;
    }
    if (profile.backendModelId) {
      return `Offline search · ${profile.backendModelId.split("/").pop()} v${profile.backendAdapterVersion} available`;
    }
    return "Offline search";
  }, [backend, modelTick, profile.backendModelId, profile.backendAdapterVersion]);

  if (!backend) {
    return (
      <AndroidSimulatorFrame theme={theme} isOffline={isOffline}>
        <SafeAreaView
          style={[styles.loadingWrap, { backgroundColor: theme.bg }]}
        >
          <StatusBar style={theme.mode === "dark" ? "light" : "dark"} />
          <ActivityIndicator size="small" color={theme.blue} />
        </SafeAreaView>
      </AndroidSimulatorFrame>
    );
  }

  return (
    <AndroidSimulatorFrame
      theme={theme}
      isOffline={isOffline}
      canGoBack={canGoBack}
      onBack={handleHardwareBack}
    >
      <SafeAreaView
        style={[styles.root, { backgroundColor: theme.bg }]}
        edges={["top", "bottom"]}
      >
        <StatusBar style={theme.mode === "dark" ? "light" : "dark"} />

        {/* Minimal Persistent Header */}
        <Header
          theme={theme}
          emergencyNumber={profile.emergencyNumber}
          onChangeTheme={handleChangeTheme}
          onPressEmergency={() => setCallModalVisible(true)}
        />

        {/* Main Content Area */}
        <View style={styles.content}>
          {tab === "profile" ? (
            <ProfileSyncScreen
              theme={theme}
              profile={profile}
              cardCount={totalCards}
              syncRevision={Math.max(
                profile.syncRevision,
                backend.cards.getLatestVersion()
              )}
              pendingTelemetry={pendingTelemetry}
              routerName={routerDisplayName}
              nativeModelProgress={nativeModelProgress}
              voiceEngineName={ttsStatus.label}
              lastRouteSummary={lastRouteSummary}
              isSyncing={isSyncing}
              syncStatusMessage={syncStatusMessage}
              onUpdateProfile={handleUpdateProfile}
              onSyncNow={handleSyncNow}
            />
          ) : helpView === "tree" && activeCard ? (
            <DecisionTreeScreen
              theme={theme}
              tts={tts}
              matchedCards={matchedCards}
              initialCard={activeCard}
              userQuery={activeQuery}
              emergencyNumber={profile.emergencyNumber}
              autoSpeakSteps={profile.autoSpeakSteps}
              onToggleAutoSpeak={(enabled) =>
                handleUpdateProfile({ autoSpeakSteps: enabled })
              }
              onExit={() => {
                setActiveQuery("");
                setHelpView("home");
              }}
              onPressEmergency={() => setCallModalVisible(true)}
              onSwitchCard={(c) => setActiveCard(c)}
            />
          ) : helpView === "browse" ? (
            <BrowseFallbackScreen
              theme={theme}
              store={backend.cards}
              initialQuery={fallbackQuery}
              emergencyNumber={profile.emergencyNumber}
              onBack={() => {
                setFallbackQuery("");
                setHelpView("home");
              }}
              onSelectCard={handleOpenCard}
              onPressEmergency={() => setCallModalVisible(true)}
            />
          ) : (
            <HelpHomeScreen
              theme={theme}
              quickCards={quickCards}
              totalCardCount={totalCards}
              isRouting={isRouting}
              onSubmitMessage={handleSubmitMessage}
              onSelectCard={handleOpenCard}
              onBrowseAll={() => {
                setFallbackQuery("");
                setHelpView("browse");
              }}
            />
          )}
        </View>

        {/* Minimal 2-Tab Bottom Bar */}
        <View
          style={[
            styles.tabBar,
            { backgroundColor: theme.tabBg, borderTopColor: theme.border },
          ]}
        >
          <Pressable
            onPress={() => setTab("help")}
            style={styles.tabItem}
          >
            <Ionicons
              name={tab === "help" ? "shield" : "shield-outline"}
              size={22}
              color={tab === "help" ? theme.blue : theme.text3}
            />
            <Text
              style={[
                styles.tabLabel,
                { color: tab === "help" ? theme.blue : theme.text3 },
              ]}
            >
              Help
            </Text>
          </Pressable>

          <Pressable
            onPress={() => setTab("profile")}
            style={styles.tabItem}
          >
            <Ionicons
              name={tab === "profile" ? "person" : "person-outline"}
              size={22}
              color={tab === "profile" ? theme.blue : theme.text3}
            />
            <Text
              style={[
                styles.tabLabel,
                { color: tab === "profile" ? theme.blue : theme.text3 },
              ]}
            >
              Profile
            </Text>
          </Pressable>
        </View>

        {/* Emergency Call Confirmation Bottom Sheet */}
        <EmergencyCallModal
          visible={callModalVisible}
          emergencyNumber={profile.emergencyNumber}
          theme={theme}
          onClose={() => setCallModalVisible(false)}
        />
      </SafeAreaView>
    </AndroidSimulatorFrame>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <LanternShell />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  loadingWrap: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  content: { flex: 1 },
  tabBar: {
    flexDirection: "row",
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 8,
    paddingBottom: 6,
  },
  tabItem: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
  },
  tabLabel: {
    fontSize: 11,
    fontWeight: "600",
  },
});
