"use client";

import { Box, Button, type ButtonProps } from "@chakra-ui/react";
import { Mic, MicOff } from "lucide-react";
import { type VoiceTarget } from "./dispatcher";
import { useVoice } from "./VoiceProvider";

/**
 * Starts (or stops) talking to an agent. With `runId`, what's said steers that run; without, the first
 * phrase starts a run. Renders nothing when voice isn't set up on this DoStack.
 */
export function VoiceButton({
  target,
  label = "Talk",
  compact = false,
  onStarted,
  ...props
}: {
  target: Omit<VoiceTarget, "runId"> & { runId?: string | null };
  label?: string;
  /** Icon only on phones (the label shows from the `sm` breakpoint). */
  compact?: boolean;
  onStarted?: () => void;
} & Omit<ButtonProps, "onClick" | "children">) {
  const voice = useVoice();
  if (!voice.available) return null;
  const mine =
    voice.status !== "idle" &&
    voice.target !== null &&
    voice.target.agent?.id === target.agent?.id &&
    (target.runId === undefined || voice.target.runId === (target.runId ?? null));

  return (
    <Button
      variant="outline"
      aria-pressed={mine}
      aria-label={mine ? "Stop listening" : label}
      title={mine ? "Stop listening" : "Speak instead of typing; it acts as soon as you pause"}
      onClick={() => {
        if (mine) return voice.stop();
        void voice.start(target).then((started) => started && onStarted?.());
      }}
      loading={mine && voice.status === "connecting"}
      loadingText="Connecting"
      {...props}
    >
      {mine ? <MicOff aria-hidden /> : <Mic aria-hidden />}
      <Box as="span" display={compact ? { base: "none", sm: "inline" } : "inline"}>
        {mine ? "Stop listening" : label}
      </Box>
    </Button>
  );
}
