import React from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextStyle,
} from "react-native";
import {
  DEFAULT_SYNC_SERVER_URL,
  type LocalUserProfile,
} from "../../storage/localProfile";
import type { NativeModelProgress } from "../../engine/nativeModelManager";
import type { LanternTheme } from "../theme";

interface ProfileSyncScreenProps {
  theme: LanternTheme;
  profile: LocalUserProfile;
  cardCount: number;
  syncRevision: number;
  pendingTelemetry: number;
  routerName: string;
  nativeModelProgress: NativeModelProgress | null;
  voiceEngineName: string;
  voiceInputLabel: string;
  canDownloadOfflineVoice?: boolean;
  isDownloadingOfflineVoice?: boolean;
  onDownloadOfflineVoice?: () => void;
  onRetryModelSync?: () => void;
  onClearNativeModel?: () => void;
  lastRouteSummary: string;
  isSyncing: boolean;
  syncStatusMessage: string;
  onUpdateProfile: (patch: Partial<LocalUserProfile>) => void;
  onSyncNow: () => void;
}

const EMERGENCY_PRESETS = ["112", "911", "999"];

const WEB_INPUT_STYLE: TextStyle | undefined =
  Platform.OS === "web"
    ? ({ outlineStyle: "none", outlineWidth: 0 } as unknown as TextStyle)
    : undefined;

