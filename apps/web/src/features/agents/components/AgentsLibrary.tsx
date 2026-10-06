"use client";

import { type AgentSort } from "@agentos/contracts";
import { Button, Flex, Grid, Input, InputGroup, NativeSelect, Skeleton, Stack } from "@chakra-ui/react";
import { Archive, Bot, Plus, Search, SearchX } from "lucide-react";
import { motion } from "motion/react";
import NextLink from "next/link";
import { useState } from "react";
import { EmptyState } from "@/components/feedback/EmptyState";
import { ErrorState } from "@/components/feedback/ErrorState";
import { PageHeader } from "@/components/layout/PageHeader";
import { entranceInitial } from "@/components/motion/hydration";
import { Reveal } from "@/components/motion/PageTransition";
import { stagger } from "@/components/motion/variants";
import { useDebouncedValue } from "@/lib/hooks/use-debounced-value";
import { NoWorkspaceState } from "@/features/workspaces/components/NoWorkspaceState";
import { useCurrentWorkspace } from "@/features/workspaces/current-workspace";
import { useAgents } from "../api/queries";
import { AgentCard } from "./AgentCard";
import { SegmentedControl } from "./SegmentedControl";

const GRID = "repeat(auto-fill, minmax(min(100%, 17rem), 1fr))";

const SORT_LABELS: Record<AgentSort, string> = {
  updated: "Recently edited",
  created: "Recently created",
  name: "Name",
};

function EmptyLibrary() {
  return (
    <Reveal>
      <EmptyState
        icon={Bot}
        title="Define your first agent"
        description="Give it a name and describe its job, like reviewing pull requests or keeping notes on your computer. DoStack works out how to do it. Defining an agent doesn't start anything."
        action={
          <Button asChild>
            <NextLink href="/agents/new">
              <Plus aria-hidden /> New agent
            </NextLink>
          </Button>
        }
      />
    </Reveal>
  );
}

function NoResults({ query, archived, onClear }: { query: string; archived: boolean; onClear: () => void }) {
  return (
    <EmptyState
      icon={query ? SearchX : Archive}
      title={query ? `No ${archived ? "archived " : ""}agents match “${query}”` : "No archived agents"}
      description={query ? "Try a different name." : "Agents you archive appear here and can be restored."}
      action={
        query ? (
          <Button size="sm" variant="outline" onClick={onClear}>
            Clear search
          </Button>
        ) : undefined
      }
    />
  );
}

export function AgentsLibrary() {
  const { current: workspace, isPending: workspacePending } = useCurrentWorkspace();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<"ACTIVE" | "ARCHIVED">("ACTIVE");
  const [sort, setSort] = useState<AgentSort>("updated");
  const q = useDebouncedValue(search.trim());
  const agents = useAgents(workspace?.id, { q: q || undefined, status, sort });

  if (!workspacePending && !workspace) return <NoWorkspaceState />;

  const items = agents.data?.pages.flatMap((page) => page.items) ?? [];
  const filtered = Boolean(q) || status === "ARCHIVED";
  const showEmptyLibrary = agents.isSuccess && items.length === 0 && !filtered;

  return (
    <>
      <PageHeader
        eyebrow={workspace?.name}
        title="Agents"
        description="Each agent is a name and a description of its job. DoStack works out how to do the work."
        actions={
          <Button asChild>
            <NextLink href="/agents/new">
              <Plus aria-hidden /> New agent
            </NextLink>
          </Button>
        }
      />

      {showEmptyLibrary ? (
        <EmptyLibrary />
      ) : (
        <Stack gap="5">
          <Reveal>
            <Flex gap="3" wrap="wrap" align="center">
              <InputGroup flex="1" minW={{ base: "full", sm: "60" }} startElement={<Search aria-hidden size={16} />}>
                <Input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search agents by name"
                  aria-label="Search agents by name"
                  maxLength={80}
                />
              </InputGroup>
              <SegmentedControl
                label="Agent status"
                value={status}
                onChange={setStatus}
                options={[
                  { value: "ACTIVE", label: "Active" },
                  { value: "ARCHIVED", label: "Archived" },
                ]}
              />
              <NativeSelect.Root w={{ base: "full", sm: "48" }}>
                <NativeSelect.Field
                  aria-label="Sort agents"
                  value={sort}
                  onChange={(e) => setSort(e.target.value as AgentSort)}
                >
                  {Object.entries(SORT_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </NativeSelect.Field>
                <NativeSelect.Indicator />
              </NativeSelect.Root>
            </Flex>
          </Reveal>

          {agents.isPending ? (
            <Grid templateColumns={GRID} gap="4" aria-busy="true" aria-label="Loading agents">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} h="44" borderRadius="panel" />
              ))}
            </Grid>
          ) : agents.isError && items.length === 0 ? (
            <ErrorState
              title="Couldn't load agents"
              message={agents.error.message}
              onRetry={() => void agents.refetch()}
              retrying={agents.isFetching}
            />
          ) : items.length === 0 ? (
            <NoResults query={q} archived={status === "ARCHIVED"} onClear={() => setSearch("")} />
          ) : (
            <>
              <Grid
                asChild
                templateColumns={GRID}
                gap="4"
                listStyleType="none"
                opacity={agents.isPlaceholderData ? 0.6 : 1}
                transition="opacity {durations.moderate}"
              >
                <motion.ul
                  aria-label={status === "ARCHIVED" ? "Archived agents" : "Agents"}
                  initial={entranceInitial("hidden")}
                  animate="show"
                  variants={stagger(0.04)}
                >
                  {items.map((agent) => (
                    <AgentCard key={agent.id} agent={agent} />
                  ))}
                </motion.ul>
              </Grid>
              {agents.hasNextPage ? (
                <Flex justify="center">
                  <Button
                    variant="outline"
                    onClick={() => void agents.fetchNextPage()}
                    loading={agents.isFetchingNextPage}
                  >
                    Load more
                  </Button>
                </Flex>
              ) : null}
            </>
          )}
        </Stack>
      )}
    </>
  );
}
