import React, { useRef, useState } from "react";
import {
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
import type { LanternTheme } from "../theme";

interface HelpHomeScreenProps {
  theme: LanternTheme;
  quickCards: EmergencyPlanCard[];
  totalCardCount: number;
  isRouting: boolean;
  onSubmitMessage: (text: string) => void;
  onSelectCard: (card: EmergencyPlanCard) => void;
  onBrowseAll: () => void;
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
}: HelpHomeScreenProps) {
  const [text, setText] = useState("");
  const [voiceActive, setVoiceActive] = useState(false);
  const inputRef = useRef<TextInput>(null);
  const { height } = useWindowDimensions();

  // Adapt vertical breathing room gracefully for shorter laptop simulator viewports (~640–760px)
  const isCompactHeight = height < 780;
  const isVeryCompactHeight = height < 710;

  const handleSend = (overrideText?: string) => {
    const raw = typeof overrideText === "string" ? overrideText : text;
    const trimmed = raw.trim();
    if (!trimmed || isRouting) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    onSubmitMessage(trimmed);
    setText("");
  };

  const handleVoiceTap = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    setVoiceActive((prev) => !prev);
    // Focus keyboard input with Android's built-in offline voice dictation key ready
    setTimeout(() => inputRef.current?.focus(), 120);
  };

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
          <Pressable
            onPress={handleVoiceTap}
            style={({ pressed }) => [
              styles.micCircle,
              isCompactHeight && styles.micCircleCompact,
              {
                backgroundColor: voiceActive ? theme.red : theme.blue,
                transform: [{ scale: pressed ? 0.96 : 1 }],
              },
            ]}
          >
            <Ionicons
              name={voiceActive ? "radio" : "mic"}
              size={isCompactHeight ? 36 : 40}
              color="#FFFFFF"
            />
          </Pressable>
          <Text
            style={[
              styles.micHint,
              isCompactHeight && styles.micHintCompact,
              { color: theme.text2 },
            ]}
          >
            {voiceActive
              ? "Use your keyboard mic or type below"
              : "Tap to speak"}
          </Text>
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
              onChangeText={setText}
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
              <Pressable onPress={onBrowseAll} hitSlop={8}>
                <Text style={[styles.allLink, { color: theme.blue }]}>
                  All {totalCardCount}
                </Text>
              </Pressable>
            </View>

            <View style={styles.grid}>
              {quickCards.map((card) => (
                <Pressable
                  key={card.card_id}
                  onPress={() => {
                    Haptics.selectionAsync().catch(() => {});
                    onSelectCard(card);
                  }}
                  style={({ pressed }) => [
                    styles.quickCard,
                    isCompactHeight && styles.quickCardCompact,
                    {
                      backgroundColor: theme.surface,
                      borderColor: theme.border,
                      opacity: pressed ? 0.78 : 1,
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
                    style={[styles.quickSub, { color: theme.text2 }]}
                  >
                    {card.summary}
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
    paddingHorizontal: 18,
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
    gap: 9,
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
    flexBasis: "47.5%",
    flexGrow: 1,
    minWidth: 0,
    borderRadius: 16,
    borderWidth: 1,
    padding: 13,
    gap: 3,
  },
  quickCardCompact: {
    padding: 11,
  },
  quickTitle: {
    fontSize: 14,
    fontWeight: "600",
    lineHeight: 19,
  },
  quickSub: {
    fontSize: 12,
    lineHeight: 16,
  },
});
