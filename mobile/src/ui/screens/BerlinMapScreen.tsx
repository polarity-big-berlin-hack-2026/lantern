import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Modal,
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
import type {
  BerlinMapCategory,
  BerlinPointWithDistance,
  BerlinReferenceArea,
  GeoCoordinate,
} from "../../types/berlinMap";
import type { OfflineBerlinMapStore } from "../../map/berlinMapEngine";
import { requestBrowserOrDeviceLocation } from "../../map/locationHelper";
import type { LanternTheme } from "../theme";
import {
  BerlinMapCanvas,
  getCategoryVisual,
} from "../components/BerlinMapCanvas";

export interface BerlinMapScreenProps {
  theme: LanternTheme;
  store: OfflineBerlinMapStore;
  emergencyNumber: string;
  onBack: () => void;
  onPressEmergency: () => void;
  onOpenRelatedCard?: (cardId: string) => void;
}

type ViewMode = "map" | "list";

const WEB_INPUT_STYLE: TextStyle | undefined =
  Platform.OS === "web"
    ? ({ outlineStyle: "none", outlineWidth: 0 } as unknown as TextStyle)
    : undefined;

const NEAREST_QUICK_SLOTS: ReadonlyArray<{
  cat: BerlinMapCategory;
  shortTitle: string;
}> = [
  { cat: "water", shortTitle: "Water" },
  { cat: "hub", shortTitle: "Info Hub" },
  { cat: "medical", shortTitle: "Hospital" },
];

interface SheetShellProps {
  visible: boolean;
  theme: LanternTheme;
  onClose: () => void;
  children: React.ReactNode;
}

/**
 * Apple bottom sheet shell matching EmergencyCallModal's web-safe pattern
 * (clipped inside AndroidSimulatorFrame on web, native Modal on Android/iOS).
 */