export function ProfileSyncScreen({
  theme,
  profile,
  cardCount,
  syncRevision,
  pendingTelemetry,
  routerName,
  nativeModelProgress,
  voiceEngineName,
  voiceInputLabel,
  canDownloadOfflineVoice = false,
  isDownloadingOfflineVoice = false,
  onDownloadOfflineVoice,
  onRetryModelSync,
  onClearNativeModel,
  lastRouteSummary,
  isSyncing,
  syncStatusMessage,
  onUpdateProfile,
  onSyncNow,
}: ProfileSyncScreenProps) {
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

  return (
    <ScrollView
      style={styles.flex}
      contentContainerStyle={styles.container}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
    >
      <Text style={[styles.heading, { color: theme.text }]}>Profile</Text>

      {/* Emergency Number */}
      <View style={styles.section}>
        <Text style={[styles.sectionLabel, { color: theme.text3 }]}>
          LOCAL EMERGENCY NUMBER
        </Text>
        <View style={styles.presetRow}>
          {EMERGENCY_PRESETS.map((num) => {
            const active = profile.emergencyNumber === num;
            return (
              <Pressable
                key={num}
                onPress={() => onUpdateProfile({ emergencyNumber: num })}
                style={[
                  styles.presetBtn,
                  {
                    backgroundColor: active ? theme.red : theme.surface,
                    borderColor: active ? theme.red : theme.border,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.presetText,
                    { color: active ? "#FFFFFF" : theme.text },
                  ]}
                >
                  {num}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {/* Medical ID (Apple Health Inset Grouped Style) */}
      <View style={styles.section}>
        <Text style={[styles.sectionLabel, { color: theme.text3 }]}>
          MEDICAL ID · STORED ON DEVICE
        </Text>
        <View
          style={[
            styles.groupCard,
            { backgroundColor: theme.surface, borderColor: theme.border },
          ]}
        >
          <View style={styles.fieldRow}>
            <Text style={[styles.fieldLabel, { color: theme.text2 }]}>
              Allergies
            </Text>
            <TextInput
              value={profile.allergies}
              onChangeText={(allergies) => onUpdateProfile({ allergies })}
              placeholder="e.g., Peanuts, Penicillin"
              placeholderTextColor={theme.text3}
              style={[styles.fieldInput, { color: theme.text }, WEB_INPUT_STYLE]}
            />
          </View>
          <View style={[styles.divider, { backgroundColor: theme.border }]} />
          <View style={styles.fieldRow}>
            <Text style={[styles.fieldLabel, { color: theme.text2 }]}>
              Medical notes
            </Text>
            <TextInput
              value={profile.medicalNotes}
              onChangeText={(medicalNotes) => onUpdateProfile({ medicalNotes })}
              placeholder="e.g., Asthma inhaler, Type-1 diabetes"
              placeholderTextColor={theme.text3}
              style={[styles.fieldInput, { color: theme.text }, WEB_INPUT_STYLE]}
            />
          </View>
          <View style={[styles.divider, { backgroundColor: theme.border }]} />
          <View style={styles.fieldRow}>
            <Text style={[styles.fieldLabel, { color: theme.text2 }]}>
              Emergency contact
            </Text>
            <TextInput
              value={profile.iceContactName}
              onChangeText={(iceContactName) =>
                onUpdateProfile({ iceContactName })
              }
              placeholder="Name"
              placeholderTextColor={theme.text3}
              style={[styles.fieldInput, { color: theme.text }, WEB_INPUT_STYLE]}
            />
          </View>
          <View style={[styles.divider, { backgroundColor: theme.border }]} />
          <View style={styles.fieldRow}>
            <Text style={[styles.fieldLabel, { color: theme.text2 }]}>
              Contact phone
            </Text>
            <TextInput
              value={profile.iceContactPhone}
              onChangeText={(iceContactPhone) =>
                onUpdateProfile({ iceContactPhone })
              }
              placeholder="+49 …"
              keyboardType="phone-pad"
              placeholderTextColor={theme.text3}
              style={[styles.fieldInput, { color: theme.text }, WEB_INPUT_STYLE]}
            />
          </View>
        </View>
      </View>

      {/* Offline Knowledge Pack Status & Sync */}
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
            <Text numberOfLines={1} style={[styles.infoLabel, { color: theme.text }]}>
              Saved emergency guides
            </Text>
            <Text
              numberOfLines={1}
              ellipsizeMode="tail"
              style={[styles.infoValue, { color: theme.text2 }]}
            >
              {cardCount} guides · rev {syncRevision}
            </Text>
          </View>
          <View style={[styles.divider, { backgroundColor: theme.border }]} />
          <View style={styles.infoRow}>
            <Text numberOfLines={1} style={[styles.infoLabel, { color: theme.text }]}>
              Backend status
            </Text>
            <Text
              numberOfLines={1}
              ellipsizeMode="tail"
              style={[styles.infoValue, { color: theme.text2 }]}
            >
              {profile.backendHealthStatus || "Not synced yet"}
            </Text>
          </View>
          <View style={[styles.divider, { backgroundColor: theme.border }]} />
          <View style={styles.infoRow}>
            <Text numberOfLines={1} style={[styles.infoLabel, { color: theme.text }]}>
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
              <View style={[styles.divider, { backgroundColor: theme.border }]} />
              <View style={styles.infoRow}>
                <Text numberOfLines={1} style={[styles.infoLabel, { color: theme.text }]}>
                  Adapter accuracy &amp; size
                </Text>
                <Text
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  style={[styles.infoValue, { color: theme.text2 }]}
                >
                  {(profile.backendEvalScore * 100).toFixed(1)}% ·{" "}
                  {(profile.backendAdapterSizeBytes / (1024 * 1024)).toFixed(1)} MB
                </Text>
              </View>
            </>
          )}
          {!!profile.lastSyncedAt && (
            <>
              <View style={[styles.divider, { backgroundColor: theme.border }]} />
              <View style={styles.infoRow}>
                <Text numberOfLines={1} style={[styles.infoLabel, { color: theme.text }]}>
                  Last synced
                </Text>
                <Text
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  style={[styles.infoValue, { color: theme.text2 }]}
                >
                  {new Date(profile.lastSyncedAt).toLocaleTimeString()}
                </Text>
              </View>
            </>
          )}
          {nativeModelProgress && (
            <>
              <View style={[styles.divider, { backgroundColor: theme.border }]} />
              <View style={styles.fieldRow}>
                <Text style={[styles.fieldLabel, { color: theme.text2 }]}>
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
          <View style={[styles.divider, { backgroundColor: theme.border }]} />
          <View style={styles.infoRow}>
            <Text numberOfLines={1} style={[styles.infoLabel, { color: theme.text }]}>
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
          <View style={[styles.divider, { backgroundColor: theme.border }]} />
          <View style={styles.infoRow}>
            <Text numberOfLines={1} style={[styles.infoLabel, { color: theme.text }]}>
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
          {canDownloadOfflineVoice && onDownloadOfflineVoice && (
            <>
              <View style={[styles.divider, { backgroundColor: theme.border }]} />
              <Pressable
                onPress={onDownloadOfflineVoice}
                disabled={isDownloadingOfflineVoice}
                accessibilityRole="button"
                accessibilityLabel="Download Offline Voice Pack (en-US)"
                style={({ pressed }) => [
                  styles.infoRow,
                  { opacity: pressed || isDownloadingOfflineVoice ? 0.65 : 1 },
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
          {!!lastRouteSummary && (
            <>
              <View style={[styles.divider, { backgroundColor: theme.border }]} />
              <View style={styles.infoRow}>
                <Text numberOfLines={1} style={[styles.infoLabel, { color: theme.text }]}>
                  Last match
                </Text>
                <Text
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  style={[styles.infoValue, { color: theme.text2 }]}
                >
                  {lastRouteSummary}
                </Text>
              </View>
            </>
          )}
          <View style={[styles.divider, { backgroundColor: theme.border }]} />
          <View style={styles.infoRow}>
            <Text numberOfLines={1} style={[styles.infoLabel, { color: theme.text }]}>
              Offline logs queued
            </Text>
            <Text
              numberOfLines={1}
              ellipsizeMode="tail"
              style={[styles.infoValue, { color: theme.text2 }]}
            >
              {pendingTelemetry}
            </Text>
          </View>
          <View style={[styles.divider, { backgroundColor: theme.border }]} />
          <View style={styles.fieldRow}>
            <Text style={[styles.fieldLabel, { color: theme.text2 }]}>
              Sync server URL (optional)
            </Text>
            <TextInput
              value={profile.syncServerUrl}
              onChangeText={(syncServerUrl) =>
                onUpdateProfile({ syncServerUrl })
              }
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              placeholder={DEFAULT_SYNC_SERVER_URL}
              placeholderTextColor={theme.text3}
              style={[styles.fieldInput, { color: theme.text }, WEB_INPUT_STYLE]}
            />
          </View>
          <View style={[styles.divider, { backgroundColor: theme.border }]} />
          <Pressable
            onPress={onSyncNow}
            disabled={isSyncing}
            style={({ pressed }) => [
              styles.infoRow,
              { opacity: pressed || isSyncing ? 0.65 : 1 },
            ]}
          >
            <Text
              numberOfLines={1}
              style={[styles.syncActionText, { color: theme.blue }]}
            >
              {isSyncing ? "Checking for updates…" : "Update Knowledge Pack"}
            </Text>
            {isSyncing && <ActivityIndicator size="small" color={theme.blue} />}
          </Pressable>
        </View>
        {!!syncStatusMessage && (
          <Text style={[styles.syncNote, { color: theme.text2 }]}>
            {syncStatusMessage}
          </Text>
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: {
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 28,
    gap: 18,
  },
  heading: {
    fontSize: 28,
    fontWeight: "700",
    letterSpacing: -0.5,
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
  presetRow: {
    flexDirection: "row",
    gap: 8,
  },
  presetBtn: {
    flex: 1,
    paddingVertical: 11,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: "center",
  },
  presetText: {
    fontSize: 15,
    fontWeight: "700",
  },
  groupCard: {
    borderRadius: 18,
    borderWidth: 1,
    overflow: "hidden",
  },
  fieldRow: {
    paddingHorizontal: 14,
    paddingVertical: 11,
    gap: 3,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: "500",
  },
  fieldInput: {
    width: "100%",
    minWidth: 0,
    fontSize: 15,
    padding: 0,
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
  syncNote: {
    fontSize: 12,
    lineHeight: 17,
    paddingHorizontal: 4,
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
