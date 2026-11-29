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
import type {
  SttAdapter,
  SttCapabilities,
  SttState,
} from "../../speech/sttAdapter";
import type { LanternTheme } from "../theme";

interface HelpHomeScreenProps {
  theme: LanternTheme;
  quickCards?: EmergencyPlanCard[];
  totalCardCount?: number;
  isRouting: boolean;
  onSubmitMessage: (text: string) => void;
  onSelectCard?: (card: EmergencyPlanCard) => void;
  onBrowseAll?: () => void;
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
  isRouting,
  onSubmitMessage,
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

        {/* Bottom Section: Single-line Input Pill */}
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
                if (isVoiceActive) abortVoice();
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
    paddingTop: 14,
    paddingBottom: 24,
  },
  containerCompact: {
    paddingTop: 8,
    paddingBottom: 18,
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
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 24,
  },
  heroWrapCompact: {
    paddingVertical: 16,
  },
  heroWrapVeryCompact: {
    paddingVertical: 10,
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
    marginTop: 14,
    textAlign: "center",
  },
  micHintCompact: {
    marginTop: 11,
  },
  transcriptPill: {
    marginTop: 12,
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
    gap: 14,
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
});
