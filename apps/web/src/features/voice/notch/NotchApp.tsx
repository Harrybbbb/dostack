"use client";

import { type NotchGeometry, notchGeometrySchema } from "@agentos/contracts";
import { Box, chakra, Flex, Spinner, Text } from "@chakra-ui/react";
import { Check, CircleAlert, Hand, Mic, MicOff, Square } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { desktopBridge } from "@/lib/desktop";
import { pressable } from "@/theme/interactions";
import { durations, springs } from "@/theme/motion";
import { loadSilero } from "../vad/silero";
import { VoiceSession } from "../voice-session";
import { currentWorkspaceId, notchApi } from "./notch-api";
import { NotchController, type NotchTone, type NotchView } from "./notch-controller";

const TICK_MS = 250;
/** The concave corners where the notch meets the top edge of the screen. */
const EAR = 8;
/** Until the app says otherwise: a display without a notch and a standard menu bar. */
const DEFAULT_GEOMETRY: NotchGeometry = { notch: null, menuBarHeight: 32 };
/** macOS draws the notch, the menu bar and HUDs in SF Pro; the notch belongs with them. */
const SYSTEM_FONT = `-apple-system, BlinkMacSystemFont, "SF Pro Text", var(--font-sans), sans-serif`;

interface Shape {
  width: number;
  height: number;
  radius: number;
}

/** The notch's three shapes on this display: the hardware notch itself, a slim strip, and the full card. */
function shapesFor(geometry: NotchGeometry) {
  const band = geometry.notch?.height ?? Math.min(38, Math.max(28, geometry.menuBarHeight || 32));
  const core = geometry.notch?.width ?? 150;
  const hidden: Shape = geometry.notch
    ? { width: core, height: band, radius: 10 }
    : { width: core, height: 0, radius: 0 };
  const compact: Shape = { width: core + 2 * 76, height: band, radius: 12 };
  const expandedWidth = Math.round(Math.min(560, Math.max(440, core + 290)));
  return { band, core, hidden, compact, expandedWidth };
}

const TONE_COLOR: Record<NotchTone, string> = {
  normal: "notch.fgMuted",
  success: "status.success.solid",
  warning: "status.warning.solid",
  error: "status.error.solid",
};

const BARS = [0.55, 0.85, 1, 0.75, 0.5];

function LevelMeter({ level }: { level: number }) {
  return (
    <Flex align="center" gap="2px" h="3.5" aria-hidden>
      {BARS.map((weight, index) => (
        <Box
          key={index}
          w="2.5px"
          h="full"
          borderRadius="full"
          bg="notch.fg"
          transformOrigin="center"
          transition="transform 90ms linear"
          style={{ transform: `scaleY(${Math.max(0.2, Math.min(1, level * weight * 1.6))})` }}
        />
      ))}
    </Flex>
  );
}

/** The glyph on the notch's left: the microphone level while listening, otherwise how the run is doing. */
function Indicator({ view }: { view: NotchView }) {
  const icon = (node: ReactNode, color: string) => (
    <Box asChild boxSize="3.5" color={color} flexShrink={0}>
      {node}
    </Box>
  );
  if (view.mic === "listening") return <LevelMeter level={view.level} />;
  if (view.mic === "connecting") return icon(<Mic aria-hidden strokeWidth={2.25} />, "notch.fgMuted");
  if (view.action === "microphone-settings") return icon(<MicOff aria-hidden strokeWidth={2.25} />, TONE_COLOR.error);
  if (view.approval || view.status === "Needs you")
    return icon(<Hand aria-hidden strokeWidth={2.25} />, TONE_COLOR.warning);
  if (view.status === "Working") return <Spinner size="xs" color="notch.fg" borderWidth="1.5px" />;
  if (view.status === "Done") return icon(<Check aria-hidden strokeWidth={2.75} />, TONE_COLOR.success);
  if (view.tone === "error") return icon(<CircleAlert aria-hidden strokeWidth={2.25} />, TONE_COLOR.error);
  if (view.status === "Stopped") return icon(<Square aria-hidden fill="currentColor" />, "notch.fgMuted");
  return icon(<Mic aria-hidden strokeWidth={2.25} />, "notch.fgSubtle");
}

function NotchButton({
  children,
  primary = false,
  onClick,
  label,
}: {
  children: ReactNode;
  primary?: boolean;
  onClick: () => void;
  label?: string;
}) {
  return (
    <chakra.button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      display="inline-flex"
      alignItems="center"
      justifyContent="center"
      gap="1"
      h="7"
      minW="7"
      px={label ? "0" : "3"}
      borderRadius="full"
      fontSize="12px"
      fontWeight="semibold"
      flexShrink={0}
      bg={primary ? "notch.fg" : "notch.fill"}
      color={primary ? "notch.bg" : "notch.fg"}
      _hover={{ bg: primary ? "notch.fgMuted" : "notch.fillHover" }}
      _focusVisible={{ outline: "2px solid", outlineColor: "notch.fgMuted", outlineOffset: "1px" }}
      {...pressable}
    >
      {children}
    </chakra.button>
  );
}

