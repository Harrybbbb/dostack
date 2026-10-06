"use client";

import { connectGitHubRequestSchema, type Integration } from "@agentos/contracts";
import { Box, Button, Field, Flex, Heading, Input, Skeleton, Stack, Text } from "@chakra-ui/react";
import { ArrowLeft, Check, ExternalLink, Eye, MessageSquareText } from "lucide-react";
import NextLink from "next/link";
import { type FormEvent, type ReactNode, useState } from "react";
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
import { useCheckGitHub, useConnectGitHub, useDisconnectGitHub, useIntegrations } from "../../api/queries";
import { connectionStatus } from "../IntegrationsPage";
import { GitHubMark } from "./GitHubMark";

/**
 * GitHub's new fine-grained token page, pre-filled where GitHub supports it
 * (name, description, permissions). Unknown parameters are ignored by GitHub.
 */
const NEW_TOKEN_URL =
  "https://github.com/settings/personal-access-tokens/new?" +
  new URLSearchParams({
    name: "DoStack",
    description: "Lets DoStack agents read pull requests and post reviews you approve.",
    pull_requests: "write",
    contents: "read",
  }).toString();

const PERMISSIONS = [
  {
    name: "Pull requests",
    access: "Read and write",
    why: "Read pull requests; post reviews and comments you approve.",
  },
  { name: "Contents", access: "Read-only", why: "Read the changed files and diffs." },
];

function Step({ n, title, children, last }: { n: number; title: string; children: ReactNode; last?: boolean }) {
  return (
    <Flex as="li" gap="4" position="relative" pb={last ? "0" : "6"}>
      {last ? null : (
        <Box position="absolute" left="13.5px" top="8" bottom="1" w="1px" bg="border.strong" aria-hidden />
      )}
      <Flex
        boxSize="7"
        flexShrink={0}
        align="center"
        justify="center"
        borderRadius="full"
        borderWidth="1px"
        borderColor="border.strong"
        fontSize="xs"
        fontWeight="semibold"
        color="text"
        bg="surface"
      >
        {n}
      </Flex>
      <Box flex="1" minW="0" pt="0.5">
        <Text fontWeight="semibold" letterSpacing="title">
          {title}
        </Text>
        <Box mt="1.5" fontSize="sm" color="textMuted">
          {children}
        </Box>
      </Box>
    </Flex>
  );
}

function TokenForm({
  workspaceId,
  replacing,
  onDone,
}: {
  workspaceId: string;
  replacing?: boolean;
  onDone?: () => void;
}) {
  const connect = useConnectGitHub(workspaceId);
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = connectGitHubRequestSchema.safeParse({ token });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Paste the token from GitHub.");
    setError(null);
    try {
      const integration = await connect.mutateAsync(parsed.data);
      setToken("");
      toaster.success({ title: "GitHub connected", description: `Agents now act as ${integration.accountLogin}.` });
      onDone?.();
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : "Couldn't connect GitHub. Try again.");
    }
  }

  return (
    <form onSubmit={(e) => void onSubmit(e)} noValidate>
      <Flex gap="3" direction={{ base: "column", sm: "row" }} align={{ sm: "flex-start" }}>
        <Field.Root invalid={Boolean(error)} flex="1">
          <Field.Label srOnly>GitHub token</Field.Label>
          <Input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="github_pat_…"
            autoComplete="off"
            spellCheck={false}
            fontFamily="mono"
          />
          {error ? (
            <Field.ErrorText>{error}</Field.ErrorText>
          ) : (
            <Field.HelperText>
              Checked with GitHub, then stored encrypted. It&apos;s never shown again.
            </Field.HelperText>
          )}
        </Field.Root>
        <Button type="submit" loading={connect.isPending} loadingText="Checking with GitHub">
          {replacing ? "Replace token" : "Connect GitHub"}
        </Button>
      </Flex>
    </form>
  );
}

function SetupGuide({ workspaceId }: { workspaceId: string }) {
  return (
    <Panel title="Set up GitHub" description="Takes about a minute. You create a token on GitHub and paste it here.">
      <Box as="ol" listStyleType="none" p={{ base: "4", md: "6" }}>
        <Step n={1} title="Create a fine-grained token on GitHub">
          <Text>
            Under <strong>Repository access</strong>, choose only the repositories agents should work on.
          </Text>
          <Button asChild size="sm" variant="outline" mt="3">
            <a href={NEW_TOKEN_URL} target="_blank" rel="noreferrer">
              Open GitHub <ExternalLink aria-hidden />
            </a>
          </Button>
        </Step>
        <Step n={2} title="Give it these permissions">
          <Box
            mt="1"
            borderWidth="1px"
            borderColor="separator"
            borderRadius="12px"
            overflow="hidden"
            maxW="lg"
            color="text"
          >
            {PERMISSIONS.map((p) => (
              <Flex
                key={p.name}
                gap="3"
                px="3.5"
                py="2.5"
                align="center"
                _notFirst={{ borderTopWidth: "1px", borderColor: "separator" }}
              >
                <Box flex="1" minW="0">
                  <Text fontWeight="medium">{p.name}</Text>
                  <Text fontSize="xs" color="textMuted">
                    {p.why}
                  </Text>
                </Box>
                <Text fontSize="xs" fontWeight="semibold" color="textMuted" flexShrink={0}>
                  {p.access}
                </Text>
              </Flex>
            ))}
          </Box>
          <Text mt="2" fontSize="xs" color="textSubtle">
            GitHub adds read-only Metadata automatically. Nothing else is needed.
          </Text>
        </Step>
        <Step n={3} title="Paste the token" last>
          <Box mt="2">
            <TokenForm workspaceId={workspaceId} />
          </Box>
        </Step>
      </Box>
    </Panel>
  );
}

