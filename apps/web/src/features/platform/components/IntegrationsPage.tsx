"use client";

import { type Integration } from "@agentos/contracts";
import { Box, Flex, Grid, Heading, Skeleton, Stack, Text } from "@chakra-ui/react";
import { ArrowUpRight, Mail } from "lucide-react";
import NextLink from "next/link";
import { type ReactNode } from "react";
import { ErrorState } from "@/components/feedback/ErrorState";
import { StatusBadge } from "@/components/feedback/StatusBadge";
import { interactiveCard, trackSpotlight } from "@/components/layout/spotlight";
import { PageHeader } from "@/components/layout/PageHeader";
import { Reveal } from "@/components/motion/PageTransition";
import { NoWorkspaceState } from "@/features/workspaces/components/NoWorkspaceState";
import { useCurrentWorkspace } from "@/features/workspaces/current-workspace";
import { useIntegrations } from "../api/queries";
import { BrandMark, hasBrandMark } from "./integrations/BrandMark";
import { GitHubMark } from "./integrations/GitHubMark";
import { googleStatus, useGoogleResult } from "./integrations/GoogleIntegrationPage";

/** Badge text for a connection, shared by the catalog and the GitHub page. */
export function connectionStatus(integration: Integration | undefined) {
  if (!integration) return { tone: "pending", label: "Not connected" } as const;
  if (integration.status !== "CONNECTED") return { tone: "error", label: "Token not working" } as const;
  return { tone: "success", label: "Connected" } as const;
}

function IntegrationCard({
  href,
  mark,
  name,
  description,
  status,
  detail,
}: {
  href: string;
  mark: ReactNode;
  name: string;
  description: string;
  status: { tone: "pending" | "error" | "success"; label: string };
  detail?: string;
}) {
  return (
    <Flex
      asChild
      {...interactiveCard}
      className="group"
      direction="column"
      gap="4"
      p="5"
      bg="surface"
      borderRadius="panel"
      boxShadow="panel"
      onPointerMove={trackSpotlight}
      _focusVisible={{ outline: "2px solid", outlineColor: "focusRing", outlineOffset: "2px" }}
    >
      <NextLink href={href} style={{ width: "100%" }}>
        <Flex align="center" justify="space-between">
          <Flex
            boxSize="10"
            align="center"
            justify="center"
            borderRadius="28%"
            borderWidth="1px"
            borderColor="border.strong"
            color="text"
          >
            {mark}
          </Flex>
          <Box
            asChild
            boxSize="4"
            color="textSubtle"
            transition="transform {durations.moderate} {easings.emphasized}, color {durations.fast}"
            _groupHover={{ transform: "translate(2px, -2px)", color: "text" }}
          >
            <ArrowUpRight aria-hidden />
          </Box>
        </Flex>
        <Box>
          <Text fontWeight="semibold" letterSpacing="title">
            {name}
          </Text>
          <Text fontSize="sm" color="textMuted" mt="0.5">
            {description}
          </Text>
        </Box>
        <Flex align="center" gap="2" mt="auto" minW="0">
          <StatusBadge tone={status.tone} label={status.label} />
          {detail ? (
            <Text fontSize="xs" color="textSubtle" truncate>
              {detail}
            </Text>
          ) : null}
        </Flex>
      </NextLink>
    </Flex>
  );
}

interface PlannedIntegration {
  name: string;
  description: string;
  /** What people will need to connect it. */
  credential: string;
}

/** Announced, not built yet: shown as plain cards (no link, no setup page). */
const DEVELOPER_SOON: PlannedIntegration[] = [
  {
    name: "Linear",
    description: "Create, update and search issues, assign work, and read project status.",
    credential: "Personal API key",
  },
  {
    name: "Notion",
    description: "Search internal docs, create pages, and update project notes.",
    credential: "Internal integration token",
  },
  {
    name: "Sentry",
    description: "Read error events and stack traces, spot regressions, and help diagnose production bugs.",
    credential: "Auth token",
  },
  {
    name: "Supabase",
    description: "Inspect projects, read configuration, and automate supported project tasks.",
    credential: "Personal access token",
  },
  {
    name: "Cloudflare",
    description: "Manage DNS records, inspect zones, and automate permitted infrastructure tasks.",
    credential: "Scoped API token",
  },
  {
    name: "GitLab",
    description: "Read repositories, manage merge requests, and inspect and trigger pipelines.",
    credential: "Personal access token",
  },
];

const UTILITY_SOON: PlannedIntegration[] = [
  {
    name: "Microsoft Outlook",
    description: "Summarize unread email, draft replies, and prepare tomorrow's calendar.",
    credential: "Microsoft sign-in",
  },
];

