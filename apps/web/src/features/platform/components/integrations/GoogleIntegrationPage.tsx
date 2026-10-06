"use client";

import {
  GOOGLE_SERVICES,
  type GoogleConnectResult,
  googleConnectResultSchema,
  type GoogleService,
  type Integration,
} from "@agentos/contracts";
import { Box, Button, Flex, Heading, Skeleton, Stack, Text } from "@chakra-ui/react";
import {
  ArrowLeft,
  CalendarClock,
  CalendarPlus,
  Check,
  CircleAlert,
  type LucideIcon,
  PenLine,
  Search,
  Send,
  Users,
} from "lucide-react";
import NextLink from "next/link";
import { useEffect, useState } from "react";
import { IconTile } from "@/components/data-display/IconTile";
import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { ErrorState } from "@/components/feedback/ErrorState";
import { StatusBadge } from "@/components/feedback/StatusBadge";
import { toaster } from "@/components/feedback/toaster";
import { GroupedList, GroupedRow, Panel } from "@/components/layout/Panel";
import { Reveal } from "@/components/motion/PageTransition";
import { NoWorkspaceState } from "@/features/workspaces/components/NoWorkspaceState";
import { useCurrentWorkspace } from "@/features/workspaces/current-workspace";
import { ApiRequestError } from "@/lib/api/client";
import { formatRelative } from "@/lib/formatting/time";
import { useAuthorizeGoogle, useCheckGoogle, useDisconnectGoogle, useIntegrations } from "../../api/queries";
import { BrandMark } from "./BrandMark";

interface Ability {
  icon: LucideIcon;
  title: string;
  detail: string;
}

const SERVICES: Record<
  GoogleService,
  { name: "Google Calendar" | "Gmail"; tagline: string; access: string[]; abilities: Ability[]; lose: string }
> = {
  "google-calendar": {
    name: "Google Calendar",
    tagline: "Let agents check your schedule, find free time, and schedule, move or cancel meetings when you ask.",
    access: ["See, add, change and delete events on your calendars", "Your Google account's email address"],
    abilities: [
      {
        icon: CalendarClock,
        title: "See your schedule",
        detail: "Read events and find free time, in your calendar's time zone.",
      },
      {
        icon: CalendarPlus,
        title: "Add events to your calendar",
        detail: "Only to your own calendar, with nobody invited.",
      },
      {
        icon: Users,
        title: "Schedule, reschedule or cancel meetings",
        detail:
          "When you ask, with guests invited by email. Happens right away; only events you organize are moved or cancelled.",
      },
    ],
    lose: "Agents will stop being able to see or change your calendar. Google is told to forget DoStack's access.",
  },
  gmail: {
    name: "Gmail",
    tagline: "Let agents read and summarize your email and draft replies. Nothing is sent without your approval.",
    access: [
      "Read your email and its settings",
      "Create drafts and send email (each send waits for your approval)",
      "Your Google account's email address",
    ],
    abilities: [
      {
        icon: Search,
        title: "Search and read email",
        detail: "Find messages, read them, and summarize what needs a reply.",
      },
      { icon: PenLine, title: "Draft replies", detail: "Drafts land in your Gmail Drafts folder. Nothing is sent." },
      {
        icon: Send,
        title: "Send email, after you approve",
        detail: "Every email waits in Approvals with its recipients, subject and text.",
      },
    ],
    lose: "Agents will stop being able to read your email or draft and send replies. Google is told to forget DoStack's access.",
  },
};

const RESULTS: Record<GoogleConnectResult, { ok: boolean; title: string; description?: string }> = {
  connected: { ok: true, title: "Connected" },
  denied: { ok: false, title: "Not connected", description: "Google sign-in was cancelled or access wasn't allowed." },
  missing_permissions: {
    ok: false,
    title: "Not connected",
    description: "Some permissions were unticked on Google's screen. Connect again and keep every box ticked.",
  },
  expired: { ok: false, title: "That sign-in expired", description: "Start connecting again from this page." },
  failed: { ok: false, title: "Google sign-in didn't finish", description: "Try again in a moment." },
  not_configured: { ok: false, title: "Google isn't set up on this server yet" },
};

