import React, { useState } from "react";
import {
  ActivityIndicator,
  Image,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import {
  BERLIN_BLACKOUT_NUMBERS,
  BERLIN_EMERGENCY_RADIO,
  BLACKOUT_COMM_NOTES,
  sanitizeTelNumber,
  type BlackoutPhoneEntry,
} from "../../data/blackoutInfo";
import type { LocalUserProfile } from "../../storage/localProfile";
import type { NativeModelProgress } from "../../engine/nativeModelManager";
import type { LanternTheme } from "../theme";

// Bundled offline dual-theme Berlin basemaps (zero runtime network calls)
// eslint-disable-next-line @typescript-eslint/no-var-requires
const BERLIN_DARK_MAP = require("../../../assets/maps/berlin-dark.png");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const BERLIN_LIGHT_MAP = require("../../../assets/maps/berlin-light.png");

export interface InfoScreenProps {
  theme: LanternTheme;
  profile: LocalUserProfile;
  cardCount: number;
  berlinMapPointCount: number;
  syncRevision: number;
  pendingTelemetry?: number;
  routerName: string;
  nativeModelProgress: NativeModelProgress | null;
  voiceEngineName: string;
  voiceInputLabel: string;
  canDownloadOfflineVoice?: boolean;
  isDownloadingOfflineVoice?: boolean;
  onDownloadOfflineVoice?: () => void;
  onRetryModelSync?: () => void;
  onClearNativeModel?: () => void;
  lastRouteSummary?: string;
  isSyncing: boolean;
  syncStatusMessage: string;
  onUpdateProfile?: (patch: Partial<LocalUserProfile>) => void;
  onSyncNow: () => void;
  onOpenMap: () => void;
  onPressEmergency?: () => void;
}

interface PreviewPin {
  id: string;
  left: `${number}%`;
  top: `${number}%`;
  colorKey: "red" | "amber" | "blue" | "green";
}

// Static visual landmark pins overlaid gently across central S-Ring Berlin
const MAP_PREVIEW_PINS: readonly PreviewPin[] = [
  { id: "mitte-er", left: "47%", top: "38%", colorKey: "red" },
  { id: "pberg-hub", left: "60%", top: "30%", colorKey: "amber" },
  { id: "charl-water", left: "31%", top: "54%", colorKey: "blue" },
  { id: "xberg-shelter", left: "52%", top: "68%", colorKey: "green" },
  { id: "fhain-water", left: "68%", top: "51%", colorKey: "blue" },
];

export function InfoScreen({
  theme,
  profile,
  cardCount,
  berlinMapPointCount,
  syncRevision,
  routerName,
  nativeModelProgress,
  voiceEngineName,
  voiceInputLabel,
  canDownloadOfflineVoice = false,
  isDownloadingOfflineVoice = false,
  onDownloadOfflineVoice,
  onRetryModelSync,
  onClearNativeModel,
  isSyncing,
  syncStatusMessage,
  onSyncNow,
  onOpenMap,
  onPressEmergency,
}: InfoScreenProps) {
  const [showSystemDetails, setShowSystemDetails] = useState(false);

  const showRetryModelAction = Boolean(
    nativeModelProgress &&
      (nativeModelProgress.stage === "idle" ||
        nativeModelProgress.stage === "error") &&
      onRetryModelSync
  );
  const showClearModelAction = Boolean(
    nativeModelProgress &&
      (nativeModelProgress.stage === "ready" ||
        nativeModelProgress.stage === "error") &&
      onClearNativeModel
  );

  const formattedLastSync = profile.lastSyncedAt
    ? new Date(profile.lastSyncedAt).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";

  const handleOpenMapPress = () => {
    Haptics.selectionAsync().catch(() => {});
    onOpenMap();
  };

  const handleToggleDetails = () => {
    Haptics.selectionAsync().catch(() => {});
    setShowSystemDetails((prev) => !prev);
  };

  const handleDialEntry = async (entry: BlackoutPhoneEntry) => {
    Haptics.selectionAsync().catch(() => {});
    if (entry.dialNumber === "112" && onPressEmergency) {
      onPressEmergency();
      return;
    }
    const clean = sanitizeTelNumber(entry.dialNumber);
    if (!clean) return;
    try {
      await Linking.openURL(`tel:${clean}`);
    } catch {
      // Ignore in simulator / web environments without a dialer
    }
  };

  const mapSource = theme.mode === "dark" ? BERLIN_DARK_MAP : BERLIN_LIGHT_MAP;

  return (
    <ScrollView
      style={styles.flex}
      contentContainerStyle={styles.container}
      showsVerticalScrollIndicator={false}
    >
      <Text style={[styles.heading, { color: theme.text }]}>Info</Text>

      {/* 1) Hero Offline Berlin Map Preview Card */}
      <Pressable
        onPress={handleOpenMapPress}
        accessibilityRole="button"
        accessibilityLabel="Open Offline Map"
        style={({ pressed }) => [
          styles.mapHeroCard,
          {
            backgroundColor: theme.surface,
            borderColor: theme.border,
            opacity: pressed ? 0.88 : 1,
          },
        ]}
      >
        <View
          style={[
            styles.mapViewport,
            { backgroundColor: theme.surface2, borderBottomColor: theme.border },
          ]}
        >
          <Image
            source={mapSource}
            resizeMode="cover"
            style={styles.mapPreviewImage}
          />

          {/* Subtle static landmark dots matching Berlin map category hues */}
          <View pointerEvents="none" style={StyleSheet.absoluteFillObject}>
            {MAP_PREVIEW_PINS.map((pin) => (
              <View
                key={pin.id}
                style={[
                  styles.mapPreviewPin,
                  {
                    left: pin.left,
                    top: pin.top,
                    backgroundColor: theme[pin.colorKey],
                  },
                ]}
              />
            ))}
          </View>

          {/* Top-left frosted offline places badge */}
          <View
            pointerEvents="none"
            style={[
              styles.mapFrostedBadge,
              {
                backgroundColor: theme.tabBg,
                borderColor: theme.border,
              },
            ]}
          >
            <View
              style={[styles.mapLiveDot, { backgroundColor: theme.green }]}
            />
            <Text style={[styles.mapBadgeText, { color: theme.text }]}>
              {`Offline \u00B7 ${berlinMapPointCount} places`}
            </Text>
          </View>

          {/* Top-right compact expand badge */}
          <View
            pointerEvents="none"
            style={[
              styles.mapExpandBadge,
              {
                backgroundColor: theme.tabBg,
                borderColor: theme.border,
              },
            ]}
          >
            <Ionicons name="expand-outline" size={15} color={theme.text} />
          </View>
        </View>

        <View style={styles.mapHeroFooter}>
          <View style={styles.mapHeroCopy}>
            <Text
              numberOfLines={1}
              style={[styles.mapHeroTitle, { color: theme.text }]}
            >
              Offline Map
            </Text>
            <Text
              numberOfLines={1}
              ellipsizeMode="tail"
              style={[styles.mapHeroSubtitle, { color: theme.text2 }]}
            >
              {"Water pumps \u00B7 Info hubs \u00B7 Shelters \u00B7 24/7 ERs"}
            </Text>
          </View>

          <View style={styles.mapHeroAction}>
            <Text style={[styles.mapHeroActionText, { color: theme.blue }]}>
              Open
            </Text>
            <Ionicons name="chevron-forward" size={15} color={theme.blue} />
          </View>
        </View>
      </Pressable>

      {/* 2) Blackout & Emergency Numbers */}
      <View style={styles.section}>
        <Text style={[styles.sectionLabel, { color: theme.text3 }]}>
          BLACKOUT &amp; EMERGENCY NUMBERS
        </Text>
        <View
          style={[
            styles.groupCard,
            { backgroundColor: theme.surface, borderColor: theme.border },
          ]}
        >
          {BERLIN_BLACKOUT_NUMBERS.map((entry, idx) => {
            const isCritical = entry.tone === "critical";
            const isUrgent = entry.tone === "urgent";
            const pillBg = isCritical ? theme.redSoft : theme.surface2;
            const pillColor = isCritical
              ? theme.red
              : isUrgent
              ? theme.blue
              : theme.text;
            const iconColor = isCritical
              ? theme.red
              : isUrgent
              ? theme.blue
              : theme.text2;

            return (
              <React.Fragment key={entry.id}>
                {idx > 0 && (
                  <View
                    style={[styles.divider, { backgroundColor: theme.border }]}
                  />
                )}
                <Pressable
                  onPress={() => {
                    void handleDialEntry(entry);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={`Call ${entry.label}, ${entry.displayNumber}`}
                  style={({ pressed }) => [
                    styles.contactRow,
                    pressed && { backgroundColor: theme.surface2 },
                  ]}
                >
                  <View style={styles.contactCopy}>
                    <Text
                      numberOfLines={1}
                      style={[styles.contactLabel, { color: theme.text }]}
                    >
                      {entry.label}
                    </Text>
                    <Text
                      numberOfLines={1}
                      ellipsizeMode="tail"
                      style={[styles.contactSubtitle, { color: theme.text2 }]}
                    >
                      {entry.subtitle}
                    </Text>
                  </View>

                  <View
                    style={[
                      styles.dialPill,
                      {
                        backgroundColor: pillBg,
                        borderColor: isCritical ? theme.redSoft : "transparent",
                      },
                    ]}
                  >
                    <Ionicons name="call" size={12} color={iconColor} />
                    <Text
                      style={[
                        styles.dialPillText,
                        {
                          color: pillColor,
                          fontWeight: isCritical ? "700" : "600",
                        },
                      ]}
                    >
                      {entry.displayNumber}
                    </Text>
                  </View>
                </Pressable>
              </React.Fragment>
            );
          })}
        </View>
        <Text style={[styles.captionNote, { color: theme.text2 }]}>
          {BLACKOUT_COMM_NOTES.noSignalTip}
        </Text>
      </View>

      {/* 3) Emergency & Gov Radio Frequencies */}
      <View style={styles.section}>
        <Text style={[styles.sectionLabel, { color: theme.text3 }]}>
          EMERGENCY &amp; GOV RADIO
        </Text>
        <View
          style={[
            styles.groupCard,
            { backgroundColor: theme.surface, borderColor: theme.border },
          ]}
        >
          {BERLIN_EMERGENCY_RADIO.map((station, idx) => (
            <React.Fragment key={station.id}>
              {idx > 0 && (
                <View
                  style={[styles.divider, { backgroundColor: theme.border }]}
                />
              )}
              <View style={styles.radioRow}>
                <View style={styles.radioCopy}>
                  <Text
                    numberOfLines={1}
                    style={[styles.radioStation, { color: theme.text }]}
                  >
                    {station.station}
                  </Text>
                  <Text
                    numberOfLines={2}
                    style={[styles.radioRole, { color: theme.text2 }]}
                  >
                    {station.role}
                  </Text>
                </View>

                <View style={styles.radioFreqCol}>
                  <View
                    style={[
                      styles.freqPill,
                      {
                        backgroundColor: station.primary
                          ? theme.amberSoft
                          : theme.surface2,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.freqPillText,
                        {
                          color: station.primary ? theme.amber : theme.text,
                          fontWeight: station.primary ? "700" : "600",
                        },
                      ]}
                    >
                      {station.fmMhz}
                    </Text>
                  </View>
                  <Text
                    numberOfLines={1}
                    style={[styles.dabLabel, { color: theme.text3 }]}
                  >
                    {station.dabChannel}
                  </Text>
                </View>
              </View>
            </React.Fragment>
          ))}
        </View>
        <Text style={[styles.captionNote, { color: theme.text2 }]}>
          {BLACKOUT_COMM_NOTES.radioTip}
        </Text>
      </View>

      {/* 4) Offline Knowledge Pack */}
      <View style={styles.section}>
        <Text style={[styles.sectionLabel, { color: theme.text3 }]}>
          OFFLINE KNOWLEDGE PACK
        </Text>
        <View
          style={[
            styles.groupCard,
            { backgroundColor: theme.surface, borderColor: theme.border },
          ]}
        >
          <View style={styles.infoRow}>
            <Text
              numberOfLines={1}
              style={[styles.infoLabel, { color: theme.text }]}
            >
              Saved emergency guides
            </Text>
            <Text
              numberOfLines={1}
              ellipsizeMode="tail"
              style={[styles.infoValue, { color: theme.text2 }]}
            >
              {cardCount} guides
            </Text>
          </View>
          {!!formattedLastSync && (
            <>
              <View
                style={[styles.divider, { backgroundColor: theme.border }]}
              />
              <View style={styles.infoRow}>
                <Text
                  numberOfLines={1}
                  style={[styles.infoLabel, { color: theme.text }]}
                >
                  Last updated
                </Text>
                <Text
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  style={[styles.infoValue, { color: theme.text2 }]}
                >
                  {formattedLastSync}
                </Text>
              </View>
            </>
          )}
          <View style={[styles.divider, { backgroundColor: theme.border }]} />
          <Pressable
            onPress={onSyncNow}
            disabled={isSyncing}
            accessibilityRole="button"
            accessibilityLabel="Update Knowledge Pack"
            style={({ pressed }) => [
              styles.infoRow,
              pressed && !isSyncing && { backgroundColor: theme.surface2 },
              { opacity: isSyncing ? 0.65 : 1 },
            ]}
          >
            <Text
              numberOfLines={1}
              style={[styles.syncActionText, { color: theme.blue }]}
            >
              {isSyncing
                ? "Checking for updates\u2026"
                : "Update Knowledge Pack"}
            </Text>
            {isSyncing ? (
              <ActivityIndicator size="small" color={theme.blue} />
            ) : (
              <Ionicons name="refresh" size={16} color={theme.blue} />
            )}
          </Pressable>
        </View>
        {!!syncStatusMessage && (
          <Text style={[styles.captionNote, { color: theme.text2 }]}>
            {syncStatusMessage}
          </Text>
        )}
      </View>

      {/* Collapsible On-Device Engine Details (collapsed by default) */}
      <View style={styles.section}>
        <View
          style={[
            styles.groupCard,
            { backgroundColor: theme.surface, borderColor: theme.border },
          ]}
        >
          <Pressable
            onPress={handleToggleDetails}
            accessibilityRole="button"
            accessibilityLabel="On-device engine details"
            accessibilityState={{ expanded: showSystemDetails }}
            style={({ pressed }) => [
              styles.infoRow,
              pressed && { backgroundColor: theme.surface2 },
            ]}
          >
            <Text
              numberOfLines={1}
              style={[styles.detailsToggleLabel, { color: theme.text2 }]}
            >
              On-device engine details
            </Text>
            <Ionicons
              name={showSystemDetails ? "chevron-up" : "chevron-down"}
              size={16}
              color={theme.text3}
            />
          </Pressable>

          {showSystemDetails && (
            <>
              <View
                style={[styles.divider, { backgroundColor: theme.border }]}
              />
              <View style={styles.infoRow}>
                <Text
                  numberOfLines={1}
                  style={[styles.infoLabel, { color: theme.text }]}
                >
                  Routing engine
                </Text>
                <Text
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  style={[styles.infoValue, { color: theme.text2 }]}
                >
                  {routerName}
                </Text>
              </View>
              {profile.backendEvalScore > 0 && (
                <>
                  <View
                    style={[styles.divider, { backgroundColor: theme.border }]}
                  />
                  <View style={styles.infoRow}>
                    <Text
                      numberOfLines={1}
                      style={[styles.infoLabel, { color: theme.text }]}
                    >
                      Adapter accuracy &amp; size
                    </Text>
                    <Text
                      numberOfLines={1}
                      ellipsizeMode="tail"
                      style={[styles.infoValue, { color: theme.text2 }]}
                    >
                      {`${(profile.backendEvalScore * 100).toFixed(1)}% \u00B7 ${(profile.backendAdapterSizeBytes / (1024 * 1024)).toFixed(1)} MB`}
                    </Text>
                  </View>
                </>
              )}
              <View
                style={[styles.divider, { backgroundColor: theme.border }]}
              />
              <View style={styles.infoRow}>
                <Text
                  numberOfLines={1}
                  style={[styles.infoLabel, { color: theme.text }]}
                >
                  Voice readout
                </Text>
                <Text
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  style={[styles.infoValue, { color: theme.text2 }]}
                >
                  {voiceEngineName}
                </Text>
              </View>
              <View
                style={[styles.divider, { backgroundColor: theme.border }]}
              />
              <View style={styles.infoRow}>
                <Text
                  numberOfLines={1}
                  style={[styles.infoLabel, { color: theme.text }]}
                >
                  Voice input
                </Text>
                <Text
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  style={[styles.infoValue, { color: theme.text2 }]}
                >
                  {voiceInputLabel}
                </Text>
              </View>
              <View
                style={[styles.divider, { backgroundColor: theme.border }]}
              />
              <View style={styles.infoRow}>
                <Text
                  numberOfLines={1}
                  style={[styles.infoLabel, { color: theme.text }]}
                >
                  Pack version
                </Text>
                <Text
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  style={[styles.infoValue, { color: theme.text2 }]}
                >
                  v{syncRevision}
                </Text>
              </View>
              {canDownloadOfflineVoice && onDownloadOfflineVoice && (
                <>
                  <View
                    style={[styles.divider, { backgroundColor: theme.border }]}
                  />
                  <Pressable
                    onPress={onDownloadOfflineVoice}
                    disabled={isDownloadingOfflineVoice}
                    accessibilityRole="button"
                    accessibilityLabel="Download Offline Voice Pack (en-US)"
                    style={({ pressed }) => [
                      styles.infoRow,
                      {
                        opacity: pressed || isDownloadingOfflineVoice ? 0.65 : 1,
                      },
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      ellipsizeMode="tail"
                      style={[styles.voiceActionText, { color: theme.blue }]}
                    >
                      Download Offline Voice Pack (en-US)
                    </Text>
                    {isDownloadingOfflineVoice && (
                      <ActivityIndicator size="small" color={theme.blue} />
                    )}
                  </Pressable>
                </>
              )}
              {nativeModelProgress && (
                <>
                  <View
                    style={[styles.divider, { backgroundColor: theme.border }]}
                  />
                  <View style={styles.modelBlock}>
                    <Text style={[styles.modelLabel, { color: theme.text2 }]}>
                      On-device AI model (Android / iOS)
                    </Text>
                    <Text
                      style={[
                        styles.modelStatusText,
                        {
                          color:
                            nativeModelProgress.stage === "ready"
                              ? theme.green
                              : nativeModelProgress.stage === "error"
                              ? theme.red
                              : theme.text,
                        },
                      ]}
                    >
                      {nativeModelProgress.message}
                    </Text>
                    {typeof nativeModelProgress.progress === "number" && (
                      <View
                        style={[
                          styles.progressTrack,
                          { backgroundColor: theme.surface2 },
                        ]}
                      >
                        <View
                          style={[
                            styles.progressFill,
                            {
                              backgroundColor: theme.blue,
                              width: `${Math.round(nativeModelProgress.progress * 100)}%`,
                            },
                          ]}
                        />
                      </View>
                    )}
                    {(showRetryModelAction || showClearModelAction) && (
                      <View style={styles.modelActionsRow}>
                        {showRetryModelAction && onRetryModelSync && (
                          <Pressable
                            onPress={onRetryModelSync}
                            disabled={isSyncing}
                            hitSlop={6}
                            accessibilityRole="button"
                            accessibilityLabel={
                              nativeModelProgress.stage === "error"
                                ? "Retry download"
                                : "Download offline AI"
                            }
                            style={({ pressed }) => [
                              styles.modelPrimaryPill,
                              {
                                backgroundColor: theme.blue,
                                opacity: pressed || isSyncing ? 0.65 : 1,
                              },
                            ]}
                          >
                            <Text style={styles.modelPrimaryPillText}>
                              {nativeModelProgress.stage === "error"
                                ? "Retry download"
                                : "Download offline AI"}
                            </Text>
                          </Pressable>
                        )}
                        {showClearModelAction && onClearNativeModel && (
                          <Pressable
                            onPress={onClearNativeModel}
                            disabled={isSyncing}
                            hitSlop={6}
                            accessibilityRole="button"
                            accessibilityLabel="Remove cached AI"
                            style={({ pressed }) => [
                              styles.modelSecondaryPill,
                              {
                                backgroundColor: theme.surface2,
                                borderColor: theme.border,
                                opacity: pressed || isSyncing ? 0.65 : 1,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.modelSecondaryPillText,
                                { color: theme.text2 },
                              ]}
                            >
                              Remove cached AI
                            </Text>
                          </Pressable>
                        )}
                      </View>
                    )}
                  </View>
                </>
              )}
            </>
          )}
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: {
    paddingHorizontal: 20,
    paddingTop: 6,
    paddingBottom: 32,
    gap: 20,
  },
  heading: {
    fontSize: 28,
    fontWeight: "700",
    letterSpacing: -0.5,
  },
  mapHeroCard: {
    borderRadius: 20,
    borderWidth: 1,
    overflow: "hidden",
  },
  mapViewport: {
    width: "100%",
    height: 156,
    position: "relative",
    overflow: "hidden",
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  mapPreviewImage: {
    width: "100%",
    height: "100%",
  },
  mapPreviewPin: {
    position: "absolute",
    width: 11,
    height: 11,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: "#FFFFFF",
    shadowColor: "#000000",
    shadowOpacity: 0.35,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
    elevation: 3,
  },
  mapFrostedBadge: {
    position: "absolute",
    top: 10,
    left: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
  },
  mapLiveDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  mapBadgeText: {
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: -0.1,
  },
  mapExpandBadge: {
    position: "absolute",
    top: 10,
    right: 10,
    width: 30,
    height: 30,
    borderRadius: 15,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  mapHeroFooter: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 13,
  },
  mapHeroCopy: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  mapHeroTitle: {
    fontSize: 16,
    fontWeight: "700",
    letterSpacing: -0.25,
  },
  mapHeroSubtitle: {
    fontSize: 12.5,
    lineHeight: 17,
  },
  mapHeroAction: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    flexShrink: 0,
  },
  mapHeroActionText: {
    fontSize: 14,
    fontWeight: "600",
  },
  section: {
    gap: 7,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: "600",
    letterSpacing: 0.8,
    paddingHorizontal: 4,
  },
  groupCard: {
    borderRadius: 18,
    borderWidth: 1,
    overflow: "hidden",
  },
  contactRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  contactCopy: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  contactLabel: {
    fontSize: 14.5,
    fontWeight: "600",
  },
  contactSubtitle: {
    fontSize: 12,
    lineHeight: 16,
  },
  dialPill: {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  dialPillText: {
    fontSize: 12.5,
    fontVariant: ["tabular-nums"],
  },
  radioRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  radioCopy: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  radioStation: {
    fontSize: 14.5,
    fontWeight: "600",
  },
  radioRole: {
    fontSize: 12,
    lineHeight: 16,
  },
  radioFreqCol: {
    alignItems: "flex-end",
    gap: 3,
    flexShrink: 0,
  },
  freqPill: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  freqPillText: {
    fontSize: 12.5,
    fontVariant: ["tabular-nums"],
  },
  dabLabel: {
    fontSize: 11,
    fontWeight: "500",
    fontVariant: ["tabular-nums"],
  },
  infoRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  infoLabel: {
    fontSize: 14,
    fontWeight: "500",
    flexShrink: 0,
  },
  detailsToggleLabel: {
    fontSize: 14,
    fontWeight: "500",
    flexShrink: 0,
  },
  infoValue: {
    flex: 1,
    minWidth: 0,
    fontSize: 14,
    fontWeight: "500",
    textAlign: "right",
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: 14,
  },
  syncActionText: {
    flex: 1,
    minWidth: 0,
    fontSize: 15,
    fontWeight: "600",
  },
  voiceActionText: {
    flex: 1,
    minWidth: 0,
    fontSize: 14,
    fontWeight: "600",
  },
  captionNote: {
    fontSize: 12,
    lineHeight: 17,
    paddingHorizontal: 4,
  },
  modelBlock: {
    paddingHorizontal: 14,
    paddingVertical: 11,
    gap: 3,
  },
  modelLabel: {
    fontSize: 12,
    fontWeight: "500",
  },
  modelStatusText: {
    fontSize: 13,
    fontWeight: "500",
    lineHeight: 18,
  },
  modelActionsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    marginTop: 8,
  },
  modelPrimaryPill: {
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 7,
    minHeight: 34,
    justifyContent: "center",
  },
  modelPrimaryPillText: {
    fontSize: 13,
    fontWeight: "600",
    color: "#FFFFFF",
  },
  modelSecondaryPill: {
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 7,
    minHeight: 34,
    justifyContent: "center",
  },
  modelSecondaryPillText: {
    fontSize: 13,
    fontWeight: "600",
  },
  progressTrack: {
    height: 6,
    borderRadius: 999,
    overflow: "hidden",
    marginTop: 6,
  },
  progressFill: {
    height: "100%",
    borderRadius: 999,
  },
});
