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
import type { EmergencyCategory, EmergencyPlanCard } from "../../types/contracts";
import type { CategoryMeta, OfflineCardStore } from "../../storage/cardStore";
import type { LanternTheme } from "../theme";

interface BrowseFallbackScreenProps {
  theme: LanternTheme;
  store: OfflineCardStore;
  initialQuery?: string;
  emergencyNumber: string;
  onBack: () => void;
  onSelectCard: (card: EmergencyPlanCard) => void;
  onPressEmergency: () => void;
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
}: BrowseFallbackScreenProps) {
  const [query, setQuery] = useState(initialQuery);
  const [selectedCat, setSelectedCat] = useState<EmergencyCategory | "all">(
    "all"
  );

  const categories: CategoryMeta[] = useMemo(() => store.getCategories(), [store]);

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

  return (
    <View style={styles.flex}>
      <ScrollView
        style={styles.flex}
        contentContainerStyle={styles.container}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <Pressable onPress={onBack} style={styles.backRow} hitSlop={10}>
          <Ionicons name="chevron-back" size={18} color={theme.blue} />
          <Text style={[styles.backText, { color: theme.blue }]}>Back</Text>
        </Pressable>

        <Text style={[styles.heading, { color: theme.text }]}>
          Pick what you need
        </Text>

        {/* Clean Apple Search Bar */}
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
            <Pressable onPress={() => setQuery("")} hitSlop={8}>
              <Ionicons name="close-circle" size={17} color={theme.text3} />
            </Pressable>
          )}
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
            style={[
              styles.catPill,
              {
                backgroundColor:
                  selectedCat === "all" ? theme.blue : theme.surface,
                borderColor:
                  selectedCat === "all" ? theme.blue : theme.border,
              },
            ]}
          >
            <Text
              style={[
                styles.catText,
                { color: selectedCat === "all" ? "#FFFFFF" : theme.text },
              ]}
            >
              All ({store.listCards().length})
            </Text>
          </Pressable>

          {categories.map((cat) => {
            const active = selectedCat === cat.id;
            return (
              <Pressable
                key={cat.id}
                onPress={() => setSelectedCat(cat.id)}
                style={[
                  styles.catPill,
                  {
                    backgroundColor: active ? theme.blue : theme.surface,
                    borderColor: active ? theme.blue : theme.border,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.catText,
                    { color: active ? "#FFFFFF" : theme.text },
                  ]}
                >
                  {cat.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {/* Clean Card List */}
        <View style={styles.list}>
          {cards.map((card) => (
            <Pressable
              key={card.card_id}
              onPress={() => onSelectCard(card)}
              style={({ pressed }) => [
                styles.rowCard,
                {
                  backgroundColor: theme.surface,
                  borderColor: theme.border,
                  opacity: pressed ? 0.8 : 1,
                },
              ]}
            >
              <View style={styles.rowTextWrap}>
                <Text style={[styles.rowTitle, { color: theme.text }]}>
                  {card.title}
                </Text>
                <Text
                  numberOfLines={2}
                  style={[styles.rowSub, { color: theme.text2 }]}
                >
                  {card.summary}
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color={theme.text3} />
            </Pressable>
          ))}
        </View>

        {/* Bottom Emergency 112 Action */}
        <Pressable
          onPress={onPressEmergency}
          style={({ pressed }) => [
            styles.sosBtn,
            { backgroundColor: theme.red, opacity: pressed ? 0.85 : 1 },
          ]}
        >
          <Ionicons name="call" size={18} color="#FFFFFF" />
          <Text style={styles.sosText}>
            Emergency · Call {emergencyNumber}
          </Text>
        </Pressable>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: {
    paddingHorizontal: 16,
    paddingTop: 4,
    paddingBottom: 24,
    gap: 12,
  },
  backRow: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 2,
  },
  backText: {
    fontSize: 15,
    fontWeight: "600",
  },
  heading: {
    fontSize: 24,
    fontWeight: "700",
    letterSpacing: -0.5,
    lineHeight: 30,
  },
  searchBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 13,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 9,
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
    gap: 7,
    paddingVertical: 2,
  },
  catPill: {
    flexShrink: 0,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  catText: {
    fontSize: 13,
    fontWeight: "600",
  },
  list: {
    gap: 8,
  },
  rowCard: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 13,
  },
  rowTextWrap: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  rowTitle: {
    fontSize: 15,
    fontWeight: "600",
  },
  rowSub: {
    fontSize: 12,
    lineHeight: 17,
  },
  sosBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderRadius: 16,
    marginTop: 4,
  },
  sosText: {
    color: "#FFFFFF",
    fontSize: 15,
    fontWeight: "700",
  },
});
