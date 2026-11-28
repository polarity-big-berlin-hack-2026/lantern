import React, { useEffect, useState } from "react";
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import type { LanternTheme } from "../theme";

export interface AndroidSimulatorFrameProps {
  theme: LanternTheme;
  children: React.ReactNode;
  isOffline?: boolean;
  canGoBack?: boolean;
  onBack?: () => void;
}

const DESKTOP_BREAKPOINT = 520;
const SCREEN_INNER_WIDTH = 416;
const BEZEL_PADDING = 8;
const BEZEL_BORDER = 1;
const FRAME_OUTER_WIDTH =
  SCREEN_INNER_WIDTH + BEZEL_PADDING * 2 + BEZEL_BORDER * 2;
const WEB_STYLE_ID = "lantern-android-simulator-styles";
const SCREEN_ELEMENT_ID = "lantern-android-screen";

const WEB_SIMULATOR_CSS = `
html, body, #root {
  margin: 0;
  padding: 0;
  height: 100%;
  overflow: hidden;
}
#${SCREEN_ELEMENT_ID},
#${SCREEN_ELEMENT_ID} * {
  scrollbar-width: none;
  -ms-overflow-style: none;
}
#${SCREEN_ELEMENT_ID}::-webkit-scrollbar,
#${SCREEN_ELEMENT_ID} *::-webkit-scrollbar {
  width: 0;
  height: 0;
  display: none;
}
#${SCREEN_ELEMENT_ID} input:focus,
#${SCREEN_ELEMENT_ID} textarea:focus,
#${SCREEN_ELEMENT_ID} [contenteditable]:focus {
  outline: none;
  box-shadow: none;
}
`;

function formatLocalTime(date: Date): string {
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

function computeFrameHeight(viewportHeight: number): number {
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) {
    return 800;
  }
  if (viewportHeight < 580) {
    return Math.max(400, viewportHeight - 16);
  }
  return Math.min(860, Math.max(560, viewportHeight - 20));
}

function WebAndroidSimulatorFrame({
  theme,
  children,
  isOffline = false,
  canGoBack = false,
  onBack,
}: AndroidSimulatorFrameProps) {
  const { width, height } = useWindowDimensions();
  const [clock, setClock] = useState<string>(() => formatLocalTime(new Date()));

  const isDesktopWeb = width > DESKTOP_BREAKPOINT;
  const isDark = theme.mode === "dark";
  const studioBg = isDark ? "#0B0B0F" : "#E5E5EC";

  // Inject clean scrollbar & focus-ring rules once on web (SSR-safe)
  useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    if (document.getElementById(WEB_STYLE_ID)) return;
    const styleEl = document.createElement("style");
    styleEl.id = WEB_STYLE_ID;
    styleEl.textContent = WEB_SIMULATOR_CSS;
    document.head?.appendChild(styleEl);
  }, []);

  // Keep page body backdrop synced so window resizes never flash mismatched edges
  useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;
    if (document.body) {
      document.body.style.backgroundColor = isDesktopWeb ? studioBg : theme.bg;
    }
  }, [isDesktopWeb, studioBg, theme.bg]);

  // Update Android status bar clock every 30 seconds
  useEffect(() => {
    if (!isDesktopWeb) return;
    setClock(formatLocalTime(new Date()));
    const intervalId = setInterval(() => {
      setClock(formatLocalTime(new Date()));
    }, 30_000);
    return () => clearInterval(intervalId);
  }, [isDesktopWeb]);

  // Narrow mobile web viewport: full-bleed with zero fake bezel
  if (!isDesktopWeb) {
    return (
      <View
        nativeID={SCREEN_ELEMENT_ID}
        style={[
          styles.mobileWebRoot,
          { backgroundColor: theme.bg },
          height > 0 ? { height } : null,
        ]}
      >
        {children}
      </View>
    );
  }

  const frameHeight = computeFrameHeight(height);
  const bezelBg = isDark ? "#18191D" : "#1D1E22";
  const bezelBorder = isDark
    ? "rgba(255, 255, 255, 0.14)"
    : "rgba(0, 0, 0, 0.22)";
  const hardwareButtonBg = isDark ? "#2E3036" : "#36383E";

  return (
    <View
      style={[
        styles.studioBackdrop,
        { backgroundColor: studioBg },
        height > 0 ? { height } : null,
      ]}
    >
      <View
        style={[
          styles.deviceWrap,
          { width: FRAME_OUTER_WIDTH, height: frameHeight },
        ]}
      >
        {/* Physical right-side hardware nubs (Volume Rocker + Power Button) */}
        <View
          pointerEvents="none"
          style={[
            styles.volumeRocker,
            { backgroundColor: hardwareButtonBg },
          ]}
        />
        <View
          pointerEvents="none"
          style={[
            styles.powerButton,
            { backgroundColor: hardwareButtonBg },
          ]}
        />

        {/* Matte Pixel-style Android Bezel */}
        <View
          style={[
            styles.bezel,
            {
              backgroundColor: bezelBg,
              borderColor: bezelBorder,
              shadowOpacity: isDark ? 0.62 : 0.22,
            },
          ]}
        >
          {/* Clipped Inner Android Screen */}
          <View
            nativeID={SCREEN_ELEMENT_ID}
            style={[styles.screenClip, { backgroundColor: theme.bg }]}
          >
            {/* Android Status Bar (~28px) */}
            <View
              pointerEvents="none"
              style={[styles.statusBar, { backgroundColor: theme.bg }]}
            >
              <View style={styles.statusLeft}>
                <Text style={[styles.statusClock, { color: theme.text }]}>
                  {clock}
                </Text>
              </View>

              {/* Front Punch-Hole Camera */}
              <View
                style={[
                  styles.cameraHole,
                  {
                    borderColor: isDark
                      ? "rgba(255, 255, 255, 0.08)"
                      : "rgba(0, 0, 0, 0.18)",
                  },
                ]}
              >
                <View style={styles.cameraLens} />
              </View>

              {/* Status Icons: Wi-Fi / Airplane, Cellular, Battery */}
              <View style={styles.statusRight}>
                <Ionicons
                  name={isOffline ? "airplane" : "wifi"}
                  size={12}
                  color={isOffline ? theme.amber : theme.text}
                />
                <Ionicons
                  name="cellular"
                  size={11}
                  color={isOffline ? theme.text3 : theme.text}
                />
                <Ionicons name="battery-full" size={14} color={theme.text} />
              </View>
            </View>

            {/* App Content & Modals Slot */}
            <View style={[styles.appSlot, { backgroundColor: theme.bg }]}>
              {children}
            </View>

            {/* Android Gesture Navigation Bar (~16px) */}
            <View style={[styles.gestureBar, { backgroundColor: theme.bg }]}>
              {canGoBack && onBack ? (
                <Pressable
                  onPress={onBack}
                  hitSlop={10}
                  accessibilityRole="button"
                  accessibilityLabel="Back"
                  style={({ pressed }) => [
                    styles.gestureBackBtn,
                    { opacity: pressed ? 0.45 : 0.85 },
                  ]}
                >
                  <Ionicons
                    name="chevron-back"
                    size={13}
                    color={theme.text2}
                  />
                </Pressable>
              ) : null}

              <View
                pointerEvents="none"
                style={[
                  styles.gesturePill,
                  { backgroundColor: theme.text3 },
                ]}
              />
            </View>
          </View>
        </View>
      </View>
    </View>
  );
}