function SheetShell({ visible, theme, onClose, children }: SheetShellProps) {
  useEffect(() => {
    if (Platform.OS !== "web" || !visible || typeof window === "undefined") {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visible, onClose]);

  const card = (
    <Pressable
      onPress={(e) => e.stopPropagation()}
      style={[
        styles.sheetCard,
        { backgroundColor: theme.surface, borderColor: theme.border },
      ]}
    >
      {children}
    </Pressable>
  );

  if (Platform.OS === "web") {
    if (!visible) return null;
    return (
      <View
        style={[StyleSheet.absoluteFillObject, styles.webSheetLayer]}
        accessibilityViewIsModal
      >
        <Pressable
          style={[styles.sheetBackdrop, { backgroundColor: theme.overlay }]}
          onPress={onClose}
        >
          {card}
        </Pressable>
      </View>
    );
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <Pressable
        style={[styles.sheetBackdrop, { backgroundColor: theme.overlay }]}
        onPress={onClose}
      >
        {card}
      </Pressable>
    </Modal>
  );
}

export function BerlinMapScreen({
  theme,
  store,
  emergencyNumber,
  onBack,
  onPressEmergency,
  onOpenRelatedCard,
}: BerlinMapScreenProps) {
  const [viewMode, setViewMode] = useState<ViewMode>("map");
  const [selectedCategory, setSelectedCategory] = useState<
    BerlinMapCategory | "all"
  >("all");
  const [query, setQuery] = useState("");
  const [selectedArea, setSelectedArea] = useState<BerlinReferenceArea>(() =>
    store.getDefaultReferenceArea()
  );
  const [gpsOrigin, setGpsOrigin] = useState<GeoCoordinate | null>(null);
  const [gpsStatusMessage, setGpsStatusMessage] = useState("");
  const [isLocatingGps, setIsLocatingGps] = useState(false);
  const [selectedPointId, setSelectedPointId] = useState<string | null>(null);
  const [focusNonce, setFocusNonce] = useState(0);
  const [areaModalVisible, setAreaModalVisible] = useState(false);
  const [radioModalVisible, setRadioModalVisible] = useState(false);

  const bounds = useMemo(() => store.getBounds(), [store]);
  const categories = useMemo(() => store.getCategories(), [store]);
  const referenceAreas = useMemo(() => store.getReferenceAreas(), [store]);
  const radioStations = useMemo(() => store.getEmergencyRadio(), [store]);
  const totalCount = useMemo(() => store.listPoints().length, [store]);

  const origin: GeoCoordinate = useMemo(
    () =>
      gpsOrigin ?? {
        lat: selectedArea.lat,
        lng: selectedArea.lng,
      },
    [gpsOrigin, selectedArea.lat, selectedArea.lng]
  );

  const points = useMemo(
    () =>
      store.queryPoints({
        category: selectedCategory,
        query,
        origin,
      }),
    [store, selectedCategory, query, origin]
  );

  const selectedPoint = useMemo(() => {
    if (!selectedPointId) return null;
    const fromVisible = points.find((item) => item.point.id === selectedPointId);
    if (fromVisible) return fromVisible;
    return store.getPointWithDistance(selectedPointId, origin);
  }, [selectedPointId, points, store, origin]);

  const nearestByCategory = useMemo(
    () => store.getNearestByCategory(origin),
    [store, origin]
  );

  const nearestQuickCards = useMemo(() => {
    return NEAREST_QUICK_SLOTS.map((slot) => ({
      ...slot,
      item: nearestByCategory[slot.cat] ?? null,
    })).filter(
      (
        entry
      ): entry is {
        cat: BerlinMapCategory;
        shortTitle: string;
        item: BerlinPointWithDistance;
      } => entry.item !== null
    );
  }, [nearestByCategory]);

  const hasActiveFilter = query.trim().length > 0 || selectedCategory !== "all";
  const areaDisplayLabel = gpsOrigin
    ? "Current GPS · Berlin"
    : selectedArea.name;

  const handleToggleViewMode = useCallback((nextMode: ViewMode) => {
    Haptics.selectionAsync().catch(() => {});
    setViewMode(nextMode);
  }, []);

  const handleSelectCategory = useCallback(
    (nextCat: BerlinMapCategory | "all") => {
      Haptics.selectionAsync().catch(() => {});
      setSelectedCategory(nextCat);
    },
    []
  );

  const handleResetFilters = useCallback(() => {
    Haptics.selectionAsync().catch(() => {});
    setQuery("");
    setSelectedCategory("all");
  }, []);

  const handleSelectPointOnMap = useCallback(
    (item: BerlinPointWithDistance | null) => {
      setSelectedPointId(item ? item.point.id : null);
    },
    []
  );

  const handleSelectNearestCard = useCallback(
    (item: BerlinPointWithDistance) => {
      Haptics.selectionAsync().catch(() => {});
      if (
        selectedCategory !== "all" &&
        selectedCategory !== item.point.category
      ) {
        setSelectedCategory("all");
      }
      if (query.trim().length > 0) {
        setQuery("");
      }
      setSelectedPointId(item.point.id);
      setFocusNonce((n) => n + 1);
    },
    [selectedCategory, query]
  );

  const handleSelectListRow = useCallback((item: BerlinPointWithDistance) => {
    Haptics.selectionAsync().catch(() => {});
    setSelectedPointId(item.point.id);
    setViewMode("map");
    setFocusNonce((n) => n + 1);
  }, []);

  const handleSelectReferenceArea = useCallback((area: BerlinReferenceArea) => {
    Haptics.selectionAsync().catch(() => {});
    setSelectedArea(area);
    setGpsOrigin(null);
    setGpsStatusMessage("");
    setSelectedPointId(null);
    setAreaModalVisible(false);
    setFocusNonce((n) => n + 1);
  }, []);

  const handleUseGps = useCallback(async () => {
    if (isLocatingGps) return;
    Haptics.selectionAsync().catch(() => {});
    setIsLocatingGps(true);
    setGpsStatusMessage("");
    try {
      const result = await requestBrowserOrDeviceLocation(bounds);
      if (result.ok) {
        setGpsOrigin(result.coord);
        setGpsStatusMessage("");
        setSelectedPointId(null);
        setAreaModalVisible(false);
        setFocusNonce((n) => n + 1);
      } else {
        setGpsStatusMessage(result.message);
      }
    } finally {
      setIsLocatingGps(false);
    }
  }, [bounds, isLocatingGps]);

  const handleOpenGuide = useCallback(
    (cardId: string) => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      onOpenRelatedCard?.(cardId);
    },
    [onOpenRelatedCard]
  );

  const selectedVisual = selectedPoint
    ? getCategoryVisual(selectedPoint.point.category, theme)
    : null;
  const activeSegmentBg =
    theme.mode === "dark" ? theme.surface3 : theme.surface2;
  const quickCardBg = theme.mode === "dark" ? theme.surface2 : theme.bg;

  return (
    <View style={styles.flex}>
      {/* Pinned Top Sub-Navigation, Search, Category Filters & Area Strip */}
      <View
        style={[
          styles.stickyControls,
          { borderBottomColor: theme.border, backgroundColor: theme.bg },
        ]}
      >
        {/* Sub-Nav Bar: < Back | Berlin Map | Map/List Segmented Pill */}
        <View style={styles.topBar}>
          <Pressable
            onPress={() => {
              Haptics.selectionAsync().catch(() => {});
              onBack();
            }}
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
            Offline Map
          </Text>

          <View
            style={[
              styles.segmentPill,
              { backgroundColor: theme.surface, borderColor: theme.border },
            ]}
          >
            <Pressable
              onPress={() => handleToggleViewMode("map")}
              accessibilityRole="button"
              accessibilityLabel="Map view"
              accessibilityState={{ selected: viewMode === "map" }}
              style={[
                styles.segmentBtn,
                viewMode === "map" && { backgroundColor: activeSegmentBg },
              ]}
            >
              <Text
                style={[
                  styles.segmentText,
                  {
                    color: viewMode === "map" ? theme.text : theme.text3,
                    fontWeight: viewMode === "map" ? "600" : "500",
                  },
                ]}
              >
                Map
              </Text>
            </Pressable>
            <Pressable
              onPress={() => handleToggleViewMode("list")}
              accessibilityRole="button"
              accessibilityLabel="List view"
              accessibilityState={{ selected: viewMode === "list" }}
              style={[
                styles.segmentBtn,
                viewMode === "list" && { backgroundColor: activeSegmentBg },
              ]}
            >
              <Text
                style={[
                  styles.segmentText,
                  {
                    color: viewMode === "list" ? theme.text : theme.text3,
                    fontWeight: viewMode === "list" ? "600" : "500",
                  },
                ]}
              >
                List
              </Text>
            </Pressable>
          </View>
        </View>

        {/* Search Input */}
        <View style={styles.searchWrap}>
          <View
            style={[
              styles.searchBar,
              { backgroundColor: theme.surface, borderColor: theme.border },
            ]}
          >
            <Ionicons name="search" size={15} color={theme.text3} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search water, shelter, Kreuzberg…"
              placeholderTextColor={theme.text3}
              returnKeyType="search"
              style={[
                styles.searchInput,
                { color: theme.text },
                WEB_INPUT_STYLE,
              ]}
            />
            {query.length > 0 && (
              <Pressable
                onPress={() => setQuery("")}
                accessibilityRole="button"
                accessibilityLabel="Clear map search"
                hitSlop={8}
              >
                <Ionicons name="close-circle" size={16} color={theme.text3} />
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
            onPress={() => handleSelectCategory("all")}
            accessibilityRole="button"
            accessibilityState={{ selected: selectedCategory === "all" }}
            style={({ pressed }) => [
              styles.catPill,
              {
                backgroundColor:
                  selectedCategory === "all" ? theme.blue : theme.surface,
                borderColor:
                  selectedCategory === "all" ? theme.blue : theme.border,
                opacity: pressed ? 0.8 : 1,
              },
            ]}
          >
            <Text
              style={[
                styles.catText,
                {
                  color: selectedCategory === "all" ? "#FFFFFF" : theme.text,
                  fontWeight: selectedCategory === "all" ? "600" : "500",
                },
              ]}
            >
              All ({totalCount})
            </Text>
          </Pressable>

          {categories.map((cat) => {
            const active = selectedCategory === cat.id;
            const visual = getCategoryVisual(cat.id, theme);
            return (
              <Pressable
                key={cat.id}
                onPress={() => handleSelectCategory(cat.id)}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                style={({ pressed }) => [
                  styles.catPill,
                  {
                    backgroundColor: active ? visual.color : theme.surface,
                    borderColor: active ? visual.color : theme.border,
                    opacity: pressed ? 0.8 : 1,
                  },
                ]}
              >
                <Ionicons
                  name={visual.icon}
                  size={13}
                  color={active ? "#FFFFFF" : visual.color}
                />
                <Text
                  style={[
                    styles.catText,
                    {
                      color: active ? "#FFFFFF" : theme.text,
                      fontWeight: active ? "600" : "500",
                    },
                  ]}
                >
                  {cat.shortLabel}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {/* Compact Your Area Strip + FM Radio Action */}
        <View style={styles.areaStrip}>
          <Pressable
            onPress={() => {
              Haptics.selectionAsync().catch(() => {});
              setGpsStatusMessage("");
              setAreaModalVisible(true);
            }}
            accessibilityRole="button"
            accessibilityLabel={`Current Berlin area ${areaDisplayLabel}. Tap to change`}
            hitSlop={6}
            style={({ pressed }) => [
              styles.areaLeftBtn,
              { opacity: pressed ? 0.72 : 1 },
            ]}
          >
            <Ionicons name="location" size={14} color={theme.blue} />
            <Text
              numberOfLines={1}
              ellipsizeMode="tail"
              style={[styles.areaText, { color: theme.text2 }]}
            >
              Near:{" "}
              <Text style={[styles.areaNameBold, { color: theme.text }]}>
                {areaDisplayLabel}
              </Text>
            </Text>
            <View
              style={[
                styles.changePill,
                { backgroundColor: theme.surface, borderColor: theme.border },
              ]}
            >
              <Text style={[styles.changePillText, { color: theme.blue }]}>
                Change
              </Text>
            </View>
          </Pressable>

          <Pressable
            onPress={() => {
              Haptics.selectionAsync().catch(() => {});
              setRadioModalVisible(true);
            }}
            accessibilityRole="button"
            accessibilityLabel="Open Berlin emergency FM radio frequencies"
            hitSlop={6}
            style={({ pressed }) => [
              styles.radioPill,
              {
                backgroundColor: pressed ? theme.surface2 : theme.surface,
                borderColor: theme.border,
              },
            ]}
          >
            <Ionicons name="radio-outline" size={13} color={theme.amber} />
            <Text style={[styles.radioPillText, { color: theme.text }]}>
              FM Radio
            </Text>
          </Pressable>
        </View>
      </View>

      {/* Main Content Slot: Interactive Map View OR Inset-Grouped List View */}
      {viewMode === "map" ? (
        <View style={styles.flex}>
          <BerlinMapCanvas
            theme={theme}
            bounds={bounds}
            points={points}
            origin={origin}
            selectedPoint={selectedPoint}
            focusNonce={focusNonce}
            onSelectPoint={handleSelectPointOnMap}
          />

          {/* Docked Bottom Apple Card */}
          <View
            style={[
              styles.dockedCard,
              { backgroundColor: theme.surface, borderTopColor: theme.border },
            ]}
          >
            {selectedPoint && selectedVisual ? (
              <View style={styles.detailWrap}>
                {/* Title Row */}
                <View style={styles.detailHeaderRow}>
                  <View
                    style={[
                      styles.detailBadge,
                      { backgroundColor: selectedVisual.soft },
                    ]}
                  >
                    <Ionicons
                      name={selectedVisual.icon}
                      size={16}
                      color={selectedVisual.color}
                    />
                  </View>

                  <View style={styles.detailTitleCol}>
                    <Text
                      numberOfLines={1}
                      ellipsizeMode="tail"
                      style={[styles.detailName, { color: theme.text }]}
                    >
                      {selectedPoint.point.name}
                    </Text>
                    <Text
                      numberOfLines={1}
                      ellipsizeMode="tail"
                      style={[styles.detailGermanType, { color: theme.text2 }]}
                    >
                      {selectedPoint.point.german_type}
                    </Text>
                  </View>

                  <Pressable
                    onPress={() => {
                      Haptics.selectionAsync().catch(() => {});
                      setSelectedPointId(null);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel="Close location details"
                    hitSlop={10}
                    style={({ pressed }) => [
                      styles.closeCircleBtn,
                      {
                        backgroundColor: theme.surface2,
                        opacity: pressed ? 0.7 : 1,
                      },
                    ]}
                  >
                    <Ionicons name="close" size={15} color={theme.text2} />
                  </Pressable>
                </View>

                {/* Address + Bold Distance/Walk/Compass Pill */}
                <View style={styles.detailMetaRow}>
                  <Text
                    numberOfLines={1}
                    ellipsizeMode="tail"
                    style={[styles.detailAddress, { color: theme.text2 }]}
                  >
                    {selectedPoint.point.address} ·{" "}
                    {selectedPoint.point.district}
                  </Text>
                  <View
                    style={[
                      styles.distancePill,
                      { backgroundColor: selectedVisual.soft },
                    ]}
                  >
                    <Text
                      style={[
                        styles.distancePillText,
                        { color: selectedVisual.color },
                      ]}
                    >
                      {selectedPoint.formattedDistance} · ~
                      {selectedPoint.walkingMinutes} min ·{" "}
                      {selectedPoint.compass}
                    </Text>
                  </View>
                </View>

                {/* Horizontal Services Chips */}
                {selectedPoint.point.services.length > 0 && (
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.servicesRow}
                  >
                    {selectedPoint.point.services.map((service) => (
                      <View
                        key={service}
                        style={[
                          styles.serviceChip,
                          { backgroundColor: theme.surface2 },
                        ]}
                      >
                        <Text
                          style={[
                            styles.serviceChipText,
                            { color: theme.text2 },
                          ]}
                        >
                          {service}
                        </Text>
                      </View>
                    ))}
                  </ScrollView>
                )}

                {/* Concise Blackout Caution / Info Strip */}
                {!!selectedPoint.point.blackout_notes && (
                  <View
                    style={[
                      styles.noteStrip,
                      {
                        backgroundColor: theme.amberSoft,
                        borderLeftColor: theme.amber,
                      },
                    ]}
                  >
                    <Text
                      numberOfLines={2}
                      ellipsizeMode="tail"
                      style={[styles.noteStripText, { color: theme.text }]}
                    >
                      {selectedPoint.point.blackout_notes}
                    </Text>
                  </View>
                )}

                {/* Coordinates + Hours + Optional Open Related Guide Pill */}
                <View style={styles.detailFooterRow}>
                  <Text
                    numberOfLines={1}
                    ellipsizeMode="tail"
                    style={[styles.coordsText, { color: theme.text3 }]}
                  >
                    {selectedPoint.point.lat.toFixed(4)},{" "}
                    {selectedPoint.point.lng.toFixed(4)}
                    {selectedPoint.point.hours
                      ? ` · ${selectedPoint.point.hours}`
                      : ""}
                  </Text>

                  {selectedPoint.point.related_card_id && onOpenRelatedCard ? (
                    <Pressable
                      onPress={() =>
                        handleOpenGuide(selectedPoint.point.related_card_id!)
                      }
                      accessibilityRole="button"
                      accessibilityLabel="Open related emergency guide"
                      hitSlop={6}
                      style={({ pressed }) => [
                        styles.openGuidePill,
                        {
                          backgroundColor: theme.blue,
                          opacity: pressed ? 0.8 : 1,
                        },
                      ]}
                    >
                      <Text style={styles.openGuideText}>Open guide</Text>
                      <Ionicons
                        name="chevron-forward"
                        size={13}
                        color="#FFFFFF"
                      />
                    </Pressable>
                  ) : null}
                </View>
              </View>
            ) : points.length === 0 ? (
              <View style={styles.emptyDockWrap}>
                <Text style={[styles.emptyDockTitle, { color: theme.text }]}>
                  No matching Berlin locations
                </Text>
                <Pressable
                  onPress={handleResetFilters}
                  accessibilityRole="button"
                  hitSlop={8}
                  style={({ pressed }) => [
                    styles.resetPill,
                    {
                      backgroundColor: theme.surface2,
                      opacity: pressed ? 0.75 : 1,
                    },
                  ]}
                >
                  <Text style={[styles.resetPillText, { color: theme.blue }]}>
                    Reset filters
                  </Text>
                </Pressable>
              </View>
            ) : (
              <View style={styles.nearestWrap}>
                <View style={styles.nearestHeaderRow}>
                  <Text style={[styles.nearestEyebrow, { color: theme.text3 }]}>
                    NEAREST TO YOU
                  </Text>
                  <Text style={[styles.nearestCount, { color: theme.text3 }]}>
                    {hasActiveFilter
                      ? `${points.length} shown`
                      : `${totalCount} bundled offline`}
                  </Text>
                </View>

                <View style={styles.nearestRow}>
                  {nearestQuickCards.map(({ cat, shortTitle, item }) => {
                    const visual = getCategoryVisual(cat, theme);
                    return (
                      <Pressable
                        key={cat}
                        onPress={() => handleSelectNearestCard(item)}
                        accessibilityRole="button"
                        accessibilityLabel={`Nearest ${shortTitle}: ${item.point.name}, about ${item.walkingMinutes} minutes walk`}
                        style={({ pressed }) => [
                          styles.nearestCard,
                          {
                            backgroundColor: pressed
                              ? theme.surface2
                              : quickCardBg,
                            borderColor: theme.border,
                          },
                        ]}
                      >
                        <View style={styles.nearestCardTop}>
                          <Ionicons
                            name={visual.icon}
                            size={12}
                            color={visual.color}
                          />
                          <Text
                            numberOfLines={1}
                            style={[
                              styles.nearestCatLabel,
                              { color: visual.color },
                            ]}
                          >
                            {shortTitle}
                          </Text>
                        </View>
                        <Text
                          numberOfLines={1}
                          ellipsizeMode="tail"
                          style={[styles.nearestName, { color: theme.text }]}
                        >
                          {item.point.name}
                        </Text>
                        <Text
                          numberOfLines={1}
                          style={[styles.nearestWalk, { color: theme.text2 }]}
                        >
                          ~{item.walkingMinutes} min · {item.formattedDistance}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                <Text style={[styles.dockHint, { color: theme.text3 }]}>
                  Tap any pin · {totalCount} locations bundled offline
                </Text>
              </View>
            )}
          </View>
        </View>
      ) : (
        /* List View: Apple Health Inset-Grouped Distance-Sorted List */
        <ScrollView
          style={styles.flex}
          contentContainerStyle={styles.listContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.listSection}>
            {points.length > 0 ? (
              <View
                style={[
                  styles.groupCard,
                  { backgroundColor: theme.surface, borderColor: theme.border },
                ]}
              >
                {points.map((item, idx) => {
                  const visual = getCategoryVisual(item.point.category, theme);
                  const isSelected = selectedPointId === item.point.id;
                  return (
                    <React.Fragment key={item.point.id}>
                      {idx > 0 && (
                        <View
                          style={[
                            styles.listDivider,
                            { backgroundColor: theme.border },
                          ]}
                        />
                      )}
                      <Pressable
                        onPress={() => handleSelectListRow(item)}
                        accessibilityRole="button"
                        accessibilityLabel={`${item.point.name}, ${item.point.district}, ${item.formattedDistance}, ${item.walkingMinutes} minutes walk ${item.compass}`}
                        style={({ pressed }) => [
                          styles.listRow,
                          (pressed || isSelected) && {
                            backgroundColor: theme.surface2,
                          },
                        ]}
                      >
                        <View
                          style={[
                            styles.listIconCircle,
                            { backgroundColor: visual.soft },
                          ]}
                        >
                          <Ionicons
                            name={visual.icon}
                            size={15}
                            color={visual.color}
                          />
                        </View>

                        <View style={styles.listMainCol}>
                          <Text
                            numberOfLines={1}
                            ellipsizeMode="tail"
                            style={[styles.listTitle, { color: theme.text }]}
                          >
                            {item.point.name}
                          </Text>
                          <Text
                            numberOfLines={1}
                            ellipsizeMode="tail"
                            style={[styles.listSub, { color: theme.text2 }]}
                          >
                            {item.point.german_type} · {item.point.district}
                          </Text>
                        </View>

                        <View style={styles.listRightCol}>
                          <Text
                            style={[styles.listWalkTime, { color: theme.text }]}
                          >
                            ~{item.walkingMinutes} min
                          </Text>
                          <Text
                            style={[styles.listDistMeta, { color: theme.text2 }]}
                          >
                            {item.formattedDistance} · {item.compass}
                          </Text>
                        </View>

                        <Ionicons
                          name="chevron-forward"
                          size={15}
                          color={theme.text3}
                        />
                      </Pressable>
                    </React.Fragment>
                  );
                })}
              </View>
            ) : (
              <View
                style={[
                  styles.emptyListCard,
                  { backgroundColor: theme.surface, borderColor: theme.border },
                ]}
              >
                <View
                  style={[
                    styles.emptyIconWrap,
                    { backgroundColor: theme.surface2 },
                  ]}
                >
                  <Ionicons name="map-outline" size={18} color={theme.text3} />
                </View>
                <Text style={[styles.emptyTitle, { color: theme.text }]}>
                  No matching locations
                </Text>
                <Text style={[styles.emptySub, { color: theme.text2 }]}>
                  Try a district name like Mitte, Kreuzberg, or Neukölln, or
                  clear filters.
                </Text>
                <Pressable
                  onPress={handleResetFilters}
                  accessibilityRole="button"
                  hitSlop={8}
                  style={({ pressed }) => [
                    styles.resetPill,
                    {
                      backgroundColor: theme.surface2,
                      opacity: pressed ? 0.75 : 1,
                    },
                  ]}
                >
                  <Text style={[styles.resetPillText, { color: theme.blue }]}>
                    Reset filters
                  </Text>
                </Pressable>
              </View>
            )}
          </View>

          {/* Quiet Berlin Emergency FM Radio Inset Card */}
          {radioStations.length > 0 && (
            <View style={styles.radioCardSection}>
              <Text style={[styles.sectionEyebrow, { color: theme.text3 }]}>
                BERLIN EMERGENCY FM RADIO · BATTERY RADIO
              </Text>
              <View
                style={[
                  styles.groupCard,
                  { backgroundColor: theme.surface, borderColor: theme.border },
                ]}
              >
                {radioStations.map((station, idx) => (
                  <React.Fragment key={station.frequency_fm}>
                    {idx > 0 && (
                      <View
                        style={[
                          styles.insetDivider,
                          { backgroundColor: theme.border },
                        ]}
                      />
                    )}
                    <View style={styles.radioRow}>
                      <View
                        style={[
                          styles.freqBadge,
                          { backgroundColor: theme.amberSoft },
                        ]}
                      >
                        <Text
                          style={[styles.freqText, { color: theme.amber }]}
                        >
                          {station.frequency_fm}
                        </Text>
                      </View>
                      <View style={styles.radioTextCol}>
                        <Text
                          style={[styles.radioStation, { color: theme.text }]}
                        >
                          {station.station}
                        </Text>
                        <Text
                          style={[styles.radioNotes, { color: theme.text2 }]}
                        >
                          {station.notes}
                        </Text>
                      </View>
                    </View>
                  </React.Fragment>
                ))}
              </View>
            </View>
          )}

          {/* Quiet Emergency Footer Action (matches BrowseFallbackScreen) */}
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
        </ScrollView>
      )}

      {/* Bottom Sheet: Select Berlin Reference Area or Device GPS */}
      <SheetShell
        visible={areaModalVisible}
        theme={theme}
        onClose={() => setAreaModalVisible(false)}
      >
        <View style={styles.sheetHeader}>
          <Text style={[styles.sheetTitle, { color: theme.text }]}>
            Your Berlin Area
          </Text>
          <Pressable
            onPress={() => setAreaModalVisible(false)}
            accessibilityRole="button"
            accessibilityLabel="Close area selector"
            hitSlop={10}
            style={[
              styles.closeCircleBtn,
              { backgroundColor: theme.surface2 },
            ]}
          >
            <Ionicons name="close" size={16} color={theme.text2} />
          </Pressable>
        </View>
        <Text style={[styles.sheetSub, { color: theme.text2 }]}>
          Walking times and directions calculate 100% offline from your selected
          area.
        </Text>

        {/* Optional Device / Browser GPS Action */}
        <Pressable
          onPress={handleUseGps}
          disabled={isLocatingGps}
          accessibilityRole="button"
          accessibilityLabel="Use current device GPS location"
          style={({ pressed }) => [
            styles.gpsBtn,
            {
              backgroundColor: theme.surface2,
              borderColor: theme.border,
              opacity: pressed || isLocatingGps ? 0.75 : 1,
            },
          ]}
        >
          {isLocatingGps ? (
            <ActivityIndicator size="small" color={theme.blue} />
          ) : (
            <Ionicons name="locate" size={16} color={theme.blue} />
          )}
          <Text style={[styles.gpsBtnText, { color: theme.blue }]}>
            {isLocatingGps ? "Checking device GPS…" : "Use GPS (Offline)"}
          </Text>
        </Pressable>

        {!!gpsStatusMessage && (
          <View
            style={[
              styles.gpsNoteBox,
              {
                backgroundColor: theme.amberSoft,
                borderLeftColor: theme.amber,
              },
            ]}
          >
            <Text style={[styles.gpsNoteText, { color: theme.text }]}>
              {gpsStatusMessage}
            </Text>
          </View>
        )}

        <ScrollView
          style={styles.sheetListScroll}
          showsVerticalScrollIndicator={false}
        >
          <View
            style={[
              styles.sheetGroupCard,
              { backgroundColor: theme.bg, borderColor: theme.border },
            ]}
          >
            {referenceAreas.map((area, idx) => {
              const active = !gpsOrigin && selectedArea.id === area.id;
              return (
                <React.Fragment key={area.id}>
                  {idx > 0 && (
                    <View
                      style={[
                        styles.insetDivider,
                        { backgroundColor: theme.border },
                      ]}
                    />
                  )}
                  <Pressable
                    onPress={() => handleSelectReferenceArea(area)}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    style={({ pressed }) => [
                      styles.areaOptionRow,
                      pressed && { backgroundColor: theme.surface2 },
                    ]}
                  >
                    <View style={styles.areaOptionTextCol}>
                      <Text
                        numberOfLines={1}
                        style={[styles.areaOptionName, { color: theme.text }]}
                      >
                        {area.name}
                      </Text>
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.areaOptionDistrict,
                          { color: theme.text2 },
                        ]}
                      >
                        {area.district}
                      </Text>
                    </View>
                    {active && (
                      <Ionicons
                        name="checkmark-circle"
                        size={19}
                        color={theme.blue}
                      />
                    )}
                  </Pressable>
                </React.Fragment>
              );
            })}
          </View>
        </ScrollView>
      </SheetShell>

      {/* Bottom Sheet: Berlin Emergency FM Radio */}
      <SheetShell
        visible={radioModalVisible}
        theme={theme}
        onClose={() => setRadioModalVisible(false)}
      >
        <View style={styles.sheetHeader}>
          <View style={styles.radioSheetTitleRow}>
            <Ionicons name="radio" size={18} color={theme.amber} />
            <Text style={[styles.sheetTitle, { color: theme.text }]}>
              Emergency FM Radio
            </Text>
          </View>
          <Pressable
            onPress={() => setRadioModalVisible(false)}
            accessibilityRole="button"
            accessibilityLabel="Close FM radio frequencies"
            hitSlop={10}
            style={[
              styles.closeCircleBtn,
              { backgroundColor: theme.surface2 },
            ]}
          >
            <Ionicons name="close" size={16} color={theme.text2} />
          </Pressable>
        </View>
        <Text style={[styles.sheetSub, { color: theme.text2 }]}>
          During a Berlin blackout when cellular networks fail, tune a
          battery-powered or hand-crank FM radio to these official stations:
        </Text>

        <View
          style={[
            styles.sheetGroupCard,
            { backgroundColor: theme.bg, borderColor: theme.border },
          ]}
        >
          {radioStations.map((station, idx) => (
            <React.Fragment key={station.frequency_fm}>
              {idx > 0 && (
                <View
                  style={[
                    styles.insetDivider,
                    { backgroundColor: theme.border },
                  ]}
                />
              )}
              <View style={styles.radioRow}>
                <View
                  style={[
                    styles.freqBadge,
                    { backgroundColor: theme.amberSoft },
                  ]}
                >
                  <Text style={[styles.freqText, { color: theme.amber }]}>
                    {station.frequency_fm}
                  </Text>
                </View>
                <View style={styles.radioTextCol}>
                  <Text style={[styles.radioStation, { color: theme.text }]}>
                    {station.station}
                  </Text>
                  <Text style={[styles.radioNotes, { color: theme.text2 }]}>
                    {station.notes}
                  </Text>
                </View>
              </View>
            </React.Fragment>
          ))}
        </View>
      </SheetShell>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  stickyControls: {
    gap: 8,
    paddingBottom: 9,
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
    minWidth: 74,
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
  segmentPill: {
    flexDirection: "row",
    alignItems: "center",
    padding: 2,
    borderRadius: 999,
    borderWidth: 1,
    minWidth: 88,
  },
  segmentBtn: {
    flex: 1,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    alignItems: "center",
  },
  segmentText: {
    fontSize: 12,
  },
  searchWrap: {
    paddingHorizontal: 20,
  },
  searchBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 13,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    fontSize: 14.5,
    padding: 0,
  },
  catScroll: {
    flexGrow: 0,
  },
  catRow: {
    paddingHorizontal: 20,
    gap: 7,
    paddingVertical: 1,
  },
  catPill: {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  catText: {
    fontSize: 12.5,
  },
  areaStrip: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 20,
  },
  areaLeftBtn: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  areaText: {
    flexShrink: 1,
    fontSize: 12.5,
  },
  areaNameBold: {
    fontWeight: "600",
  },
  changePill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
    flexShrink: 0,
  },
  changePillText: {
    fontSize: 11.5,
    fontWeight: "600",
  },
  radioPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    flexShrink: 0,
  },
  radioPillText: {
    fontSize: 11.5,
    fontWeight: "600",
  },

  // Docked bottom card in Map view
  dockedCard: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingTop: 11,
    paddingBottom: 11,
  },
  detailWrap: {
    gap: 7,
  },
  detailHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  detailBadge: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  detailTitleCol: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  detailName: {
    fontSize: 15,
    fontWeight: "700",
    letterSpacing: -0.2,
  },
  detailGermanType: {
    fontSize: 12,
    fontWeight: "500",
  },
  closeCircleBtn: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  detailMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  detailAddress: {
    flex: 1,
    minWidth: 0,
    fontSize: 12,
  },
  distancePill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    flexShrink: 0,
  },
  distancePillText: {
    fontSize: 11.5,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  servicesRow: {
    gap: 6,
  },
  serviceChip: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  serviceChipText: {
    fontSize: 11,
    fontWeight: "500",
  },
  noteStrip: {
    borderLeftWidth: 3,
    borderRadius: 9,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  noteStripText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "500",
  },
  detailFooterRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginTop: 1,
  },
  coordsText: {
    flex: 1,
    minWidth: 0,
    fontSize: 11,
    fontVariant: ["tabular-nums"],
  },
  openGuidePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    flexShrink: 0,
  },
  openGuideText: {
    color: "#FFFFFF",
    fontSize: 12,
    fontWeight: "600",
  },

  // Nearest-to-You docked card (unselected state)
  nearestWrap: {
    gap: 8,
  },
  nearestHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  nearestEyebrow: {
    fontSize: 10.5,
    fontWeight: "600",
    letterSpacing: 0.7,
  },
  nearestCount: {
    fontSize: 11,
    fontWeight: "500",
    fontVariant: ["tabular-nums"],
  },
  nearestRow: {
    flexDirection: "row",
    gap: 7,
  },
  nearestCard: {
    flex: 1,
    minWidth: 0,
    borderRadius: 13,
    borderWidth: 1,
    paddingHorizontal: 9,
    paddingVertical: 8,
    gap: 3,
  },
  nearestCardTop: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  nearestCatLabel: {
    fontSize: 11,
    fontWeight: "700",
  },
  nearestName: {
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: -0.1,
  },
  nearestWalk: {
    fontSize: 11,
    fontWeight: "500",
    fontVariant: ["tabular-nums"],
  },
  dockHint: {
    fontSize: 11,
    textAlign: "center",
  },
  emptyDockWrap: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 8,
  },
  emptyDockTitle: {
    fontSize: 14,
    fontWeight: "600",
  },

  // List View
  listContent: {
    paddingTop: 12,
    paddingBottom: 28,
    paddingHorizontal: 20,
    gap: 16,
  },
  listSection: {
    gap: 10,
  },
  groupCard: {
    borderRadius: 18,
    borderWidth: 1,
    overflow: "hidden",
  },
  listDivider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: 58,
  },
  insetDivider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: 16,
  },
  listRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  listIconCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  listMainCol: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  listTitle: {
    fontSize: 14.5,
    fontWeight: "600",
    lineHeight: 19,
  },
  listSub: {
    fontSize: 12.5,
    lineHeight: 17,
  },
  listRightCol: {
    alignItems: "flex-end",
    flexShrink: 0,
    gap: 1,
  },
  listWalkTime: {
    fontSize: 13,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  listDistMeta: {
    fontSize: 11.5,
    fontVariant: ["tabular-nums"],
  },
  emptyListCard: {
    borderRadius: 18,
    borderWidth: 1,
    paddingHorizontal: 20,
    paddingVertical: 26,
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
  },
  emptySub: {
    fontSize: 13,
    lineHeight: 18,
    textAlign: "center",
    maxWidth: 260,
  },
  resetPill: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    marginTop: 4,
  },
  resetPillText: {
    fontSize: 13,
    fontWeight: "600",
  },
  radioCardSection: {
    gap: 7,
  },
  sectionEyebrow: {
    fontSize: 11,
    fontWeight: "600",
    letterSpacing: 0.7,
    paddingHorizontal: 4,
  },
  radioRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  freqBadge: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 10,
    minWidth: 74,
    alignItems: "center",
    flexShrink: 0,
  },
  freqText: {
    fontSize: 12,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  radioTextCol: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  radioStation: {
    fontSize: 14,
    fontWeight: "600",
  },
  radioNotes: {
    fontSize: 12,
    lineHeight: 16,
  },
  footerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingTop: 2,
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

  // Bottom Sheets (Area Picker & FM Radio)
  webSheetLayer: {
    zIndex: 900,
    elevation: 900,
  },
  sheetBackdrop: {
    flex: 1,
    justifyContent: "flex-end",
    padding: 14,
  },
  sheetCard: {
    width: "100%",
    maxHeight: "82%",
    borderRadius: 24,
    borderWidth: 1,
    padding: 18,
    gap: 10,
  },
  sheetHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  radioSheetTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  sheetTitle: {
    fontSize: 18,
    fontWeight: "700",
    letterSpacing: -0.3,
  },
  sheetSub: {
    fontSize: 13,
    lineHeight: 18,
  },
  gpsBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    paddingVertical: 11,
    borderRadius: 14,
    borderWidth: 1,
  },
  gpsBtnText: {
    fontSize: 14,
    fontWeight: "600",
  },
  gpsNoteBox: {
    borderLeftWidth: 3,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  gpsNoteText: {
    fontSize: 12.5,
    lineHeight: 17,
    fontWeight: "500",
  },
  sheetListScroll: {
    maxHeight: 310,
  },
  sheetGroupCard: {
    borderRadius: 16,
    borderWidth: 1,
    overflow: "hidden",
  },
  areaOptionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  areaOptionTextCol: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  areaOptionName: {
    fontSize: 14,
    fontWeight: "600",
  },
  areaOptionDistrict: {
    fontSize: 12,
  },
});
