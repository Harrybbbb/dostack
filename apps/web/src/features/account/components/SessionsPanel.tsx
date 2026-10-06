"use client";

import { type SessionInfo } from "@agentos/contracts";
import { Badge, Box, Button, Code, Skeleton, Stack, Text } from "@chakra-ui/react";
import { AnimatePresence } from "motion/react";
import { IconTile } from "@/components/data-display/IconTile";
import { Globe, Terminal } from "lucide-react";
import { useState } from "react";
import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { ErrorState } from "@/components/feedback/ErrorState";
import { toaster } from "@/components/feedback/toaster";
import { GroupedList, GroupedRow, Panel } from "@/components/layout/Panel";
import { formatRelative } from "@/lib/formatting/time";
import { useRevokeSession, useSessions } from "../api/queries";

function describe(session: SessionInfo): string {
  if (session.client === "cli") return "DoStack CLI";
  const ua = session.userAgent ?? "";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /Chrome\//.test(ua)
      ? "Chrome"
      : /Firefox\//.test(ua)
        ? "Firefox"
        : /Safari\//.test(ua)
          ? "Safari"
          : "Browser";
  const os = /Mac OS X/.test(ua)
    ? "macOS"
    : /Windows/.test(ua)
      ? "Windows"
      : /Android/.test(ua)
        ? "Android"
        : /iPhone|iPad/.test(ua)
          ? "iOS"
          : /Linux/.test(ua)
            ? "Linux"
            : null;
  return os ? `${browser} on ${os}` : browser;
}

export function SessionsPanel() {
  const sessions = useSessions();
  const revoke = useRevokeSession();
  const [target, setTarget] = useState<SessionInfo | null>(null);

  async function confirmRevoke() {
    if (!target) return;
    try {
      await revoke.mutateAsync(target.id);
      toaster.success({ title: "Session revoked", description: `${describe(target)} is signed out.` });
      setTarget(null);
    } catch {
      toaster.error({ title: "Couldn't revoke the session", description: "Try again in a moment." });
    }
  }

  return (
    <Panel
      title="Signed-in devices"
      description="Browsers and CLI logins with access to your account. Revoking signs that device out immediately."
    >
      {sessions.isPending ? (
        <Stack p="4" gap="3">
          <Skeleton h="10" />
          <Skeleton h="10" />
        </Stack>
      ) : sessions.error ? (
        <Box p="4">
          <ErrorState
            title="Couldn't load sessions"
            message={sessions.error.message}
            onRetry={() => void sessions.refetch()}
          />
        </Box>
      ) : (
        <GroupedList label="Sessions">
          <AnimatePresence initial={false}>
            {sessions.data.items.map((session) => (
              <GroupedRow
                key={session.id}
                leading={<IconTile icon={session.client === "cli" ? Terminal : Globe} />}
                trailing={
                  session.current ? (
                    <Badge size="sm" colorPalette="green" variant="subtle">
                      This browser
                    </Badge>
                  ) : (
                    <Button size="xs" variant="outline" onClick={() => setTarget(session)}>
                      Revoke
                    </Button>
                  )
                }
              >
                <Text fontSize="sm" fontWeight="medium">
                  {describe(session)}
                </Text>
                <Text fontSize="xs" color="textMuted" truncate>
                  {session.ipAddress ? `${session.ipAddress} · ` : ""}Active {formatRelative(session.lastActiveAt)} ·
                  Signed in {formatRelative(session.createdAt)}
                </Text>
              </GroupedRow>
            ))}
          </AnimatePresence>
        </GroupedList>
      )}
      <ConfirmDialog
        open={Boolean(target)}
        onOpenChange={(open) => !open && setTarget(null)}
        title="Revoke this session?"
        description={
          target ? (
            <>
              {describe(target)} will be signed out on its next request.
              {target.client === "cli" ? (
                <>
                  {" "}
                  Run <Code fontSize="xs">dostack auth login</Code> there to sign in again.
                </>
              ) : null}
            </>
          ) : null
        }
        confirmLabel="Revoke"
        destructive
        pending={revoke.isPending}
        onConfirm={() => void confirmRevoke()}
      />
    </Panel>
  );
}