/** Reads (and clears) the `?google=` result Google's round trip came back with, once. */
export function useGoogleResult(name: string) {
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const parsed = googleConnectResultSchema.safeParse(params.get("google"));
    if (!parsed.success) return;
    const result = RESULTS[parsed.data];
    const title = parsed.data === "connected" ? `${name} connected` : result.title;
    if (result.ok) toaster.success({ title, description: result.description });
    else toaster.error({ title, description: result.description });
    params.delete("google");
    const query = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
  }, [name]);
}

function ConnectButton({
  workspaceId,
  service,
  label,
  size = "md",
  variant = "solid",
}: {
  workspaceId: string;
  service: GoogleService;
  label: string;
  size?: "sm" | "md";
  variant?: "solid" | "outline";
}) {
  const authorize = useAuthorizeGoogle(workspaceId, service);
  const [leaving, setLeaving] = useState(false);
  return (
    <Button
      size={size}
      variant={variant}
      loading={authorize.isPending || leaving}
      loadingText="Opening Google"
      onClick={() =>
        void authorize.mutateAsync().then(
          ({ url }) => {
            setLeaving(true);
            window.location.assign(url);
          },
          (error: unknown) =>
            toaster.error({
              title: "Couldn't start connecting",
              description: error instanceof ApiRequestError ? error.message : "Try again in a moment.",
            }),
        )
      }
    >
      {label}
    </Button>
  );
}

function SetupGuide({ workspaceId, service }: { workspaceId: string; service: GoogleService }) {
  const info = SERVICES[service];
  return (
    <Panel title={`Connect ${info.name}`} description="Sign in with Google and allow access. Takes a few seconds.">
      <Stack gap="4" p={{ base: "4", md: "6" }}>
        <Box>
          <Text fontSize="sm" color="textMuted" mb="2">
            Google will ask you to allow:
          </Text>
          <Box borderWidth="1px" borderColor="separator" borderRadius="12px" overflow="hidden" maxW="lg">
            {info.access.map((line) => (
              <Flex
                key={line}
                gap="3"
                px="3.5"
                py="2.5"
                align="center"
                _notFirst={{ borderTopWidth: "1px", borderColor: "separator" }}
              >
                <Box asChild boxSize="4" color="textMuted" flexShrink={0}>
                  <Check aria-hidden />
                </Box>
                <Text fontSize="sm">{line}</Text>
              </Flex>
            ))}
          </Box>
          <Text mt="2" fontSize="xs" color="textSubtle">
            Keep every box ticked. Access is stored encrypted, and you can disconnect at any time.
          </Text>
        </Box>
        <Box>
          <ConnectButton workspaceId={workspaceId} service={service} label="Sign in with Google" />
        </Box>
      </Stack>
    </Panel>
  );
}

function Connection({
  workspaceId,
  service,
  integration,
  canManage,
}: {
  workspaceId: string;
  service: GoogleService;
  integration: Integration;
  canManage: boolean;
}) {
  const info = SERVICES[service];
  const check = useCheckGoogle(workspaceId, service);
  const disconnect = useDisconnectGoogle(workspaceId, service);
  const [confirming, setConfirming] = useState(false);
  const broken = integration.status !== "CONNECTED";

  return (
    <Stack gap="6">
      {broken ? (
        <ErrorState
          title={`Google stopped accepting DoStack's access to ${info.name}`}
          message="Access may have been removed in your Google account, or it expired. Reconnect to keep using it."
        />
      ) : null}
      <Panel
        title="Connection"
        headerAside={
          canManage ? (
            <Button
              size="xs"
              variant="ghost"
              loading={check.isPending}
              onClick={() =>
                void check.mutateAsync().then(
                  (result) =>
                    result.status === "CONNECTED"
                      ? toaster.success({ title: `${info.name} works` })
                      : toaster.error({ title: `Google rejected DoStack's access to ${info.name}` }),
                  () => toaster.error({ title: "Couldn't reach Google" }),
                )
              }
            >
              Check now
            </Button>
          ) : undefined
        }
      >
        <GroupedList label={`${info.name} connection`}>
          <GroupedRow
            leading={<IconTile icon={broken ? CircleAlert : Check} size={8} />}
            trailing={<StatusBadge {...googleStatus(integration)} />}
          >
            <Text fontSize="sm" fontWeight="semibold" truncate>
              Acting as {integration.accountLogin}
            </Text>
            <Text fontSize="xs" color="textMuted">
              {integration.connectedBy ? `Connected by ${integration.connectedBy.displayName}` : "Connected"}
              {integration.lastCheckedAt ? ` · checked ${formatRelative(integration.lastCheckedAt)}` : ""}
            </Text>
          </GroupedRow>
        </GroupedList>
        {canManage ? (
          <Flex gap="2" wrap="wrap" borderTopWidth="0.5px" borderColor="separator" p="4">
            <ConnectButton
              workspaceId={workspaceId}
              service={service}
              label={broken ? "Reconnect" : "Use another account"}
              size="sm"
              variant={broken ? "solid" : "outline"}
            />
            <Button size="sm" variant="ghost" color="status.error.fg" onClick={() => setConfirming(true)}>
              Disconnect
            </Button>
          </Flex>
        ) : null}
      </Panel>

      <Panel title="What agents can do">
        <GroupedList label={`${info.name} abilities`}>
          {info.abilities.map((ability) => (
            <GroupedRow key={ability.title} leading={<IconTile icon={ability.icon} size={8} />}>
              <Text fontSize="sm" fontWeight="medium">
                {ability.title}
              </Text>
              <Text fontSize="xs" color="textMuted">
                {ability.detail}
              </Text>
            </GroupedRow>
          ))}
        </GroupedList>
      </Panel>

      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Disconnect ${info.name}?`}
        description={info.lose}
        confirmLabel="Disconnect"
        destructive
        pending={disconnect.isPending}
        onConfirm={() =>
          void disconnect.mutateAsync().then(
            () => {
              setConfirming(false);
              toaster.success({ title: `${info.name} disconnected` });
            },
            () => toaster.error({ title: `Couldn't disconnect ${info.name}` }),
          )
        }
      />
    </Stack>
  );
}