function ComingSoonCard({ integration }: { integration: PlannedIntegration }) {
  return (
    <Flex direction="column" gap="4" p="5" w="full" bg="surface" borderRadius="panel" boxShadow="panel">
      <Flex
        boxSize="10"
        align="center"
        justify="center"
        borderRadius="28%"
        borderWidth="1px"
        borderColor="border.strong"
        color="textMuted"
        aria-hidden
      >
        {hasBrandMark(integration.name) ? (
          <BrandMark name={integration.name} />
        ) : (
          <Box asChild boxSize="5">
            <Mail strokeWidth={1.75} />
          </Box>
        )}
      </Flex>
      <Box>
        <Text fontWeight="semibold" letterSpacing="title">
          {integration.name}
        </Text>
        <Text fontSize="sm" color="textMuted" mt="0.5">
          {integration.description}
        </Text>
      </Box>
      <Flex align="center" gap="2" mt="auto" minW="0">
        <StatusBadge tone="pending" label="Coming soon" />
        <Text fontSize="xs" color="textSubtle" truncate>
          {integration.credential}
        </Text>
      </Flex>
    </Flex>
  );
}

function Section({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return (
    <Stack as="section" gap="4" aria-label={title}>
      <Box px="1">
        <Heading as="h2" fontSize="md" fontWeight="semibold" letterSpacing="title">
          {title}
        </Heading>
        <Text fontSize="sm" color="textMuted" mt="0.5">
          {description}
        </Text>
      </Box>
      <Grid as="ul" listStyleType="none" templateColumns="repeat(auto-fill, minmax(min(100%, 18rem), 1fr))" gap="4">
        {children}
      </Grid>
    </Stack>
  );
}

const soon = (items: PlannedIntegration[]) =>
  items.map((integration) => (
    <Box as="li" display="flex" key={integration.name}>
      <ComingSoonCard integration={integration} />
    </Box>
  ));

/** The catalog of services agents can work through. Each available one opens its own setup page. */
export function IntegrationsPage() {
  const { current: workspace, isPending: workspacePending } = useCurrentWorkspace();
  const integrations = useIntegrations(workspace?.id);
  // A Google sign-in that couldn't be tied to a service comes back here.
  useGoogleResult("Google");

  if (!workspacePending && !workspace) return <NoWorkspaceState />;
  const github = integrations.data?.items.find((i) => i.provider === "GITHUB");
  const calendar = integrations.data?.items.find((i) => i.provider === "GOOGLE_CALENDAR");
  const gmail = integrations.data?.items.find((i) => i.provider === "GMAIL");

  return (
    <>
      <PageHeader
        eyebrow={workspace?.name}
        title="Integrations"
        description="Connect the services your agents work with. Posting a review or sending an email still waits for your approval."
      />
      <Reveal>
        {integrations.isPending ? (
          <Grid templateColumns="repeat(auto-fill, minmax(min(100%, 18rem), 1fr))" gap="4">
            <Skeleton h="44" borderRadius="panel" />
          </Grid>
        ) : integrations.isError ? (
          <ErrorState
            title="Couldn't load integrations"
            message={integrations.error.message}
            onRetry={() => void integrations.refetch()}
          />
        ) : (
          <Stack gap="10">
            <Section title="Developer hub" description="Code, issues, docs, errors and infrastructure.">
              <Box as="li" display="flex">
                <IntegrationCard
                  href="/integrations/github"
                  mark={<GitHubMark boxSize="5" />}
                  name="GitHub"
                  description="Agents read pull requests and, with your approval, post reviews and comments."
                  status={connectionStatus(github)}
                  detail={github ? `as ${github.accountLogin}` : undefined}
                />
              </Box>
              {soon(DEVELOPER_SOON)}
            </Section>
            <Section title="Utility hub" description="Your calendar and email.">
              <Box as="li" display="flex">
                <IntegrationCard
                  href="/integrations/google-calendar"
                  mark={<BrandMark name="Google Calendar" />}
                  name="Google Calendar"
                  description="Agents check your schedule, find free time, and schedule, move or cancel meetings."
                  status={googleStatus(calendar)}
                  detail={calendar ? `as ${calendar.accountLogin}` : undefined}
                />
              </Box>
              <Box as="li" display="flex">
                <IntegrationCard
                  href="/integrations/gmail"
                  mark={<BrandMark name="Gmail" />}
                  name="Gmail"
                  description="Agents read and summarize email and draft replies. Sending waits for your approval."
                  status={googleStatus(gmail)}
                  detail={gmail ? `as ${gmail.accountLogin}` : undefined}
                />
              </Box>
              {soon(UTILITY_SOON)}
            </Section>
          </Stack>
        )}
      </Reveal>
    </>
  );
}
