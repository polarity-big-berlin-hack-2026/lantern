import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Animated,
  Easing,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type TextStyle,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import type { EmergencyPlanCard } from "../../types/contracts";
import { CATEGORY_LABELS } from "../../storage/cardStore";
import type {
  SttAdapter,
  SttCapabilities,
  SttState,
} from "../../speech/sttAdapter";
import type { LanternTheme } from "../theme";

interface HelpHomeScreenProps {
  theme: LanternTheme;
  quickCards: EmergencyPlanCard[];
  totalCardCount: number;
  isRouting: boolean;
  onSubmitMessage: (text: string) => void;
  onSelectCard: (card: EmergencyPlanCard) => void;
  onBrowseAll: () => void;
  stt?: SttAdapter;
  sttCapabilities?: SttCapabilities | null;
  onBeforeStartVoice?: () => void;
}

const WEB_INPUT_STYLE: TextStyle | undefined =
  Platform.OS === "web"
    ? ({ outlineStyle: "none", outlineWidth: 0 } as unknown as TextStyle)
    : undefined;

export function HelpHomeScreen({
  theme,
  quickCards,
  totalCardCount,
  isRouting,
  onSubmitMessage,
  onSelectCard,
  onBrowseAll,
  stt,
  sttCapabilities,
  onBeforeStartVoice,
}: HelpHomeScreenProps) {
  const [text, setText] = useState("");
  const [sttState, setSttState] = useState<SttState>("idle");
  const [liveTranscript, setLiveTranscript] = useState("");
  const [voiceHint, setVoiceHint] = useState("");

  const inputRef = useRef<TextInput>(null);
  const mountedRef = useRef(true);
  const submittedRef = useRef(false);
  const sttStateRef = useRef<SttState>("idle");
  const liveTranscriptRef = useRef("");
  const pulseAnim = useRef(new Animated.Value(0)).current;

  const { height } = useWindowDimensions();

  // Adapt vertical breathing room gracefully for shorter laptop simulator viewports (~640–760px)
  const isCompactHeight = height < 780;
  const isVeryCompactHeight = height < 710;
  const isVoiceActive = sttState !== "idle";

  const abortVoice = useCallback(() => {
    if (stt && sttStateRef.current !== "idle") {
      stt.abort();
    }
    sttStateRef.current = "idle";
    liveTranscriptRef.current = "";
    submittedRef.current = false;
    setSttState("idle");
    setLiveTranscript("");
  }, [stt]);

  // Abort active STT cleanly if the screen unmounts
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (stt && sttStateRef.current !== "idle") {
        stt.abort();
      }
    };
  }, [stt]);

  // Calm blue pulsing halo while voice input is active (never red)
  useEffect(() => {
    if (!isVoiceActive) {
      pulseAnim.stopAnimation();
      pulseAnim.setValue(0);
      return;
    }
    pulseAnim.setValue(0);
    const loop = Animated.loop(
      Animated.timing(pulseAnim, {
        toValue: 1,
        duration: 1500,
        easing: Easing.out(Easing.ease),
        useNativeDriver: Platform.OS !== "web",
      })
    );
    loop.start();
    return () => {
      loop.stop();
      pulseAnim.setValue(0);
    };
  }, [isVoiceActive, pulseAnim]);

  const haloScale = pulseAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 1.22],
  });
  const haloOpacity = pulseAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.24, 0],
  });

  const handleSend = (overrideText?: string) => {
    const raw = typeof overrideText === "string" ? overrideText : text;
    const trimmed = raw.trim();
    if (!trimmed || isRouting) return;
    abortVoice();
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setVoiceHint("");
    onSubmitMessage(trimmed);
    setText("");
  };

  const handleVoiceTap = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    if (isRouting) return;

    // Already listening or starting: stop to finalize spoken words, or abort cleanly if silent
    if (sttStateRef.current === "starting" || sttStateRef.current === "listening") {
      if (liveTranscriptRef.current.trim()) {
        stt?.stop();
      } else {
        abortVoice();
      }
      return;
    }

    if (sttStateRef.current === "finalizing") {
      return;
    }

    // Fallback cleanly to keyboard dictation / typing when STT is unavailable
    if (!stt || sttCapabilities?.available === false) {
      setVoiceHint("Use your keyboard mic or type below");
      setTimeout(() => inputRef.current?.focus(), 120);
      return;
    }

    onBeforeStartVoice?.();
    submittedRef.current = false;
    liveTranscriptRef.current = "";
    setVoiceHint("");
    setLiveTranscript("");
    sttStateRef.current = "starting";
    setSttState("starting");

    void stt.start({
      onStateChange: (nextState) => {
        if (!mountedRef.current) return;
        sttStateRef.current = nextState;
        setSttState(nextState);
        if (nextState === "idle") {
          liveTranscriptRef.current = "";
          setLiveTranscript("");
        }
      },
      onPartialResult: (partial) => {
        if (!mountedRef.current) return;
        liveTranscriptRef.current = partial;
        setLiveTranscript(partial);
        setText(partial);
      },
      onFinalResult: (finalText) => {
        if (!mountedRef.current) return;
        const cleaned = finalText.trim();
        liveTranscriptRef.current = "";
        setLiveTranscript("");
        if (!cleaned || submittedRef.current) return;
        submittedRef.current = true;
        Haptics.notificationAsync(
          Haptics.NotificationFeedbackType.Success
        ).catch(() => {});
        setVoiceHint("");
        setText("");
        onSubmitMessage(cleaned);
      },
      onError: (code, hint) => {
        if (!mountedRef.current) return;
        sttStateRef.current = "idle";
        liveTranscriptRef.current = "";
        setSttState("idle");
        setLiveTranscript("");
        setVoiceHint(hint);
        if (
          code === "permission_denied" ||
          code === "offline_unavailable" ||
          code === "unsupported"
        ) {
          setTimeout(() => inputRef.current?.focus(), 120);
        }
      },
    });
  };

  const handleBrowseAllPress = () => {
    abortVoice();
    onBrowseAll();
  };

  const handleSelectCardPress = (card: EmergencyPlanCard) => {
    abortVoice();
    Haptics.selectionAsync().catch(() => {});
    onSelectCard(card);
  };

  const idleHintText = voiceHint
    ? voiceHint
    : sttCapabilities?.engine === "expo-speech-on-device"
      ? "Tap to speak · Offline"
      : "Tap to speak";

  const activeHintText =
    sttState === "finalizing" ? "Finishing…" : "Listening… tap to finish";

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <ScrollView
        style={styles.flex}
        contentContainerStyle={[
          styles.container,
          isCompactHeight && styles.containerCompact,
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* Minimal Apple Heading */}
        <View style={styles.headerBlock}>
          <Text
            style={[
              styles.heading,
              isCompactHeight && styles.headingCompact,
              { color: theme.text },
            ]}
          >
            How can I help?
          </Text>
        </View>

        {/* Center Hero: Clean Apple Voice Trigger */}
        <View
          style={[
            styles.heroWrap,
            isCompactHeight && styles.heroWrapCompact,
            isVeryCompactHeight && styles.heroWrapVeryCompact,
          ]}
        >
          <View
            style={[
              styles.micSlot,
              isCompactHeight && styles.micSlotCompact,
            ]}
          >
            {isVoiceActive ? (
              <Animated.View
                pointerEvents="none"
                style={[
                  styles.micHalo,
                  isCompactHeight && styles.micHaloCompact,
                  {
                    backgroundColor: theme.blue,
                    opacity: haloOpacity,
                    transform: [{ scale: haloScale }],
                  },
                ]}
              />
            ) : null}
            <Pressable
              onPress={handleVoiceTap}
              accessibilityRole="button"
              accessibilityLabel={
                isVoiceActive
                  ? "Stop listening and submit spoken emergency"
                  : "Tap to speak your emergency"
              }
              accessibilityState={{
                busy: sttState === "starting" || sttState === "finalizing",
              }}
              style={({ pressed }) => [
                styles.micCircle,
                isCompactHeight && styles.micCircleCompact,
                {
                  backgroundColor: theme.blue,
                  transform: [{ scale: pressed ? 0.96 : 1 }],
                },
              ]}
            >
              <Ionicons
                name={isVoiceActive ? "stop" : "mic"}
                size={
                  isVoiceActive
                    ? isCompactHeight
                      ? 28
                      : 30
                    : isCompactHeight
                      ? 36
                      : 40
                }
                color="#FFFFFF"
              />
            </Pressable>
          </View>

          <Text
            style={[
              styles.micHint,
              isCompactHeight && styles.micHintCompact,
              { color: isVoiceActive ? theme.blue : theme.text2 },
            ]}
          >
            {isVoiceActive ? activeHintText : idleHintText}
          </Text>

          {isVoiceActive && liveTranscript ? (
            <View
              style={[
                styles.transcriptPill,
                isCompactHeight && styles.transcriptPillCompact,
                {
                  backgroundColor: theme.surface,
                  borderColor: theme.border,
                },
              ]}
            >
              <Text
                numberOfLines={2}
                style={[styles.transcriptText, { color: theme.text }]}
              >
                {`“${liveTranscript}”`}
              </Text>
            </View>
          ) : null}
        </View>

        {/* Bottom Section: Single-line Input Pill + DB-Driven Quick Situations */}
        <View
          style={[
            styles.bottomStack,
            isCompactHeight && styles.bottomStackCompact,
          ]}
        >
          <View
            style={[
              styles.inputBar,
              { backgroundColor: theme.surface, borderColor: theme.border },
            ]}
          >
            <TextInput
              ref={inputRef}
              value={text}
              onChangeText={(next) => {
                if (voiceHint) setVoiceHint("");
                setText(next);
              }}
              onSubmitEditing={(e) => handleSend(e.nativeEvent?.text)}
              placeholder="Describe your situation…"
              placeholderTextColor={theme.text3}
              returnKeyType="send"
              blurOnSubmit
              multiline={false}
              style={[styles.input, { color: theme.text }, WEB_INPUT_STYLE]}
            />
            <Pressable
              onPress={() => handleSend()}
              disabled={!text.trim() || isRouting}
              style={({ pressed }) => [
                styles.sendBtn,
                {
                  backgroundColor: text.trim() ? theme.blue : theme.surface2,
                  opacity: pressed ? 0.8 : 1,
                },
              ]}
            >
              <Ionicons
                name="arrow-up"
                size={18}
                color={text.trim() ? "#FFFFFF" : theme.text3}
              />
            </Pressable>
          </View>

          {/* Quick Situations dynamically populated from downloaded Knowledge Pack */}
          <View style={styles.quickSection}>
            <View style={styles.quickHeader}>
              <Text style={[styles.sectionLabel, { color: theme.text3 }]}>
                QUICK SITUATIONS
              </Text>
              <Pressable onPress={handleBrowseAllPress} hitSlop={8}>
                <Text style={[styles.allLink, { color: theme.blue }]}>
                  All {totalCardCount}
                </Text>
              </Pressable>
            </View>

            <View style={styles.grid}>
              {quickCards.map((card) => (
                <Pressable
                  key={card.card_id}
                  onPress={() => handleSelectCardPress(card)}
                  accessibilityRole="button"
                  accessibilityLabel={card.title}
                  style={({ pressed }) => [
                    styles.quickCard,
                    isCompactHeight && styles.quickCardCompact,
                    {
                      backgroundColor: pressed ? theme.surface2 : theme.surface,
                      borderColor: theme.border,
                    },
                  ]}
                >
                  <Text
                    numberOfLines={2}
                    style={[styles.quickTitle, { color: theme.text }]}
                  >
                    {card.title}
                  </Text>
                  <Text
                    numberOfLines={1}
                    ellipsizeMode="tail"
                    style={[styles.quickSub, { color: theme.text2 }]}
                  >
                    {CATEGORY_LABELS[card.category] ?? card.summary}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: {
    flexGrow: 1,
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingTop: 10,
    paddingBottom: 20,
  },
  containerCompact: {
    paddingTop: 6,
    paddingBottom: 14,
  },
  headerBlock: {
    paddingTop: 2,
  },
  heading: {
    fontSize: 30,
    fontWeight: "700",
    letterSpacing: -0.6,
    lineHeight: 36,
  },
  headingCompact: {
    fontSize: 28,
    lineHeight: 34,
  },
  heroWrap: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 24,
  },
  heroWrapCompact: {
    paddingVertical: 14,
  },
  heroWrapVeryCompact: {
    paddingVertical: 8,
  },
  micSlot: {
    width: 112,
    height: 112,
    alignItems: "center",
    justifyContent: "center",
  },
  micSlotCompact: {
    width: 100,
    height: 100,
  },
  micHalo: {
    position: "absolute",
    width: 112,
    height: 112,
    borderRadius: 56,
  },
  micHaloCompact: {
    width: 100,
    height: 100,
    borderRadius: 50,
  },
  micCircle: {
    width: 112,
    height: 112,
    borderRadius: 56,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000",
    shadowOpacity: 0.25,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 8 },
    elevation: 8,
  },
  micCircleCompact: {
    width: 100,
    height: 100,
    borderRadius: 50,
  },
  micHint: {
    fontSize: 14,
    fontWeight: "500",
    marginTop: 12,
    textAlign: "center",
  },
  micHintCompact: {
    marginTop: 10,
  },
  transcriptPill: {
    marginTop: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 14,
    borderWidth: 1,
    maxWidth: "94%",
  },
  transcriptPillCompact: {
    marginTop: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  transcriptText: {
    fontSize: 14,
    fontWeight: "500",
    lineHeight: 19,
    textAlign: "center",
  },
  bottomStack: {
    gap: 16,
  },
  bottomStackCompact: {
    gap: 12,
  },
  inputBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 999,
    borderWidth: 1,
    paddingLeft: 16,
    paddingRight: 6,
    paddingVertical: 5,
  },
  input: {
    flex: 1,
    minWidth: 0,
    fontSize: 15,
    paddingVertical: 7,
  },
  sendBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  quickSection: {
    gap: 10,
  },
  quickHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 2,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: "600",
    letterSpacing: 0.8,
  },
  allLink: {
    fontSize: 13,
    fontWeight: "600",
    flexShrink: 0,
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
  },
  quickCard: {
    flexBasis: "47%",
    flexGrow: 1,
    minWidth: 0,
    borderRadius: 18,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 14,
    justifyContent: "space-between",
    gap: 8,
  },
  quickCardCompact: {
    paddingHorizontal: 12,
    paddingVertical: 12,
    gap: 6,
  },
  quickTitle: {
    fontSize: 14,
    fontWeight: "600",
    lineHeight: 20,
    letterSpacing: -0.15,
  },
  quickSub: {
    fontSize: 12,
    fontWeight: "500",
    lineHeight: 16,
  },
});
