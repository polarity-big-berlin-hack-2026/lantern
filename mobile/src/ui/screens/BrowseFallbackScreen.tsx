import React, { useMemo, useState } from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextStyle,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import type { EmergencyCategory, EmergencyPlanCard } from "../../types/contracts";
import type { CategoryMeta, OfflineCardStore } from "../../storage/cardStore";
import type { LanternTheme } from "../theme";

interface BrowseFallbackScreenProps {
  theme: LanternTheme;
  store: OfflineCardStore;
  initialQuery?: string;
  emergencyNumber: string;
  onBack?: () => void;
  onSelectCard: (card: EmergencyPlanCard) => void;
  onPressEmergency: () => void;
  onOpenMap?: () => void;
}

const WEB_INPUT_STYLE: TextStyle | undefined =
  Platform.OS === "web"
    ? ({ outlineStyle: "none", outlineWidth: 0 } as unknown as TextStyle)
    : undefined;

export function BrowseFallbackScreen({
  theme,
  store,
  initialQuery = "",
  emergencyNumber,
  onBack,
  onSelectCard,
  onPressEmergency,
  onOpenMap,
}: BrowseFallbackScreenProps) {
  const [query, setQuery] = useState(initialQuery);
  const [selectedCat, setSelectedCat] = useState<EmergencyCategory | "all">(
    "all"
  );

  const categories: CategoryMeta[] = useMemo(() => store.getCategories(), [store]);
  const totalCount = useMemo(() => store.listCards().length, [store]);

  const cards: EmergencyPlanCard[] = useMemo(() => {
    const trimmed = query.trim();
    if (trimmed.length >= 2) {
      const hits = store.searchCards(trimmed, 20).map((h) => h.card);
      if (hits.length > 0) {
        return selectedCat === "all"
          ? hits
          : hits.filter((c) => c.category === selectedCat);
      }
      const lower = trimmed.toLowerCase();
      return store
        .listByCategory(selectedCat)
        .filter(
          (c) =>
            c.title.toLowerCase().includes(lower) ||
            c.summary.toLowerCase().includes(lower) ||
            c.keywords.some((k) => k.toLowerCase().includes(lower))
        );
    }
    return store.listByCategory(selectedCat);
  }, [store, query, selectedCat]);

  const hasActiveFilter = query.trim().length > 0 || selectedCat !== "all";

  const handleClearSearch = () => {
    Haptics.selectionAsync().catch(() => {});
    setQuery("");
    setSelectedCat("all");
  };

  const handleSelectCard = (card: EmergencyPlanCard) => {
    Haptics.selectionAsync().catch(() => {});
    onSelectCard(card);
  };

  return (
    <View style={styles.flex}>
      {/* Pinned Top Header, Search & Category Filters */}
      <View
        style={[
          styles.stickyControls,
          { borderBottomColor: theme.border },
        ]}
      >
        {onBack ? (
          <View style={styles.topBar}>
            <Pressable
              onPress={onBack}
              accessibilityRole="button"
              accessibilityLabel="Back"
              hitSlop={10}
              style={({ pressed }) => [
                styles.backRow,
                { opacity: pressed ? 0.6 : 1 },
              ]}
            >
              <Ionicons name="chevron-back" size={18} color={theme.blue} />
              <Text style={[styles.backText, { color: theme.blue }]}>Back</Text>
            </Pressable>

            <Text style={[styles.navTitle, { color: theme.text }]}>
              Guides
            </Text>

            <Text style={[styles.countText, { color: theme.text3 }]}>
              {cards.length}
            </Text>
          </View>
        ) : (
          <View style={styles.tabHeaderRow}>
            <Text style={[styles.tabHeading, { color: theme.text }]}>
              Guides
            </Text>
            <Text style={[styles.tabCountText, { color: theme.text3 }]}>
              {cards.length} {cards.length === 1 ? "guide" : "guides"}
            </Text>
          </View>
        )}

        <View style={styles.searchWrap}>
          <View
            style={[
              styles.searchBar,
              { backgroundColor: theme.surface, borderColor: theme.border },
            ]}
          >
            <Ionicons name="search" size={16} color={theme.text3} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search offline guides…"
              placeholderTextColor={theme.text3}
              returnKeyType="search"
              style={[styles.searchInput, { color: theme.text }, WEB_INPUT_STYLE]}
            />
            {query.length > 0 && (
              <Pressable
                onPress={() => setQuery("")}
                accessibilityRole="button"
                accessibilityLabel="Clear search"
                hitSlop={8}
              >
                <Ionicons name="close-circle" size={17} color={theme.text3} />
              </Pressable>
            )}
          </View>
        </View>

        {/* Horizontal Category Filter Pills */}
        <ScrollView
          horizontal
          style={styles.catScroll}
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.catRow}
        >
          <Pressable
            onPress={() => setSelectedCat("all")}
            accessibilityRole="button"
            accessibilityState={{ selected: selectedCat === "all" }}
            style={({ pressed }) => [
              styles.catPill,
              {
                backgroundColor:
                  selectedCat === "all" ? theme.blue : theme.surface,
                borderColor:
                  selectedCat === "all" ? theme.blue : theme.border,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            <Text
              style={[
                styles.catText,
                {
                  color: selectedCat === "all" ? "#FFFFFF" : theme.text,
                  fontWeight: selectedCat === "all" ? "600" : "500",
                },
              ]}
            >
              All ({totalCount})
            </Text>
          </Pressable>

          {categories.map((cat) => {
            const active = selectedCat === cat.id;
            return (
              <Pressable
                key={cat.id}
                onPress={() => setSelectedCat(cat.id)}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                style={({ pressed }) => [
                  styles.catPill,
                  {
                    backgroundColor: active ? theme.blue : theme.surface,
                    borderColor: active ? theme.blue : theme.border,
                    opacity: pressed ? 0.8 : 1,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.catText,
                    {
                      color: active ? "#FFFFFF" : theme.text,
                      fontWeight: active ? "600" : "500",
                    },
                  ]}
                >
                  {cat.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      <ScrollView
        style={styles.flex}
        contentContainerStyle={styles.container}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* Apple Health Inset-Grouped List or Calm Empty State */}
        <View style={styles.paddedBlock}>
          {cards.length > 0 ? (
            <View
              style={[
                styles.groupCard,
                { backgroundColor: theme.surface, borderColor: theme.border },
              ]}
            >
              {cards.map((card, index) => (
                <React.Fragment key={card.card_id}>
                  {index > 0 && (
                    <View
                      style={[styles.divider, { backgroundColor: theme.border }]}
                    />
                  )}
                  <Pressable
                    onPress={() => handleSelectCard(card)}
                    accessibilityRole="button"
                    accessibilityLabel={card.title}
                    style={({ pressed }) => [
                      styles.listRow,
                      pressed && { backgroundColor: theme.surface2 },
                    ]}
                  >
                    <View style={styles.rowTextWrap}>
                      <Text
                        numberOfLines={2}
                        style={[styles.rowTitle, { color: theme.text }]}
                      >
                        {card.title}
                      </Text>
                      <Text
                        numberOfLines={1}
                        ellipsizeMode="tail"
                        style={[styles.rowSub, { color: theme.text2 }]}
                      >
                        {card.summary}
                      </Text>
                    </View>
                    <Ionicons
                      name="chevron-forward"
                      size={16}
                      color={theme.text3}
                    />
                  </Pressable>
                </React.Fragment>
              ))}
            </View>
          ) : (
            <View
              style={[
                styles.emptyCard,
                { backgroundColor: theme.surface, borderColor: theme.border },
              ]}
            >
              <View
                style={[
                  styles.emptyIconWrap,
                  { backgroundColor: theme.surface2 },
                ]}
              >
                <Ionicons name="search" size={18} color={theme.text3} />
              </View>
              <Text style={[styles.emptyTitle, { color: theme.text }]}>
                No matching guides
              </Text>
              <Text style={[styles.emptySub, { color: theme.text2 }]}>
                Try a shorter keyword or browse all offline guides.
              </Text>
              <View style={styles.emptyActions}>
                {hasActiveFilter && (
                  <Pressable
                    onPress={handleClearSearch}
                    accessibilityRole="button"
                    hitSlop={8}
                    style={({ pressed }) => [
                      styles.clearPill,
                      {
                        backgroundColor: theme.surface2,
                        opacity: pressed ? 0.75 : 1,
                      },
                    ]}
                  >
                    <Text style={[styles.clearPillText, { color: theme.blue }]}>
                      Clear search
                    </Text>
                  </Pressable>
                )}
                {onOpenMap && (
                  <Pressable
                    onPress={() => {
                      Haptics.selectionAsync().catch(() => {});
                      onOpenMap();
                    }}
                    accessibilityRole="button"
                    accessibilityLabel="Open Offline Map"
                    hitSlop={8}
                    style={({ pressed }) => [
                      styles.mapPill,
                      {
                        backgroundColor: theme.surface2,
                        opacity: pressed ? 0.75 : 1,
                      },
                    ]}
                  >
                    <Ionicons name="map-outline" size={14} color={theme.blue} />
                    <Text style={[styles.clearPillText, { color: theme.blue }]}>
                      Open Offline Map
                    </Text>
                  </Pressable>
                )}
                <Pressable
                  onPress={onPressEmergency}
                  accessibilityRole="button"
                  accessibilityLabel={`Call ${emergencyNumber}`}
                  hitSlop={8}
                  style={({ pressed }) => [
                    styles.callPill,
                    {
                      backgroundColor: theme.redSoft,
                      opacity: pressed ? 0.75 : 1,
                    },
                  ]}
                >
                  <Ionicons name="call" size={14} color={theme.red} />
                  <Text style={[styles.callPillText, { color: theme.red }]}>
                    Call {emergencyNumber}
                  </Text>
                </Pressable>
              </View>
            </View>
          )}

          {/* Quiet Emergency Footer Action */}
          {cards.length > 0 && (
            <View style={styles.footerRow}>
              <Text style={[styles.footerLabel, { color: theme.text2 }]}>
                Need urgent help?
              </Text>
              <Pressable
                onPress={onPressEmergency}
                accessibilityRole="button"
                accessibilityLabel={`Call ${emergencyNumber}`}
                hitSlop={8}
                style={({ pressed }) => [
                  styles.callPill,
                  {
                    backgroundColor: theme.redSoft,
                    opacity: pressed ? 0.75 : 1,
                  },
                ]}
              >
                <Ionicons name="call" size={14} color={theme.red} />
                <Text style={[styles.callPillText, { color: theme.red }]}>
                  Call {emergencyNumber}
                </Text>
              </Pressable>
            </View>
          )}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  stickyControls: {
    gap: 10,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingTop: 2,
    paddingBottom: 2,
  },
  backRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    minWidth: 64,
  },
  backText: {
    fontSize: 15,
    fontWeight: "600",
  },
  navTitle: {
    fontSize: 16,
    fontWeight: "600",
    letterSpacing: -0.25,
  },
  countText: {
    fontSize: 13,
    fontWeight: "600",
    minWidth: 64,
    textAlign: "right",
    fontVariant: ["tabular-nums"],
  },
  tabHeaderRow: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingTop: 6,
    paddingBottom: 2,
  },
  tabHeading: {
    fontSize: 28,
    fontWeight: "700",
    letterSpacing: -0.5,
  },
  tabCountText: {
    fontSize: 13,
    fontWeight: "500",
    fontVariant: ["tabular-nums"],
  },
  searchWrap: {
    paddingHorizontal: 20,
  },
  container: {
    paddingTop: 12,
    paddingBottom: 28,
    gap: 14,
  },
  paddedBlock: {
    paddingHorizontal: 20,
    gap: 14,
  },
  searchBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 13,
    paddingVertical: 10,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    fontSize: 15,
    padding: 0,
  },
  catScroll: {
    flexGrow: 0,
  },
  catRow: {
    paddingHorizontal: 20,
    gap: 8,
    paddingVertical: 2,
  },
  catPill: {
    flexShrink: 0,
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
  },
  catText: {
    fontSize: 13,
  },
  groupCard: {
    borderRadius: 18,
    borderWidth: 1,
    overflow: "hidden",
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: 16,
  },
  listRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 13,
  },
  rowTextWrap: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  rowTitle: {
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 20,
  },
  rowSub: {
    fontSize: 13,
    lineHeight: 18,
  },
  emptyCard: {
    borderRadius: 18,
    borderWidth: 1,
    paddingHorizontal: 20,
    paddingVertical: 28,
    alignItems: "center",
    gap: 8,
  },
  emptyIconWrap: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 2,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: "600",
    letterSpacing: -0.2,
  },
  emptySub: {
    fontSize: 13,
    lineHeight: 18,
    textAlign: "center",
    maxWidth: 260,
  },
  emptyActions: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    flexWrap: "wrap",
    gap: 10,
    marginTop: 8,
  },
  clearPill: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
  },
  mapPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
  },
  clearPillText: {
    fontSize: 13,
    fontWeight: "600",
  },
  footerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingTop: 6,
    paddingBottom: 4,
  },
  footerLabel: {
    fontSize: 13,
    fontWeight: "500",
  },
  callPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: 999,
  },
  callPillText: {
    fontSize: 13,
    fontWeight: "600",
  },
});