export function AndroidSimulatorFrame(props: AndroidSimulatorFrameProps) {
  // Zero wrapper overhead on native Android / iOS
  if (Platform.OS !== "web") {
    return <>{props.children}</>;
  }
  return <WebAndroidSimulatorFrame {...props} />;
}

const styles = StyleSheet.create({
  mobileWebRoot: {
    flex: 1,
    width: "100%",
    position: "relative",
    overflow: "hidden",
  },
  studioBackdrop: {
    flex: 1,
    width: "100%",
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  deviceWrap: {
    position: "relative",
  },
  volumeRocker: {
    position: "absolute",
    right: -3,
    top: 136,
    width: 3,
    height: 60,
    borderTopRightRadius: 2,
    borderBottomRightRadius: 2,
  },
  powerButton: {
    position: "absolute",
    right: -3,
    top: 214,
    width: 3,
    height: 36,
    borderTopRightRadius: 2,
    borderBottomRightRadius: 2,
  },
  bezel: {
    width: "100%",
    height: "100%",
    padding: BEZEL_PADDING,
    borderRadius: 44,
    borderWidth: BEZEL_BORDER,
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 24 },
    shadowRadius: 46,
    elevation: 24,
  },
  screenClip: {
    flex: 1,
    borderRadius: 36,
    overflow: "hidden",
    position: "relative",
  },
  statusBar: {
    height: 28,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
  },
  statusLeft: {
    flex: 1,
    alignItems: "flex-start",
    justifyContent: "center",
  },
  statusClock: {
    fontSize: 11.5,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
    letterSpacing: 0.1,
  },
  cameraHole: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: "#090A0D",
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  cameraLens: {
    width: 3,
    height: 3,
    borderRadius: 1.5,
    backgroundColor: "#1E2638",
  },
  statusRight: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 5,
  },
  appSlot: {
    flex: 1,
    position: "relative",
    overflow: "hidden",
  },
  gestureBar: {
    height: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
  },
  gestureBackBtn: {
    position: "absolute",
    left: 20,
    top: 0,
    bottom: 0,
    paddingHorizontal: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  gesturePill: {
    width: 116,
    height: 4,
    borderRadius: 999,
    opacity: 0.65,
  },
});