/** Badge for a Google connection: "Not working" rather than GitHub's token wording. */
export function googleStatus(integration: Integration | undefined) {
  if (!integration) return { tone: "pending", label: "Not connected" } as const;
  if (integration.status !== "CONNECTED") return { tone: "error", label: "Not working" } as const;
  return { tone: "success", label: "Connected" } as const;
}

/** /integrations/google-calendar and /integrations/gmail: sign in with Google, then connection details. */
export function GoogleIntegrationPage({ service }: { service: GoogleService }) {
  const info = SERVICES[service];
  const { current: workspace, isPending: workspacePending } = useCurrentWorkspace();
  const integrations = useIntegrations(workspace?.id);
  useGoogleResult(info.name);

  if (!workspacePending && !workspace) return <NoWorkspaceState />;
  const canManage = workspace?.role === "OWNER" || workspace?.role === "ADMIN";
  const integration = integrations.data?.items.find((i) => i.provider === GOOGLE_SERVICES[service]);

  return (
    <Box maxW="3xl">
      <Reveal>
        <Button asChild variant="ghost" size="sm" ml="-2" mb="4" color="textMuted">
          <NextLink href="/integrations">
            <ArrowLeft aria-hidden /> Integrations
          </NextLink>
        </Button>
        <Flex gap="4" align="center" mb="8" wrap="wrap">
          <Flex
            boxSize="12"
            align="center"
            justify="center"
            borderRadius="28%"
            borderWidth="1px"
            borderColor="border.strong"
          >
            <BrandMark name={info.name} boxSize="6" />
          </Flex>
          <Box flex="1" minW="0">
            <Flex gap="2.5" align="center" wrap="wrap">
              <Heading as="h1" fontSize={{ base: "2xl", md: "3xl" }} fontWeight="bold" letterSpacing="display">
                {info.name}
              </Heading>
              {integrations.isSuccess ? <StatusBadge {...googleStatus(integration)} /> : null}
            </Flex>
            <Text color="textMuted" mt="1">
              {info.tagline}
            </Text>
          </Box>
        </Flex>
      </Reveal>

      {!workspace || integrations.isPending ? (
        <Skeleton h="64" borderRadius="panel" />
      ) : integrations.isError ? (
        <ErrorState
          title={`Couldn't load ${info.name}`}
          message={integrations.error.message}
          onRetry={() => void integrations.refetch()}
        />
      ) : integration ? (
        <Connection workspaceId={workspace.id} service={service} integration={integration} canManage={canManage} />
      ) : canManage ? (
        <SetupGuide workspaceId={workspace.id} service={service} />
      ) : (
        <Panel title="Not connected yet">
          <Text p="4" fontSize="sm" color="textMuted">
            Only workspace owners and admins can connect {info.name}. Ask one of them to set it up.
          </Text>
        </Panel>
      )}
    </Box>
  );
}
