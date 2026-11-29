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
import berlinMapData from "./src/data/berlinMap.json";
import {
  DEFAULT_LOCAL_PROFILE,
  LanternOfflineBackend,
  LocalLlamaHttpModelAdapter,
  NoModelAdapter,
  OfflineBerlinMapStore,
  type BerlinMapDataset,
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
  clearCachedNativeModel,
  ensureNativeModelSynced,
  loadCachedNativeModelManifest,
  type NativeModelProgress,
} from "./src/engine/nativeModelManager";
import { isValidModelRelease } from "./src/engine/routerGrammar";
import {
  initLanternSqlite,
  SqliteCardPersistence,
  SqliteKeyValueStorage,
} from "./src/storage/sqliteAdapter";
import {
  createDefaultSttAdapter,
  type SttCapabilities,
} from "./src/speech/sttAdapter";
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
import { InfoScreen } from "./src/ui/screens/InfoScreen";
import { BerlinMapScreen } from "./src/ui/screens/BerlinMapScreen";

type TabKey = "help" | "guides" | "info";
type HelpView = "home" | "tree" | "map";
type CardOrigin = "help" | "guides" | "map";

const BUNDLED_CARDS = seedCardsData as unknown as EmergencyPlanCard[];
const BUNDLED_BERLIN_MAP = berlinMapData as unknown as BerlinMapDataset;

function formatShortModelLabel(modelId?: string): string {
  const leaf = (modelId || "").split("/").pop()?.trim() || "";
  if (!leaf) return "SmolLM2-135M";
  return leaf.replace(/-Instruct$/i, "");
}