function Connection({
  workspaceId,
  github,
  canManage,
}: {
  workspaceId: string;
  github: Integration;
  canManage: boolean;
}) {
  const check = useCheckGitHub(workspaceId);
  const disconnect = useDisconnectGitHub(workspaceId);
  const [replacing, setReplacing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const broken = github.status !== "CONNECTED";

  return (
    <Stack gap="6">
      {broken ? (
        <ErrorState
          title="GitHub rejected the stored token"
          message="It may have expired or been revoked. Agents can't use GitHub until it's replaced."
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
                      ? toaster.success({ title: "GitHub token works" })
                      : toaster.error({ title: "GitHub rejected the token" }),
                  () => toaster.error({ title: "Couldn't reach GitHub" }),
                )
              }
            >
              Check now
            </Button>
          ) : undefined
        }
      >
        <GroupedList label="GitHub connection">
          <GroupedRow
            leading={<IconTile icon={Check} size={8} />}
            trailing={<StatusBadge {...connectionStatus(github)} />}
          >
            <Text fontSize="sm" fontWeight="semibold">
              Acting as {github.accountLogin}
            </Text>
            <Text fontSize="xs" color="textMuted">
              Token ending {github.tokenHint}
              {github.connectedBy ? ` · connected by ${github.connectedBy.displayName}` : ""}
              {github.lastCheckedAt ? ` · checked ${formatRelative(github.lastCheckedAt)}` : ""}
            </Text>
          </GroupedRow>
        </GroupedList>
        {canManage ? (
          <Box borderTopWidth="0.5px" borderColor="separator" p="4">
            {replacing || broken ? (
              <TokenForm workspaceId={workspaceId} replacing onDone={() => setReplacing(false)} />
            ) : (
              <Flex gap="2" wrap="wrap">
                <Button size="sm" variant="outline" onClick={() => setReplacing(true)}>
                  Replace token
                </Button>
                <Button size="sm" variant="ghost" color="status.error.fg" onClick={() => setConfirming(true)}>
                  Disconnect
                </Button>
              </Flex>
            )}
          </Box>
        ) : null}
      </Panel>

      <Panel title="What agents can do">
        <GroupedList label="GitHub abilities">
          <GroupedRow leading={<IconTile icon={Eye} size={8} />}>
            <Text fontSize="sm" fontWeight="medium">
              Read pull requests
            </Text>
            <Text fontSize="xs" color="textMuted">
              List open pull requests and read their changes, in the repositories the token allows.
            </Text>
          </GroupedRow>
          <GroupedRow leading={<IconTile icon={MessageSquareText} size={8} />}>
            <Text fontSize="sm" fontWeight="medium">
              Review and comment, after you approve
            </Text>
            <Text fontSize="xs" color="textMuted">
              Every review or comment waits in Approvals, showing exactly what will be posted.
            </Text>
          </GroupedRow>
        </GroupedList>
      </Panel>

      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Disconnect GitHub?"
        description="Agents will stop being able to read or comment on pull requests. The stored token is deleted."
        confirmLabel="Disconnect"
        destructive
        pending={disconnect.isPending}
        onConfirm={() =>
          void disconnect.mutateAsync().then(
            () => {
              setConfirming(false);
              toaster.success({ title: "GitHub disconnected" });
            },
            () => toaster.error({ title: "Couldn't disconnect GitHub" }),
          )
        }
      />
    </Stack>
  );
}

/** /integrations/github: guided token setup, then connection details. */
export function GitHubIntegrationPage() {
  const { current: workspace, isPending: workspacePending } = useCurrentWorkspace();
  const integrations = useIntegrations(workspace?.id);

  if (!workspacePending && !workspace) return <NoWorkspaceState />;
  const canManage = workspace?.role === "OWNER" || workspace?.role === "ADMIN";
  const github = integrations.data?.items.find((i) => i.provider === "GITHUB");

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
            <GitHubMark boxSize="6" />
          </Flex>
          <Box flex="1" minW="0">
            <Flex gap="2.5" align="center" wrap="wrap">
              <Heading as="h1" fontSize={{ base: "2xl", md: "3xl" }} fontWeight="bold" letterSpacing="display">
                GitHub
              </Heading>
              {integrations.isSuccess ? <StatusBadge {...connectionStatus(github)} /> : null}
            </Flex>
            <Text color="textMuted" mt="1">
              Let agents review pull requests. Reviews and comments are only posted after you approve them.
            </Text>
          </Box>
        </Flex>
      </Reveal>

      {!workspace || integrations.isPending ? (
        <Skeleton h="64" borderRadius="panel" />
      ) : integrations.isError ? (
        <ErrorState
          title="Couldn't load GitHub"
          message={integrations.error.message}
          onRetry={() => void integrations.refetch()}
        />
      ) : github ? (
        <Connection workspaceId={workspace.id} github={github} canManage={canManage} />
      ) : canManage ? (
        <SetupGuide workspaceId={workspace.id} />
      ) : (
        <Panel title="Not connected yet">
          <Text p="4" fontSize="sm" color="textMuted">
            Only workspace owners and admins can connect GitHub. Ask one of them to set it up; then your agents can
            review pull requests too.
          </Text>
        </Panel>
      )}
    </Box>
  );
}