/**
 * The voice notch in DoStack for Mac (ADR 0017). Lives in a transparent, click-through window over the
 * menu bar: it grows out of the Mac's notch while DoStack listens, shows what it heard and what the agent
 * is doing, takes approvals, and folds back into the notch when there's nothing left to show.
 */
const noSubscription = () => () => undefined;

export function NotchApp() {
  // Only on the client: the server renders what a browser without the Mac app sees (nothing to hydrate apart).
  const desktop = useSyncExternalStore(noSubscription, desktopBridge, () => null);
  const hydrated = useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );
  const inBrowser = hydrated && !desktop;
  const [controller] = useState(
    () =>
      new NotchController({
        api: notchApi,
        workspace: currentWorkspaceId,
        microphone: () => desktop?.notch.microphone() ?? Promise.resolve("granted"),
        // Only speech reaches the speech service (Silero VAD; everything is sent if it can't load).
        startSession: (events, workspaceId) => VoiceSession.start(events, workspaceId, { detector: loadSilero }),
      }),
  );
  const view = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getServerSnapshot);
  const [geometry, setGeometry] = useState<NotchGeometry>(DEFAULT_GEOMETRY);
  const [bodyHeight, setBodyHeight] = useState(0);
  const body = useRef<HTMLDivElement>(null);
  const presented = useRef(false);
  const reduceMotion = useReducedMotion();

  useEffect(() => {
    const disconnect = controller.connect();
    const timer = setInterval(() => controller.tick(), TICK_MS);
    return () => {
      clearInterval(timer);
      disconnect();
    };
  }, [controller]);

  useEffect(() => {
    if (!desktop) return;
    void desktop.voice.shortcut().then((label) => controller.setShortcut(label));
    const stopToggle = desktop.notch.onToggle(() => void controller.toggle());
    const stopPress = desktop.notch.onPress(() => void controller.press());
    const stopRelease = desktop.notch.onRelease(() => controller.release());
    // Everything the first press would otherwise wait for: the speech detector, the audio recorder, the
    // audio devices (listing them doesn't open the microphone), the workspace and its agents.
    const warm = setTimeout(() => {
      void loadSilero().then(
        (detector) => detector.release(),
        () => undefined,
      );
      void fetch("/voice/pcm-recorder.js").catch(() => undefined);
      void navigator.mediaDevices?.enumerateDevices().catch(() => undefined);
      void controller.warm();
    }, 2_000);
    const stopGeometry = desktop.notch.onGeometry((next) => {
      const parsed = notchGeometrySchema.safeParse(next);
      if (parsed.success) setGeometry(parsed.data);
    });
    return () => {
      clearTimeout(warm);
      stopToggle();
      stopPress();
      stopRelease();
      stopGeometry();
    };
  }, [desktop, controller]);

  // The window appears before the notch grows, and disappears only once it has folded away (onAnimationComplete).
  useEffect(() => {
    if (view.visible && !presented.current) {
      presented.current = true;
      desktop?.notch.present(true);
    }
  }, [view.visible, desktop]);

  useEffect(() => {
    const element = body.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setBodyHeight(element.offsetHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const shapes = shapesFor(geometry);
  const expanded = view.visible && view.size === "expanded";
  const target: Shape = !view.visible
    ? shapes.hidden
    : expanded
      ? { width: shapes.expandedWidth, height: shapes.band + bodyHeight, radius: 24 }
      : shapes.compact;
  const width = view.visible ? target.width : shapes.compact.width;

  const hover = (inside: boolean) => {
    desktop?.notch.setInteractive(inside);
    controller.setHovering(inside);
  };
  const openInApp = (path: string) => {
    desktop?.openInApp(path);
    controller.dismiss();
  };

  return (
    <Box
      data-notch-root
      position="fixed"
      inset="0"
      display="flex"
      justifyContent="center"
      alignItems="flex-start"
      pointerEvents="none"
      fontFamily={SYSTEM_FONT}
      css={{ WebkitFontSmoothing: "antialiased" }}
    >
      <Box asChild position="relative" bg="notch.bg" color="notch.fg" pointerEvents={view.visible ? "auto" : "none"}>
        <motion.div
          role="status"
          aria-live="polite"
          aria-label={view.visible ? `${view.title}: ${view.line}` : undefined}
          data-notch-shape={view.visible ? view.size : "hidden"}
          data-mic={view.mic}
          data-status={view.status}
          initial={false}
          animate={{
            width: target.width,
            height: target.height,
            borderBottomLeftRadius: target.radius,
            borderBottomRightRadius: target.radius,
            boxShadow: expanded ? "var(--chakra-shadows-notch)" : "0 0 0 0 rgba(0,0,0,0)",
          }}
          transition={reduceMotion ? { duration: 0 } : springs.morph}
          onAnimationComplete={() => {
            if (!controller.getSnapshot().visible && presented.current) {
              presented.current = false;
              desktop?.notch.present(false);
            }
          }}
          onPointerEnter={() => hover(true)}
          onPointerLeave={() => hover(false)}
        >
          {/* Concave corners, so the notch flows out of the screen's top edge. */}
          {(["left", "right"] as const).map((side) => (
            <Box
              key={side}
              aria-hidden
              position="absolute"
              top="0"
              boxSize={`${EAR}px`}
              opacity={view.visible || geometry.notch ? 1 : 0}
              transition="opacity {durations.fast} {easings.standard}"
              css={{
                [side]: `-${EAR}px`,
                background: `radial-gradient(circle at ${side === "left" ? "0" : "100%"} 100%, transparent ${EAR}px, var(--chakra-colors-notch-bg) ${EAR + 0.5}px)`,
              }}
            />
          ))}

          <Box position="absolute" inset="0" overflow="hidden" borderBottomRadius="inherit">
            <motion.div
              initial={false}
              animate={{ opacity: view.visible ? 1 : 0 }}
              transition={{
                duration: view.visible ? durations.moderate : durations.fast,
                delay: view.visible ? 0.05 : 0,
              }}
              style={{ width, position: "absolute", left: "50%", translateX: "-50%", top: 0 }}
            >
              {/* The row beside the camera: who's listening on the left, how it's going on the right. */}
              <Box
                display="grid"
                alignItems="center"
                h={`${shapes.band}px`}
                px="3.5"
                gap="2"
                style={{ gridTemplateColumns: `minmax(0, 1fr) ${shapes.core - 16}px minmax(0, 1fr)` }}
              >
                <Flex align="center" gap="2" minW="0">
                  <Indicator view={view} />
                  {expanded ? (
                    <Text fontSize="12px" fontWeight="semibold" truncate>
                      {view.title}
                    </Text>
                  ) : null}
                </Flex>
                <span aria-hidden />
                <Text
                  fontSize={expanded ? "12px" : "11px"}
                  fontWeight="medium"
                  textAlign="right"
                  truncate
                  color={view.tone === "normal" || !view.status ? "notch.fgMuted" : TONE_COLOR[view.tone]}
                >
                  {view.status}
                </Text>
              </Box>

              <motion.div
                ref={body}
                initial={false}
                animate={{ opacity: expanded ? 1 : 0, filter: expanded ? "blur(0px)" : "blur(4px)" }}
                transition={{ duration: durations.moderate }}
                style={{ width: shapes.expandedWidth }}
              >
                <Box px="5" pt="1" pb="4">
                  <Text
                    fontSize="15px"
                    fontWeight="medium"
                    lineHeight="1.35"
                    letterSpacing="-0.01em"
                    lineClamp={2}
                    color={view.muted ? "notch.fgMuted" : "notch.fg"}
                  >
                    {view.line || " "}
                  </Text>
                  <Flex mt="2.5" align="center" gap="2" minH="7">
                    <Text
                      flex="1"
                      minW="0"
                      truncate
                      fontSize="12px"
                      color={view.tone === "normal" ? "notch.fgMuted" : TONE_COLOR[view.tone]}
                    >
                      {view.detail}
                    </Text>
                    {view.approval ? (
                      <>
                        <NotchButton onClick={() => void controller.decide("reject")}>Reject</NotchButton>
                        <NotchButton primary onClick={() => void controller.decide("approve")}>
                          Approve
                        </NotchButton>
                      </>
                    ) : null}
                    {view.action === "microphone-settings" ? (
                      <NotchButton primary onClick={() => desktop?.notch.openMicrophoneSettings()}>
                        Open Settings
                      </NotchButton>
                    ) : null}
                    {view.action === "sign-in" ? (
                      <NotchButton primary onClick={() => openInApp("/sign-in")}>
                        Sign In
                      </NotchButton>
                    ) : null}
                    {view.runId && !view.approval ? (
                      <NotchButton onClick={() => openInApp(`/runs/${view.runId}`)}>Open</NotchButton>
                    ) : null}
                    {view.mic === "listening" || view.mic === "connecting" ? (
                      <NotchButton label="Stop listening" onClick={() => void controller.toggle()}>
                        <Box asChild boxSize="2.5">
                          <Square aria-hidden fill="currentColor" />
                        </Box>
                      </NotchButton>
                    ) : null}
                  </Flex>
                </Box>
              </motion.div>
            </motion.div>
          </Box>
        </motion.div>
      </Box>

      {inBrowser ? (
        <Text position="fixed" bottom="4" insetX="0" textAlign="center" fontSize="sm" color="textSubtle">
          This is the voice notch of DoStack for Mac. Open it from the Mac app.
        </Text>
      ) : null}
    </Box>
  );
}