function LanternShell() {
  const [backend, setBackend] = useState<LanternOfflineBackend | null>(null);
  const [profile, setProfile] = useState<LocalUserProfile>(
    DEFAULT_LOCAL_PROFILE
  );
  const [tab, setTab] = useState<TabKey>("help");
  const [helpView, setHelpView] = useState<HelpView>("home");
  const [cardOrigin, setCardOrigin] = useState<CardOrigin>("help");
  const [mapReturnTarget, setMapReturnTarget] = useState<TabKey>("help");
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
  const [sttCapabilities, setSttCapabilities] =
    useState<SttCapabilities | null>(null);
  const [isDownloadingOfflineVoice, setIsDownloadingOfflineVoice] =
    useState(false);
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
  const mountedRef = useRef(true);

  const stt = useMemo(() => createDefaultSttAdapter(), []);
  const tts = useMemo(() => createDefaultTtsAdapter(), []);
  const berlinMapStore = useMemo(
    () => new OfflineBerlinMapStore(BUNDLED_BERLIN_MAP),
    []
  );
  const berlinMapPointCount = useMemo(
    () => berlinMapStore.listPoints().length,
    [berlinMapStore]
  );
  const [ttsStatus, setTtsStatus] = useState<TtsStatusUpdate>({
    stage: tts.isReady() ? "ready" : "idle",
    label: tts.name,
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let mounted = true;
    stt
      .getCapabilities()
      .then((caps) => {
        if (mounted) setSttCapabilities(caps);
      })
      .catch(() => {});
    return () => {
      mounted = false;
      stt.dispose?.();
    };
  }, [stt]);

  // Preload Gradium Phonon 31M offline voice engine in the background
  useEffect(() => {
    tts.warmup?.((status) => setTtsStatus(status));
    return () => {
      tts.dispose?.();
    };
  }, [tts]);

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
      if (!isValidModelRelease(release, syncServerUrl)) return;
      if (nativeSyncInFlightRef.current) return;

      // Skip if the requested adapter version and digest are already loaded in native llama.rn
      const existing = nativeAdapterRef.current;
      if (
        existing &&
        existing.isReady() &&
        existing.adapterVersion >= release.adapter_version &&
        (!release.adapter_sha256 ||
          existing.adapterSha256.toLowerCase() ===
            release.adapter_sha256.trim().toLowerCase())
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

        const shortBase = formatShortModelLabel(manifest.baseModelId);
        const loadRes = await adapter.load({
          baseModelPath: manifest.baseModelPath,
          adapterPath: manifest.adapterPath,
          adapterVersion: manifest.adapterVersion,
          adapterSha256: manifest.adapterSha256,
          systemPrompt: manifest.systemPrompt,
          cardIds: instance.cards.listCards().map((c) => c.card_id),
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
            const shortBase = formatShortModelLabel(cached.baseModelId);
            const loadRes = await adapter.load({
              baseModelPath: cached.baseModelPath,
              adapterPath: cached.adapterPath,
              adapterVersion: cached.adapterVersion,
              adapterSha256: cached.adapterSha256,
              systemPrompt: cached.systemPrompt,
              cardIds: instance.cards.listCards().map((c) => c.card_id),
              name: `${shortBase} · On-Device`,
            });
            if (mounted && loadRes.ok) {
              instance.setModelAdapter(adapter);
              setModelTick((t) => t + 1);
              setNativeModelProgress({
                stage: "ready",
                message: `On-device AI ready · LoRA v${cached.adapterVersion} (Airplane-Mode ready)`,
              });
            } else if (mounted) {
              setNativeModelProgress({
                stage: loadRes.unavailableNativeBinary
                  ? "unavailable"
                  : "error",
                message:
                  loadRes.error ||
                  "Cached offline AI failed to load — tap Retry or Remove cached AI.",
              });
            }
          } else if (mounted) {
            setNativeModelProgress({
              stage: "idle",
              message:
                "Tap Download offline AI while online (~112 MB, Airplane-Mode ready).",
            });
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
              nativeAdapterRef.current?.setAllowedCardIds(
                instance.cards.listCards().map((c) => c.card_id)
              );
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
    callModalVisible || tab !== "help" || helpView !== "home";

  const openEmergencyModal = useCallback(() => {
    stt.abort();
    setCallModalVisible(true);
  }, [stt]);

  const handleSwitchTab = useCallback(
    (nextTab: TabKey) => {
      if (nextTab === tab) {
        if (helpView === "map") {
          setHelpView("home");
        }
        return;
      }
      stt.abort();
      if (helpView === "map") {
        setHelpView("home");
      }
      if (nextTab === "guides") {
        setFallbackQuery("");
      }
      setTab(nextTab);
    },
    [stt, tab, helpView]
  );

  const handleOpenMap = useCallback(
    (returnTo: TabKey) => {
      stt.abort();
      setMapReturnTarget(returnTo);
      setTab(returnTo);
      setHelpView("map");
    },
    [stt]
  );

  const handleCloseMap = useCallback(() => {
    setHelpView("home");
    setTab(mapReturnTarget);
  }, [mapReturnTarget]);

  const handleBeforeStartVoice = useCallback(() => {
    tts.stop();
  }, [tts]);

  const handleDownloadOfflineVoice = useCallback(async () => {
    if (isDownloadingOfflineVoice || !stt.prepareOfflineModel) return;
    setIsDownloadingOfflineVoice(true);
    try {
      await stt.prepareOfflineModel("en-US");
      const refreshed = await stt.getCapabilities();
      if (mountedRef.current) {
        setSttCapabilities(refreshed);
      }
    } catch {
      try {
        const refreshed = await stt.getCapabilities();
        if (mountedRef.current) {
          setSttCapabilities(refreshed);
        }
      } catch {
        // Ignore capability probe error
      }
    } finally {
      if (mountedRef.current) {
        setIsDownloadingOfflineVoice(false);
      }
    }
  }, [isDownloadingOfflineVoice, stt]);

  const handleHardwareBack = useCallback(() => {
    stt.abort();
    if (callModalVisible) {
      setCallModalVisible(false);
      return true;
    }
    if (tab === "help" && helpView === "tree") {
      setActiveQuery("");
      if (cardOrigin === "map") {
        setHelpView("map");
      } else {
        setHelpView("home");
        if (cardOrigin === "guides") {
          setTab("guides");
        }
      }
      return true;
    }
    if (helpView === "map") {
      handleCloseMap();
      return true;
    }
    if (tab !== "help") {
      setFallbackQuery("");
      setTab("help");
      return true;
    }
    return false;
  }, [stt, callModalVisible, tab, helpView, cardOrigin, handleCloseMap]);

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
        setCardOrigin("help");
        setTab("help");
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
        setFallbackQuery("");
        setTab("guides");
      }
    } finally {
      setIsRouting(false);
    }
  };

  const handleOpenCard = useCallback(
    (card: EmergencyPlanCard, origin: CardOrigin = "guides") => {
      stt.abort();
      setMatchedCards([card]);
      setActiveCard(card);
      setActiveQuery("");
      setCardOrigin(origin);
      setTab("help");
      setHelpView("tree");
    },
    [stt]
  );

  const handleOpenRelatedCardFromMap = useCallback(
    (cardId: string) => {
      if (!backend) return;
      const card = backend.cards.getCard(cardId);
      if (card) {
        handleOpenCard(card, "map");
      } else {
        setFallbackQuery("");
        setHelpView("home");
        setTab("guides");
      }
    },
    [backend, handleOpenCard]
  );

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
        nativeAdapterRef.current?.setAllowedCardIds(
          backend.cards.listCards().map((c) => c.card_id)
        );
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

  const handleClearNativeModel = useCallback(async () => {
    if (!backend || nativeSyncInFlightRef.current) return;
    try {
      await nativeAdapterRef.current?.release();
    } catch {
      // Ignore native release errors during cleanup
    }
    nativeAdapterRef.current = null;
    try {
      await clearCachedNativeModel();
    } catch {
      // Ignore filesystem cleanup errors
    }
    backend.setModelAdapter(new NoModelAdapter());
    setModelTick((t) => t + 1);
    setNativeModelProgress({
      stage: "idle",
      message:
        "Cached offline AI removed — tap Download offline AI while online to reinstall.",
    });
  }, [backend]);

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
      const shortName = adapter.name.replace(/-Instruct\b/gi, "");
      return `${shortName} (v${adapter.adapterVersion})`;
    }
    if (profile.backendModelId && profile.backendAdapterVersion > 0) {
      return `Offline search · LoRA v${profile.backendAdapterVersion} available`;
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
          emergencyNumber="112"
          onChangeTheme={handleChangeTheme}
          onPressEmergency={openEmergencyModal}
        />

        {/* Main Content Area */}
        <View style={styles.content}>
          {helpView === "map" ? (
            <BerlinMapScreen
              theme={theme}
              store={berlinMapStore}
              emergencyNumber="112"
              onBack={handleCloseMap}
              onPressEmergency={openEmergencyModal}
              onOpenRelatedCard={handleOpenRelatedCardFromMap}
            />
          ) : tab === "info" ? (
            <InfoScreen
              theme={theme}
              profile={profile}
              cardCount={totalCards}
              berlinMapPointCount={berlinMapPointCount}
              syncRevision={Math.max(
                profile.syncRevision,
                backend.cards.getLatestVersion()
              )}
              pendingTelemetry={pendingTelemetry}
              routerName={routerDisplayName}
              nativeModelProgress={nativeModelProgress}
              voiceEngineName={ttsStatus.label}
              voiceInputLabel={sttCapabilities?.label ?? "Checking\u2026"}
              canDownloadOfflineVoice={Boolean(
                sttCapabilities?.onDeviceSupported &&
                  !sttCapabilities?.offlineModelInstalled &&
                  stt.prepareOfflineModel
              )}
              isDownloadingOfflineVoice={isDownloadingOfflineVoice}
              onDownloadOfflineVoice={handleDownloadOfflineVoice}
              onRetryModelSync={handleSyncNow}
              onClearNativeModel={handleClearNativeModel}
              lastRouteSummary={lastRouteSummary}
              isSyncing={isSyncing}
              syncStatusMessage={syncStatusMessage}
              onUpdateProfile={handleUpdateProfile}
              onSyncNow={handleSyncNow}
              onOpenMap={() => handleOpenMap("info")}
              onPressEmergency={openEmergencyModal}
            />
          ) : tab === "guides" ? (
            <BrowseFallbackScreen
              theme={theme}
              store={backend.cards}
              initialQuery={fallbackQuery}
              emergencyNumber="112"
              onSelectCard={(card) => handleOpenCard(card, "guides")}
              onPressEmergency={openEmergencyModal}
              onOpenMap={() => handleOpenMap("guides")}
            />
          ) : helpView === "tree" && activeCard ? (
            <DecisionTreeScreen
              theme={theme}
              tts={tts}
              matchedCards={matchedCards}
              initialCard={activeCard}
              userQuery={activeQuery}
              emergencyNumber="112"
              autoSpeakSteps={profile.autoSpeakSteps}
              exitLabel={
                cardOrigin === "guides"
                  ? "Guides"
                  : cardOrigin === "map"
                    ? "Map"
                    : "New"
              }
              onToggleAutoSpeak={(enabled) =>
                handleUpdateProfile({ autoSpeakSteps: enabled })
              }
              onExit={() => {
                setActiveQuery("");
                if (cardOrigin === "map") {
                  setHelpView("map");
                } else {
                  setHelpView("home");
                  if (cardOrigin === "guides") {
                    setTab("guides");
                  }
                }
              }}
              onPressEmergency={openEmergencyModal}
              onSwitchCard={(c) => setActiveCard(c)}
            />
          ) : (
            <HelpHomeScreen
              theme={theme}
              quickCards={quickCards}
              totalCardCount={totalCards}
              isRouting={isRouting}
              onSubmitMessage={handleSubmitMessage}
              onSelectCard={(card) => handleOpenCard(card, "help")}
              onBrowseAll={() => {
                setFallbackQuery("");
                setTab("guides");
              }}
              stt={stt}
              sttCapabilities={sttCapabilities}
              onBeforeStartVoice={handleBeforeStartVoice}
            />
          )}
        </View>

        {/* Minimal 3-Tab Bottom Bar */}
        <View
          style={[
            styles.tabBar,
            { backgroundColor: theme.tabBg, borderTopColor: theme.border },
          ]}
        >
          <Pressable
            onPress={() => handleSwitchTab("help")}
            accessibilityRole="tab"
            accessibilityLabel="Help"
            accessibilityState={{ selected: tab === "help" }}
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
            onPress={() => handleSwitchTab("guides")}
            accessibilityRole="tab"
            accessibilityLabel="Guides"
            accessibilityState={{ selected: tab === "guides" }}
            style={styles.tabItem}
          >
            <Ionicons
              name={tab === "guides" ? "book" : "book-outline"}
              size={22}
              color={tab === "guides" ? theme.blue : theme.text3}
            />
            <Text
              style={[
                styles.tabLabel,
                { color: tab === "guides" ? theme.blue : theme.text3 },
              ]}
            >
              Guides
            </Text>
          </Pressable>

          <Pressable
            onPress={() => handleSwitchTab("info")}
            accessibilityRole="tab"
            accessibilityLabel="Info"
            accessibilityState={{ selected: tab === "info" }}
            style={styles.tabItem}
          >
            <Ionicons
              name={
                tab === "info"
                  ? "information-circle"
                  : "information-circle-outline"
              }
              size={22}
              color={tab === "info" ? theme.blue : theme.text3}
            />
            <Text
              style={[
                styles.tabLabel,
                { color: tab === "info" ? theme.blue : theme.text3 },
              ]}
            >
              Info
            </Text>
          </Pressable>
        </View>

        {/* Emergency Call Confirmation Bottom Sheet */}
        <EmergencyCallModal
          visible={callModalVisible}
          emergencyNumber="112"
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
