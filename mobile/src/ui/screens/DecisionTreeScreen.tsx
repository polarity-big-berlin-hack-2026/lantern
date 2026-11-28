import React, { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import type { DecisionNode, EmergencyPlanCard } from "../../types/contracts";
import type { TtsAdapter } from "../../speech/ttsAdapter";
import {
  canGoBack,
  createTreeSession,
  getCurrentNode,
  getStepNumber,
  goBack,
  isTerminalNode,
  jumpToHistoryIndex,
  restartTree,
  selectOption,
  shouldPromptEmergencyCall,
  type TreeSession,
} from "../../engine/decisionTree";
import type { LanternTheme } from "../theme";

interface DecisionTreeScreenProps {
  theme: LanternTheme;
  tts: TtsAdapter;
  matchedCards: EmergencyPlanCard[];
  initialCard: EmergencyPlanCard;
  userQuery?: string;
  emergencyNumber: string;
  autoSpeakSteps: boolean;
  onToggleAutoSpeak: (enabled: boolean) => void;
  onExit: () => void;
  onPressEmergency: () => void;
  onSwitchCard: (card: EmergencyPlanCard) => void;
}

function formatSeconds(total: number): string {
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s < 10 ? "0" : ""}${s}`;
}

function buildSpeechScript(node: DecisionNode): string {
  const parts = [node.headline.trim(), node.instruction.trim()];
  if (node.warning?.trim()) {
    parts.push(`Warning: ${node.warning.trim()}`);
  }
  return parts.join(". ");
}

export function DecisionTreeScreen({
  theme,
  tts,
  matchedCards,
  initialCard,
  userQuery,
  emergencyNumber,
  autoSpeakSteps,
  onToggleAutoSpeak,
  onExit,
  onPressEmergency,
  onSwitchCard,
}: DecisionTreeScreenProps) {
  const [session, setSession] = useState<TreeSession>(() =>
    createTreeSession(initialCard)
  );
  const [showDoNot, setShowDoNot] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const scrollRef = useRef<ScrollView>(null);

  const node = getCurrentNode(session);
  const terminal = isTerminalNode(session);
  const showSos = shouldPromptEmergencyCall(session);
  const stepNum = getStepNumber(session);

  const stopSpeech = useCallback(() => {
    tts.stop();
    setIsSpeaking(false);
  }, [tts]);

  const speakNode = useCallback(
    (targetNode: DecisionNode) => {
      tts.stop();
      setIsSpeaking(true);
      tts.speak(buildSpeechScript(targetNode), {
        onDone: () => setIsSpeaking(false),
        onStopped: () => setIsSpeaking(false),
        onError: () => setIsSpeaking(false),
      });
    },
    [tts]
  );

  // Stop speech cleanly on unmount
  useEffect(() => {
    return () => {
      tts.stop();
    };
  }, [tts]);

  // Reset tree whenever active card changes
  useEffect(() => {
    stopSpeech();
    setSession(createTreeSession(initialCard));
    setShowDoNot(false);
  }, [initialCard.card_id, stopSpeech]);

  // Auto-read step aloud when autoSpeakSteps is ON; always stop previous speech on node change
  const hasCompletedTrail = session.completedSteps.length > 0;
  useEffect(() => {
    stopSpeech();
    if (autoSpeakSteps) {
      speakNode(node);
    }
    const t = setTimeout(() => {
      if (hasCompletedTrail) {
        scrollRef.current?.scrollToEnd({ animated: true });
      } else {
        scrollRef.current?.scrollTo({ y: 0, animated: false });
      }
    }, 90);
    return () => clearTimeout(t);
  }, [
    node.id,
    session.card.card_id,
    hasCompletedTrail,
    autoSpeakSteps,
    speakNode,
    stopSpeech,
  ]);

  // Countdown timer for nodes with timer_seconds
  const [remainingSec, setRemainingSec] = useState<number>(
    node.timer_seconds ?? 0
  );
  const [timerRunning, setTimerRunning] = useState(false);

  useEffect(() => {
    setRemainingSec(node.timer_seconds ?? 0);
    setTimerRunning(false);
  }, [node.id, node.timer_seconds]);

  useEffect(() => {
    if (!timerRunning || remainingSec <= 0) return;
    const id = setInterval(() => {
      setRemainingSec((prev) => {
        if (prev <= 1) {
          setTimerRunning(false);
          Haptics.notificationAsync(
            Haptics.NotificationFeedbackType.Success
          ).catch(() => {});
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(id);
  }, [timerRunning, remainingSec]);

  const handleBack = () => {
    stopSpeech();
    Haptics.selectionAsync().catch(() => {});
    if (canGoBack(session)) {
      setSession((s) => goBack(s));
    } else {
      onExit();
    }
  };

  const handleOption = (nextNodeId: string, label: string) => {
    stopSpeech();
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setSession((s) => selectOption(s, nextNodeId, label));
  };

  const handleToggleSpeakNow = () => {
    Haptics.selectionAsync().catch(() => {});
    if (isSpeaking) {
      stopSpeech();
    } else {
      speakNode(node);
    }
  };

  const handleToggleAutoVoice = () => {
    Haptics.selectionAsync().catch(() => {});
    const next = !autoSpeakSteps;
    onToggleAutoSpeak(next);
    if (!next) {
      stopSpeech();
    }
  };

  return (
    <ScrollView
      ref={scrollRef}
      style={styles.flex}
      contentContainerStyle={styles.container}
      showsVerticalScrollIndicator={false}
    >
      {/* Top Navigation Row */}
      <View style={styles.navRow}>
        <Pressable onPress={handleBack} style={styles.navBtn} hitSlop={10}>
          <Ionicons name="chevron-back" size={18} color={theme.blue} />
          <Text style={[styles.navText, { color: theme.blue }]}>
            {canGoBack(session) ? "Undo" : "New"}
          </Text>
        </Pressable>

        <View style={styles.navRightGroup}>
          <Pressable
            onPress={handleToggleAutoVoice}
            hitSlop={8}
            style={[
              styles.voiceTogglePill,
              {
                backgroundColor: autoSpeakSteps ? theme.blue : theme.surface,
                borderColor: autoSpeakSteps ? theme.blue : theme.border,
              },
            ]}
          >
            <Ionicons
              name={autoSpeakSteps ? "volume-high" : "volume-mute"}
              size={14}
              color={autoSpeakSteps ? "#FFFFFF" : theme.text2}
            />
            <Text
              style={[
                styles.voiceToggleText,
                { color: autoSpeakSteps ? "#FFFFFF" : theme.text2 },
              ]}
            >
              Auto voice
            </Text>
          </Pressable>

          {canGoBack(session) && (
            <Pressable
              onPress={() => {
                stopSpeech();
                setSession((s) => restartTree(s));
              }}
              hitSlop={10}
            >
              <Text style={[styles.navText, { color: theme.text2 }]}>
                Reset
              </Text>
            </Pressable>
          )}
        </View>
      </View>

      {/* Compact User Query Bubble (Option B context) */}
      {!!userQuery?.trim() && (
        <View
          style={[styles.queryBubble, { backgroundColor: theme.surface2 }]}
        >
          <Text
            numberOfLines={2}
            style={[styles.queryText, { color: theme.text2 }]}
          >
            “{userQuery.trim()}”
          </Text>
        </View>
      )}

      {/* Multi-Card Switcher Pills */}
      {matchedCards.length > 1 && (
        <ScrollView
          horizontal
          style={styles.switcherScroll}
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.switcherRow}
        >
          {matchedCards.map((c) => {
            const active = c.card_id === session.card.card_id;
            return (
              <Pressable
                key={c.card_id}
                onPress={() => onSwitchCard(c)}
                style={[
                  styles.switcherPill,
                  {
                    backgroundColor: active ? theme.blue : theme.surface,
                    borderColor: active ? theme.blue : theme.border,
                  },
                ]}
              >
                <Text
                  numberOfLines={1}
                  style={[
                    styles.switcherText,
                    { color: active ? "#FFFFFF" : theme.text },
                  ]}
                >
                  {c.title}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      )}

      {/* Emergency SOS Banner */}
      {showSos && (
        <Pressable
          onPress={onPressEmergency}
          style={({ pressed }) => [
            styles.sosBanner,
            { backgroundColor: theme.red, opacity: pressed ? 0.88 : 1 },
          ]}
        >
          <View style={styles.sosBannerLeft}>
            <Ionicons name="call" size={18} color="#FFFFFF" />
            <Text style={styles.sosBannerText}>
              Call {emergencyNumber} immediately
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={16} color="#FFFFFF" />
        </Pressable>
      )}

      {/* Card Title Subtitle */}
      <Text style={[styles.cardMeta, { color: theme.text2 }]}>
        {session.card.title}
      </Text>

      {/* Option B: Collapsed Completed Steps Trail */}
      {session.completedSteps.length > 0 && (
        <View style={styles.trailStack}>
          {session.completedSteps.map((step, idx) => {
            const doneNode = session.card.decision_tree.nodes[step.nodeId];
            if (!doneNode) return null;
            return (
              <Pressable
                key={`${step.nodeId}-${idx}`}
                onPress={() => {
                  stopSpeech();
                  Haptics.selectionAsync().catch(() => {});
                  setSession((s) => jumpToHistoryIndex(s, idx));
                }}
                style={({ pressed }) => [
                  styles.trailRow,
                  {
                    backgroundColor: theme.surface,
                    borderColor: theme.border,
                    opacity: pressed ? 0.55 : 0.78,
                  },
                ]}
              >
                <View style={styles.trailLeft}>
                  <Ionicons
                    name="checkmark-circle"
                    size={16}
                    color={theme.green}
                  />
                  <Text
                    numberOfLines={1}
                    style={[styles.trailHeadline, { color: theme.text }]}
                  >
                    {doneNode.headline}
                  </Text>
                </View>
                <View
                  style={[
                    styles.trailAnswerPill,
                    { backgroundColor: theme.surface2 },
                  ]}
                >
                  <Text
                    numberOfLines={1}
                    style={[styles.trailAnswerText, { color: theme.text2 }]}
                  >
                    {step.chosenLabel}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>
      )}

      {/* Option B: Prominent Active Step Card with Built-In Text-to-Voice */}
      <View
        style={[
          styles.stepCard,
          {
            backgroundColor: theme.surface,
            borderColor: terminal ? theme.green : theme.blue,
          },
        ]}
      >
        <View style={styles.stepTopRow}>
          <View style={styles.stepBadgeRow}>
            {terminal ? (
              <View
                style={[
                  styles.terminalBadge,
                  { backgroundColor: theme.greenSoft },
                ]}
              >
                <Ionicons
                  name="checkmark-circle"
                  size={13}
                  color={theme.green}
                />
                <Text style={[styles.terminalText, { color: theme.green }]}>
                  Final Step
                </Text>
              </View>
            ) : (
              <Text style={[styles.nowLabel, { color: theme.blue }]}>
                NOW · STEP {stepNum}
              </Text>
            )}
          </View>

          {/* One-Tap Text-to-Voice Read Aloud Button */}
          <Pressable
            onPress={handleToggleSpeakNow}
            hitSlop={8}
            style={({ pressed }) => [
              styles.speakBtn,
              {
                backgroundColor: isSpeaking ? theme.blue : theme.surface2,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            <Ionicons
              name={isSpeaking ? "stop" : "volume-high"}
              size={14}
              color={isSpeaking ? "#FFFFFF" : theme.text}
            />
            <Text
              style={[
                styles.speakBtnText,
                { color: isSpeaking ? "#FFFFFF" : theme.text },
              ]}
            >
              {isSpeaking ? "Stop" : "Listen"}
            </Text>
          </Pressable>
        </View>

        <Text style={[styles.headline, { color: theme.text }]}>
          {node.headline}
        </Text>
        <Text style={[styles.instruction, { color: theme.text2 }]}>
          {node.instruction}
        </Text>

        {/* Optional Warning Callout */}
        {!!node.warning && (
          <View
            style={[styles.warningBox, { backgroundColor: theme.amberSoft }]}
          >
            <Ionicons name="warning" size={16} color={theme.amber} />
            <Text style={[styles.warningText, { color: theme.text }]}>
              {node.warning}
            </Text>
          </View>
        )}

        {/* Optional Countdown Timer */}
        {!!node.timer_seconds && (
          <View
            style={[styles.timerBox, { backgroundColor: theme.surface2 }]}
          >
            <View style={styles.timerMeta}>
              <Text style={[styles.timerLabel, { color: theme.text2 }]}>
                TIMER
              </Text>
              <Text style={[styles.timerValue, { color: theme.text }]}>
                {formatSeconds(remainingSec)}
              </Text>
            </View>
            <View style={styles.timerActions}>
              <Pressable
                onPress={() => {
                  if (remainingSec === 0) setRemainingSec(node.timer_seconds!);
                  setTimerRunning((r) => !r);
                }}
                style={[styles.timerBtn, { backgroundColor: theme.blue }]}
              >
                <Text style={styles.timerBtnText}>
                  {timerRunning
                    ? "Pause"
                    : remainingSec === 0
                    ? "Restart"
                    : "Start"}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  setTimerRunning(false);
                  setRemainingSec(node.timer_seconds!);
                }}
                style={[
                  styles.timerResetBtn,
                  { backgroundColor: theme.surface3 },
                ]}
              >
                <Ionicons name="refresh" size={16} color={theme.text} />
              </Pressable>
            </View>
          </View>
        )}

        {/* Large Thumb-Friendly Options Inside Active Card */}
        {!terminal && node.options && node.options.length > 0 && (
          <View style={styles.optionsStack}>
            {node.options.map((opt) => {
              const isDanger = opt.style === "danger";
              const isPrimary = !opt.style || opt.style === "primary";
              const bg = isDanger
                ? theme.red
                : isPrimary
                ? theme.blue
                : theme.surface2;
              const fg = isDanger || isPrimary ? "#FFFFFF" : theme.text;

              return (
                <Pressable
                  key={`${opt.next_node_id}-${opt.label}`}
                  onPress={() => handleOption(opt.next_node_id, opt.label)}
                  style={({ pressed }) => [
                    styles.optionBtn,
                    {
                      backgroundColor: bg,
                      borderColor: isDanger || isPrimary ? bg : theme.border,
                      opacity: pressed ? 0.82 : 1,
                    },
                  ]}
                >
                  <Text style={[styles.optionText, { color: fg }]}>
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        )}

        {/* Terminal Actions */}
        {terminal && (
          <View style={styles.optionsStack}>
            <Pressable
              onPress={() => {
                stopSpeech();
                setSession((s) => restartTree(s));
              }}
              style={({ pressed }) => [
                styles.optionBtn,
                {
                  backgroundColor: theme.surface2,
                  borderColor: theme.border,
                  opacity: pressed ? 0.8 : 1,
                },
              ]}
            >
              <Text style={[styles.optionText, { color: theme.text }]}>
                Review Steps Again
              </Text>
            </Pressable>
            <Pressable
              onPress={() => {
                stopSpeech();
                onExit();
              }}
              style={({ pressed }) => [
                styles.optionBtn,
                {
                  backgroundColor: theme.blue,
                  borderColor: theme.blue,
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            >
              <Text style={[styles.optionText, { color: "#FFFFFF" }]}>
                Done · Back to Help
              </Text>
            </Pressable>
          </View>
        )}
      </View>

      {/* Collapsible "Do Not" Safety Warnings */}
      {session.card.do_not && session.card.do_not.length > 0 && (
        <View
          style={[
            styles.doNotCard,
            { backgroundColor: theme.surface, borderColor: theme.border },
          ]}
        >
          <Pressable
            onPress={() => setShowDoNot((v) => !v)}
            style={styles.doNotHeader}
          >
            <View style={styles.doNotHeaderLeft}>
              <Ionicons name="ban" size={16} color={theme.red} />
              <Text style={[styles.doNotTitle, { color: theme.text }]}>
                Do Not ({session.card.do_not.length})
              </Text>
            </View>
            <Ionicons
              name={showDoNot ? "chevron-up" : "chevron-down"}
              size={16}
              color={theme.text3}
            />
          </Pressable>
          {showDoNot && (
            <View style={[styles.doNotBody, { borderTopColor: theme.border }]}>
              {session.card.do_not.map((item, idx) => (
                <Text
                  key={idx}
                  style={[styles.doNotItem, { color: theme.text2 }]}
                >
                  • {item}
                </Text>
              ))}
            </View>
          )}
        </View>
      )}

      {/* Subtle Authoritative Sources Footer */}
      {session.card.sources.length > 0 && (
        <Text style={[styles.sources, { color: theme.text3 }]}>
          Source: {session.card.sources.map((s) => s.name).join(" · ")}
        </Text>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: {
    paddingHorizontal: 16,
    paddingTop: 4,
    paddingBottom: 24,
    gap: 10,
  },
  navRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  navBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    flexShrink: 0,
  },
  navRightGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    flexShrink: 1,
  },
  navText: {
    fontSize: 15,
    fontWeight: "600",
  },
  voiceTogglePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
    flexShrink: 0,
  },
  voiceToggleText: {
    fontSize: 12,
    fontWeight: "600",
  },
  queryBubble: {
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  queryText: {
    fontSize: 13,
    lineHeight: 18,
  },
  switcherScroll: {
    flexGrow: 0,
  },
  switcherRow: {
    gap: 8,
    paddingVertical: 2,
  },
  switcherPill: {
    flexShrink: 0,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    maxWidth: 220,
  },
  switcherText: {
    fontSize: 12,
    fontWeight: "600",
  },
  sosBanner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  sosBannerLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  sosBannerText: {
    flexShrink: 1,
    color: "#FFFFFF",
    fontSize: 15,
    fontWeight: "700",
  },
  cardMeta: {
    fontSize: 13,
    fontWeight: "500",
    paddingHorizontal: 2,
  },
  trailStack: {
    gap: 6,
  },
  trailRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 14,
    borderWidth: 1,
  },
  trailLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  trailHeadline: {
    flex: 1,
    minWidth: 0,
    fontSize: 13,
    fontWeight: "600",
  },
  trailAnswerPill: {
    flexShrink: 0,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    maxWidth: 128,
  },
  trailAnswerText: {
    fontSize: 11,
    fontWeight: "600",
  },
  stepCard: {
    borderRadius: 20,
    borderWidth: 1.5,
    padding: 16,
    gap: 10,
  },
  stepTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  stepBadgeRow: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 1,
    minWidth: 0,
  },
  nowLabel: {
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 0.7,
  },
  terminalBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  terminalText: {
    fontSize: 11,
    fontWeight: "700",
  },
  speakBtn: {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 999,
  },
  speakBtnText: {
    fontSize: 12,
    fontWeight: "600",
  },
  headline: {
    fontSize: 21,
    fontWeight: "700",
    letterSpacing: -0.4,
    lineHeight: 26,
  },
  instruction: {
    fontSize: 15,
    lineHeight: 22,
  },
  warningBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 9,
    padding: 11,
    borderRadius: 12,
  },
  warningText: {
    flex: 1,
    minWidth: 0,
    fontSize: 14,
    lineHeight: 19,
    fontWeight: "500",
  },
  timerBox: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    padding: 12,
    borderRadius: 14,
    marginTop: 2,
  },
  timerMeta: {
    flexShrink: 1,
    minWidth: 0,
  },
  timerLabel: {
    fontSize: 11,
    fontWeight: "600",
    letterSpacing: 0.6,
  },
  timerValue: {
    fontSize: 26,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  timerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexShrink: 0,
  },
  timerBtn: {
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 12,
  },
  timerBtnText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "700",
  },
  timerResetBtn: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  optionsStack: {
    gap: 8,
    marginTop: 4,
  },
  optionBtn: {
    minHeight: 48,
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  optionText: {
    flexShrink: 1,
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600",
    textAlign: "center",
  },
  doNotCard: {
    borderRadius: 16,
    borderWidth: 1,
    overflow: "hidden",
  },
  doNotHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  doNotHeaderLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  doNotTitle: {
    flexShrink: 1,
    fontSize: 14,
    fontWeight: "600",
  },
  doNotBody: {
    borderTopWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 7,
  },
  doNotItem: {
    fontSize: 13,
    lineHeight: 19,
  },
  sources: {
    fontSize: 11,
    textAlign: "center",
    paddingHorizontal: 8,
    paddingTop: 4,
  },
});
