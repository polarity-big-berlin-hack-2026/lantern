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
  isStepEmergencyCallRecommended,
  isTerminalNode,
  jumpToHistoryIndex,
  restartTree,
  selectOption,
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
  exitLabel?: string;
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

function formatSourcesSummary(sources: EmergencyPlanCard["sources"]): string {
  const names: string[] = [];
  for (const source of sources) {
    const shortName = source.name.split(/\s+[\u2014\u2013|]\s+/)[0]?.trim();
    if (shortName && !names.includes(shortName)) {
      names.push(shortName);
    }
  }
  if (names.length === 0) return "";
  if (names.length <= 2) return names.join(" \u00B7 ");
  return `${names.slice(0, 2).join(" \u00B7 ")} +${names.length - 2} more`;
}

export function DecisionTreeScreen({
  theme,
  tts,
  matchedCards,
  initialCard,
  emergencyNumber,
  autoSpeakSteps,
  exitLabel = "New",
  onToggleAutoSpeak,
  onExit,
  onPressEmergency,
  onSwitchCard,
}: DecisionTreeScreenProps) {
  const [session, setSession] = useState<TreeSession>(() =>
    createTreeSession(initialCard)
  );
  const [showHistory, setShowHistory] = useState(false);
  const [showDoNot, setShowDoNot] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const scrollRef = useRef<ScrollView>(null);

  const node = getCurrentNode(session);
  const terminal = isTerminalNode(session);
  const showStepCallPill = isStepEmergencyCallRecommended(session);
  const stepNum = getStepNumber(session);
  const completedCount = session.completedSteps.length;
  const sourcesSummary = formatSourcesSummary(session.card.sources);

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
    setShowHistory(false);
    setShowDoNot(false);
  }, [initialCard.card_id, stopSpeech]);

  // Auto-read step aloud when autoSpeakSteps is ON; reset scroll cleanly to top on every step change
  useEffect(() => {
    stopSpeech();
    setShowHistory(false);
    if (autoSpeakSteps) {
      speakNode(node);
    }
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [node.id, session.card.card_id, autoSpeakSteps, speakNode, stopSpeech]);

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
    <View style={styles.flex}>
      {/* Pinned Sub-Navigation Bar (always accessible, never clipped by scroll) */}
      <View style={[styles.navRow, { backgroundColor: theme.bg }]}>
        <Pressable
          onPress={handleBack}
          style={({ pressed }) => [
            styles.navBtn,
            { opacity: pressed ? 0.6 : 1 },
          ]}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={
            canGoBack(session) ? "Undo previous step" : `Back to ${exitLabel}`
          }
        >
          <Ionicons name="chevron-back" size={18} color={theme.blue} />
          <Text style={[styles.navText, { color: theme.blue }]}>
            {canGoBack(session) ? "Undo" : exitLabel}
          </Text>
        </Pressable>

        <View style={styles.navRightGroup}>
          {canGoBack(session) && (
            <Pressable
              onPress={() => {
                stopSpeech();
                Haptics.selectionAsync().catch(() => {});
                setShowHistory(false);
                setShowDoNot(false);
                setSession((s) => restartTree(s));
              }}
              hitSlop={10}
              style={({ pressed }) => ({ opacity: pressed ? 0.55 : 1 })}
              accessibilityRole="button"
              accessibilityLabel="Restart steps"
            >
              <Text style={[styles.resetText, { color: theme.text2 }]}>
                Reset
              </Text>
            </Pressable>
          )}

          <Pressable
            onPress={handleToggleAutoVoice}
            hitSlop={8}
            accessibilityRole="switch"
            accessibilityState={{ checked: autoSpeakSteps }}
            accessibilityLabel={
              autoSpeakSteps
                ? "Auto-read steps enabled"
                : "Auto-read steps disabled"
            }
            style={({ pressed }) => [
              styles.autoVoiceBtn,
              {
                backgroundColor: autoSpeakSteps
                  ? theme.surface2
                  : "transparent",
                opacity: pressed ? 0.65 : 1,
              },
            ]}
          >
            <Ionicons
              name={autoSpeakSteps ? "volume-high" : "volume-mute"}
              size={16}
              color={autoSpeakSteps ? theme.blue : theme.text3}
            />
          </Pressable>
        </View>
      </View>

      <ScrollView
        ref={scrollRef}
        style={styles.flex}
        contentContainerStyle={styles.container}
        showsVerticalScrollIndicator={false}
      >
        {/* Slim Multi-Card Switcher (only when multiple protocols matched) */}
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
                  onPress={() => {
                    Haptics.selectionAsync().catch(() => {});
                    onSwitchCard(c);
                  }}
                  style={({ pressed }) => [
                    styles.switcherPill,
                    {
                      backgroundColor: active ? theme.surface2 : "transparent",
                      borderColor: theme.border,
                      opacity: pressed ? 0.72 : 1,
                    },
                  ]}
                >
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.switcherText,
                      {
                        color: active ? theme.blue : theme.text2,
                        fontWeight: active ? "600" : "500",
                      },
                    ]}
                  >
                    {c.title}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        )}

        {/* Calm Card Title */}
        <Text
          numberOfLines={2}
          style={[styles.cardTitle, { color: theme.text2 }]}
        >
          {session.card.title}
        </Text>

        {/* Collapsible Completed Steps Summary (collapsed by default) */}
        {completedCount > 0 && (
          <View
            style={[
              styles.historyCard,
              { backgroundColor: theme.surface, borderColor: theme.border },
            ]}
          >
            <Pressable
              onPress={() => {
                Haptics.selectionAsync().catch(() => {});
                setShowHistory((v) => !v);
              }}
              style={({ pressed }) => [
                styles.historyHeader,
                { opacity: pressed ? 0.7 : 1 },
              ]}
              accessibilityRole="button"
              accessibilityState={{ expanded: showHistory }}
            >
              <View style={styles.historyHeaderLeft}>
                <Ionicons
                  name="checkmark-circle"
                  size={16}
                  color={theme.green}
                />
                <Text style={[styles.historyHeaderText, { color: theme.text2 }]}>
                  {completedCount === 1
                    ? "1 previous step"
                    : `${completedCount} previous steps`}
                </Text>
              </View>
              <Ionicons
                name={showHistory ? "chevron-up" : "chevron-down"}
                size={15}
                color={theme.text3}
              />
            </Pressable>

            {showHistory && (
              <View
                style={[styles.historyList, { borderTopColor: theme.border }]}
              >
                {session.completedSteps.map((step, idx) => {
                  const doneNode =
                    session.card.decision_tree.nodes[step.nodeId];
                  if (!doneNode) return null;
                  return (
                    <React.Fragment key={`${step.nodeId}-${idx}`}>
                      {idx > 0 && (
                        <View
                          style={[
                            styles.insetDivider,
                            { backgroundColor: theme.border },
                          ]}
                        />
                      )}
                      <Pressable
                        onPress={() => {
                          stopSpeech();
                          Haptics.selectionAsync().catch(() => {});
                          setShowHistory(false);
                          setSession((s) => jumpToHistoryIndex(s, idx));
                        }}
                        style={({ pressed }) => [
                          styles.historyRow,
                          { opacity: pressed ? 0.6 : 1 },
                        ]}
                      >
                        <Ionicons
                          name="checkmark-circle"
                          size={14}
                          color={theme.green}
                          style={styles.historyRowIcon}
                        />
                        <View style={styles.historyRowBody}>
                          <Text
                            style={[
                              styles.historyRowHeadline,
                              { color: theme.text },
                            ]}
                          >
                            {`Step ${idx + 1} \u00B7 ${doneNode.headline}`}
                          </Text>
                          <Text
                            style={[
                              styles.historyRowChoice,
                              { color: theme.text2 },
                            ]}
                          >
                            {step.chosenLabel}
                          </Text>
                        </View>
                        <Ionicons
                          name="chevron-forward"
                          size={14}
                          color={theme.text3}
                          style={styles.historyRowChevron}
                        />
                      </Pressable>
                    </React.Fragment>
                  );
                })}
              </View>
            )}
          </View>
        )}

        {/* Calm, Spacious Active Step Card */}
        <View
          style={[
            styles.stepCard,
            {
              backgroundColor: theme.surface,
              borderColor: theme.border,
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
                <Text style={[styles.stepEyebrow, { color: theme.text3 }]}>
                  STEP {stepNum}
                </Text>
              )}
            </View>

            {/* Quiet Minimal Read-Aloud Chip */}
            <Pressable
              onPress={handleToggleSpeakNow}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={
                isSpeaking ? "Stop reading step aloud" : "Listen to this step"
              }
              style={({ pressed }) => [
                styles.speakBtn,
                {
                  backgroundColor: isSpeaking ? theme.blue : theme.surface2,
                  opacity: pressed ? 0.78 : 1,
                },
              ]}
            >
              <Ionicons
                name={isSpeaking ? "stop" : "volume-high"}
                size={13}
                color={isSpeaking ? "#FFFFFF" : theme.text2}
              />
              <Text
                style={[
                  styles.speakBtnText,
                  { color: isSpeaking ? "#FFFFFF" : theme.text2 },
                ]}
              >
                {isSpeaking ? "Stop" : "Listen"}
              </Text>
            </Pressable>
          </View>

          <View style={styles.copyGroup}>
            <Text style={[styles.headline, { color: theme.text }]}>
              {node.headline}
            </Text>
            <Text style={[styles.instruction, { color: theme.text2 }]}>
              {node.instruction}
            </Text>
          </View>

          {/* Compact Inline Emergency Call Pill - ONLY when this step explicitly prompts calling */}
          {showStepCallPill && (
            <Pressable
              onPress={onPressEmergency}
              accessibilityRole="button"
              accessibilityLabel={`Call emergency ${emergencyNumber}`}
              style={({ pressed }) => [
                styles.inlineCallPill,
                {
                  backgroundColor: theme.redSoft,
                  borderColor: theme.redSoft,
                  opacity: pressed ? 0.76 : 1,
                },
              ]}
            >
              <Ionicons name="call" size={14} color={theme.red} />
              <Text style={[styles.inlineCallText, { color: theme.red }]}>
                Call {emergencyNumber}
              </Text>
            </Pressable>
          )}

          {/* Sleek Left-Accent Caution Strip */}
          {!!node.warning && (
            <View
              style={[styles.warningBox, { backgroundColor: theme.amberSoft }]}
            >
              <View
                style={[styles.warningAccent, { backgroundColor: theme.amber }]}
              />
              <View style={styles.warningContent}>
                <Ionicons
                  name="warning"
                  size={15}
                  color={theme.amber}
                  style={styles.warningIcon}
                />
                <Text style={[styles.warningText, { color: theme.text }]}>
                  {node.warning}
                </Text>
              </View>
            </View>
          )}

          {/* Countdown Timer */}
          {!!node.timer_seconds && (
            <View
              style={[styles.timerBox, { backgroundColor: theme.surface2 }]}
            >
              <View style={styles.timerMeta}>
                <Text style={[styles.timerLabel, { color: theme.text3 }]}>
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
                  style={({ pressed }) => [
                    styles.timerBtn,
                    {
                      backgroundColor: theme.blue,
                      opacity: pressed ? 0.84 : 1,
                    },
                  ]}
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
                  accessibilityRole="button"
                  accessibilityLabel="Reset timer"
                  style={({ pressed }) => [
                    styles.timerResetBtn,
                    {
                      backgroundColor: theme.surface3,
                      opacity: pressed ? 0.75 : 1,
                    },
                  ]}
                >
                  <Ionicons name="refresh" size={16} color={theme.text} />
                </Pressable>
              </View>
            </View>
          )}

          {/* Panic-Ergonomic Decision Options */}
          {!terminal && node.options && node.options.length > 0 && (
            <View style={styles.optionsStack}>
              {node.options.map((opt) => {
                const isDanger = opt.style === "danger";
                const isPrimary = !opt.style || opt.style === "primary";

                return (
                  <Pressable
                    key={`${opt.next_node_id}-${opt.label}`}
                    onPress={() => handleOption(opt.next_node_id, opt.label)}
                    style={({ pressed }) => [
                      styles.optionBtn,
                      isPrimary && { backgroundColor: theme.blue },
                      isDanger && {
                        backgroundColor: theme.redSoft,
                        borderWidth: 1,
                        borderColor: theme.redSoft,
                      },
                      !isPrimary &&
                        !isDanger && { backgroundColor: theme.surface2 },
                      { opacity: pressed ? 0.8 : 1 },
                    ]}
                  >
                    <Text
                      style={[
                        styles.optionText,
                        {
                          color: isPrimary
                            ? "#FFFFFF"
                            : isDanger
                            ? theme.red
                            : theme.text,
                          fontWeight: isDanger ? "700" : "600",
                        },
                      ]}
                    >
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
                  Haptics.selectionAsync().catch(() => {});
                  setShowHistory(false);
                  setShowDoNot(false);
                  setSession((s) => restartTree(s));
                }}
                style={({ pressed }) => [
                  styles.optionBtn,
                  {
                    backgroundColor: theme.surface2,
                    opacity: pressed ? 0.78 : 1,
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
                  Haptics.selectionAsync().catch(() => {});
                  onExit();
                }}
                style={({ pressed }) => [
                  styles.optionBtn,
                  {
                    backgroundColor: theme.blue,
                    opacity: pressed ? 0.84 : 1,
                  },
                ]}
              >
                <Text style={[styles.optionText, { color: "#FFFFFF" }]}>
                  {"Done \u00B7 Back to Help"}
                </Text>
              </Pressable>
            </View>
          )}
        </View>

        {/* Low-Chrome Collapsible "Do Not" Disclosure */}
        {session.card.do_not && session.card.do_not.length > 0 && (
          <View
            style={[
              styles.doNotCard,
              { backgroundColor: theme.surface, borderColor: theme.border },
            ]}
          >
            <Pressable
              onPress={() => {
                Haptics.selectionAsync().catch(() => {});
                setShowDoNot((v) => !v);
              }}
              style={({ pressed }) => [
                styles.doNotHeader,
                { opacity: pressed ? 0.7 : 1 },
              ]}
              accessibilityRole="button"
              accessibilityState={{ expanded: showDoNot }}
            >
              <View style={styles.doNotHeaderLeft}>
                <Ionicons name="ban" size={14} color={theme.red} />
                <Text style={[styles.doNotTitle, { color: theme.text2 }]}>
                  Do Not ({session.card.do_not.length})
                </Text>
              </View>
              <Ionicons
                name={showDoNot ? "chevron-up" : "chevron-down"}
                size={15}
                color={theme.text3}
              />
            </Pressable>
            {showDoNot && (
              <View
                style={[styles.doNotBody, { borderTopColor: theme.border }]}
              >
                {session.card.do_not.map((item, idx) => (
                  <Text
                    key={idx}
                    style={[styles.doNotItem, { color: theme.text2 }]}
                  >
                    {`\u2022 ${item}`}
                  </Text>
                ))}
              </View>
            )}
          </View>
        )}

        {/* Concise Single-Line Sources Footer */}
        {!!sourcesSummary && (
          <Text
            numberOfLines={1}
            ellipsizeMode="tail"
            style={[styles.sources, { color: theme.text3 }]}
          >
            Source: {sourcesSummary}
          </Text>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  navRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingTop: 2,
    paddingBottom: 10,
    gap: 8,
  },
  navBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    flexShrink: 0,
  },
  navText: {
    fontSize: 15,
    fontWeight: "600",
  },
  navRightGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flexShrink: 0,
  },
  resetText: {
    fontSize: 14,
    fontWeight: "500",
  },
  autoVoiceBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  container: {
    paddingHorizontal: 20,
    paddingTop: 4,
    paddingBottom: 28,
    gap: 12,
  },
  switcherScroll: {
    flexGrow: 0,
  },
  switcherRow: {
    gap: 8,
    paddingVertical: 1,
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
    fontSize: 12.5,
  },
  cardTitle: {
    fontSize: 14,
    fontWeight: "600",
    letterSpacing: -0.15,
    paddingHorizontal: 2,
  },
  historyCard: {
    borderRadius: 14,
    borderWidth: 1,
    overflow: "hidden",
  },
  historyHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  historyHeaderLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  historyHeaderText: {
    fontSize: 13.5,
    fontWeight: "500",
  },
  historyList: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  insetDivider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: 36,
  },
  historyRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  historyRowIcon: {
    marginTop: 3,
  },
  historyRowBody: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  historyRowHeadline: {
    fontSize: 13.5,
    fontWeight: "600",
    lineHeight: 19,
  },
  historyRowChoice: {
    fontSize: 12.5,
    lineHeight: 17,
  },
  historyRowChevron: {
    marginTop: 3,
  },
  stepCard: {
    borderRadius: 22,
    borderWidth: 1,
    padding: 20,
    gap: 14,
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
  stepEyebrow: {
    fontSize: 11.5,
    fontWeight: "600",
    letterSpacing: 0.8,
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
    fontSize: 11.5,
    fontWeight: "700",
  },
  speakBtn: {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  speakBtnText: {
    fontSize: 12,
    fontWeight: "600",
  },
  copyGroup: {
    gap: 8,
  },
  headline: {
    fontSize: 22,
    fontWeight: "700",
    letterSpacing: -0.45,
    lineHeight: 28,
  },
  instruction: {
    fontSize: 15.5,
    lineHeight: 23,
  },
  inlineCallPill: {
    alignSelf: "flex-start",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    minHeight: 36,
    borderRadius: 999,
    borderWidth: 1,
  },
  inlineCallText: {
    fontSize: 13.5,
    fontWeight: "700",
    letterSpacing: -0.1,
  },
  warningBox: {
    flexDirection: "row",
    borderRadius: 12,
    overflow: "hidden",
  },
  warningAccent: {
    width: 3,
    alignSelf: "stretch",
  },
  warningContent: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    paddingVertical: 10,
    paddingHorizontal: 12,
  },
  warningIcon: {
    marginTop: 2,
  },
  warningText: {
    flex: 1,
    minWidth: 0,
    fontSize: 13.5,
    lineHeight: 19,
    fontWeight: "500",
  },
  timerBox: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 14,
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
    gap: 10,
    marginTop: 4,
  },
  optionBtn: {
    minHeight: 52,
    borderRadius: 14,
    paddingHorizontal: 16,
    paddingVertical: 13,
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
    paddingHorizontal: 16,
    paddingVertical: 11,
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
    fontSize: 13.5,
    fontWeight: "500",
  },
  doNotBody: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 8,
  },
  doNotItem: {
    fontSize: 13.5,
    lineHeight: 19,
  },
  sources: {
    fontSize: 11.5,
    textAlign: "center",
    paddingHorizontal: 8,
    paddingTop: 4,
  },
});
