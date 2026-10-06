"use client";

import { Box, Dialog, Flex, Input, Kbd, Portal, Spinner, Text } from "@chakra-ui/react";
import { Bot, CheckCheck, Mic, Monitor, Moon, Play, Plug, Plus, Search, Sun, UserPlus } from "lucide-react";
import { LayoutGroup, motion } from "motion/react";
import { usePathname, useRouter } from "next/navigation";
import {
  createContext,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { IconTile } from "@/components/data-display/IconTile";
import { isActive, NAV_ITEMS } from "@/components/layout/nav";
import { setThemePreference, type ThemePreference, useColorMode } from "@/components/theme/color-mode";
import { useAgents } from "@/features/agents/api/queries";
import { useVoice } from "@/features/voice/VoiceProvider";
import { useCurrentWorkspace } from "@/features/workspaces/current-workspace";
import { useDebouncedValue } from "@/lib/hooks/use-debounced-value";
import { springs } from "@/theme/motion";
import { type Command, COMMAND_GROUPS, filterCommands } from "../commands";

const PaletteContext = createContext<{ open: () => void } | null>(null);

/** Opens the command palette (⌘K / Ctrl K anywhere in the app). */
export function useCommandPalette() {
  const context = useContext(PaletteContext);
  if (!context) throw new Error("useCommandPalette must be used inside CommandPaletteProvider");
  return context;
}

export function CommandPaletteProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const value = useMemo(() => ({ open: () => setOpen(true) }), []);
  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((current) => !current);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <PaletteContext.Provider value={value}>
      {children}
      <Dialog.Root open={open} onOpenChange={(event) => setOpen(event.open)} lazyMount unmountOnExit>
        <Portal>
          <Dialog.Backdrop />
          <Dialog.Positioner alignItems="flex-start" px="4">
            <Dialog.Content
              mt={{ base: "16", md: "14vh" }}
              maxW="xl"
              w="full"
              p="0"
              overflow="hidden"
              aria-label="Command palette"
            >
              <Palette onClose={close} />
            </Dialog.Content>
          </Dialog.Positioner>
        </Portal>
      </Dialog.Root>
    </PaletteContext.Provider>
  );
}

function viewportCenter() {
  return { x: window.innerWidth / 2, y: window.innerHeight / 2 };
}

function Palette({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const pathname = usePathname();
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const { current: workspace } = useCurrentWorkspace();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const q = useDebouncedValue(query.trim(), 150);
  const agents = useAgents(workspace?.id, { q: q || undefined, status: "ACTIVE", sort: "updated" });
  const { preference } = useColorMode();
  const voice = useVoice();

  const commands = useMemo<Command[]>(() => {
    const go = (href: string) => () => {
      onClose();
      router.push(href);
    };
    const appearance = (value: ThemePreference, label: string, icon: Command["icon"]): Command => ({
      id: `theme-${value}`,
      label,
      group: "Appearance",
      icon,
      keywords: "theme appearance color mode",
      hint: preference === value ? "Current" : undefined,
      run: () => {
        onClose();
        setThemePreference(value, viewportCenter());
      },
    });
    const agentItems = (agents.data?.pages[0]?.items ?? []).slice(0, 5);

    return [
      ...NAV_ITEMS.filter((item) => !item.comingIn).map<Command>((item) => ({
        id: `nav-${item.href}`,
        label: item.label,
        group: "Go to",
        icon: item.icon,
        keywords: `page open ${item.href}`,
        hint: isActive(item, pathname) ? "Current" : undefined,
        run: go(item.href),
      })),
      ...agentItems.map<Command>((agent) => ({
        id: `agent-${agent.id}`,
        label: agent.name,
        group: "Agents",
        icon: Bot,
        keywords: `agent open ${agent.description}`,
        run: go(`/agents/${agent.id}`),
      })),
      {
        id: "new-agent",
        label: "New agent",
        group: "Actions",
        icon: Plus,
        keywords: "create define add",
        run: go("/agents/new"),
      },
      ...agentItems.slice(0, 3).map<Command>((agent) => ({
        id: `run-${agent.id}`,
        label: `Run ${agent.name}…`,
        group: "Actions",
        icon: Play,
        keywords: "start run task",
        run: go(`/agents/${agent.id}?run=1`),
      })),
      ...(voice.available
        ? [
            {
              id: "talk",
              label: "Talk to an agent",
              group: "Actions",
              icon: Mic,
              keywords: "voice speak say microphone shortcut hotkey",
              hint: voice.shortcut,
              run: () => {
                onClose();
                voice.toggleAnyAgent();
              },
            } satisfies Command,
          ]
        : []),
      {
        id: "approvals",
        label: "Review approvals",
        group: "Actions",
        icon: CheckCheck,
        keywords: "approve pending waiting",
        run: go("/approvals"),
      },
      {
        id: "add-members",
        label: "Add members",
        group: "Actions",
        icon: UserPlus,
        keywords: "members team workspace people",
        run: go("/settings/workspace"),
      },
      {
        id: "github",
        label: "Connect GitHub",
        group: "Actions",
        icon: Plug,
        keywords: "integration token repository",
        run: go("/integrations"),
      },
      appearance("light", "Light appearance", Sun),
      appearance("dark", "Dark appearance", Moon),
      appearance("system", "Match system appearance", Monitor),
    ];
  }, [agents.data, onClose, pathname, preference, router, voice]);

  const results = useMemo(() => filterCommands(commands, query), [commands, query]);
  const activeIndex = Math.min(active, Math.max(results.length - 1, 0));
  const activeCommand = results[activeIndex];

  useEffect(() => {
    if (!activeCommand) return;
    listRef.current
      ?.querySelector(`[data-command-id="${CSS.escape(activeCommand.id)}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeCommand]);

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (results.length === 0) return;
    const move = (index: number) => {
      event.preventDefault();
      setActive((index + results.length) % results.length);
    };
    if (event.key === "ArrowDown") move(activeIndex + 1);
    else if (event.key === "ArrowUp") move(activeIndex - 1);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(results.length - 1);
    else if (event.key === "Enter" && activeCommand) {
      event.preventDefault();
      activeCommand.run();
    }
  }

  const optionId = (command: Command) => `${listId}-${command.id}`;

  return (
    <>
      <Flex align="center" gap="3" px="4" h="14" borderBottomWidth="0.5px" borderColor="separator">
        <Box asChild boxSize="5" color="textSubtle" flexShrink={0}>
          <Search aria-hidden />
        </Box>
        <Input
          autoFocus
          variant="flushed"
          border="none"
          px="0"
          h="full"
          fontSize="md"
          bg="transparent"
          _focusVisible={{ boxShadow: "none", outline: "none" }}
          placeholder="Search pages, agents and actions"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={activeCommand ? optionId(activeCommand) : undefined}
          aria-label="Search commands"
          maxLength={80}
        />
        {agents.isFetching && q ? <Spinner size="xs" color="textSubtle" /> : null}
        <Kbd size="sm" display={{ base: "none", sm: "inline-flex" }}>
          esc
        </Kbd>
      </Flex>

      <Box
        ref={listRef}
        id={listId}
        role="listbox"
        aria-label="Commands"
        maxH="min(60vh, 440px)"
        overflowY="auto"
        p="2"
      >
        {results.length === 0 ? (
          <Text px="3" py="8" textAlign="center" fontSize="sm" color="textMuted">
            No results for “{query.trim()}”
          </Text>
        ) : (
          <LayoutGroup id={listId}>
            {COMMAND_GROUPS.map((group) => {
              const items = results.filter((command) => command.group === group);
              if (items.length === 0) return null;
              return (
                <Box key={group} role="group" aria-label={group} _notFirst={{ mt: "2" }}>
                  <Text
                    px="3"
                    pt="1.5"
                    pb="1"
                    fontSize="2xs"
                    fontWeight="semibold"
                    color="textSubtle"
                    textTransform="uppercase"
                    letterSpacing="0.08em"
                  >
                    {group}
                  </Text>
                  {items.map((command) => {
                    const selected = command === activeCommand;
                    return (
                      <Flex
                        key={command.id}
                        id={optionId(command)}
                        data-command-id={command.id}
                        role="option"
                        aria-selected={selected}
                        position="relative"
                        align="center"
                        gap="3"
                        px="3"
                        h="11"
                        borderRadius="control"
                        fontSize="sm"
                        fontWeight={selected ? "semibold" : "medium"}
                        color="text"
                        onPointerMove={() => setActive(results.indexOf(command))}
                        onClick={() => command.run()}
                      >
                        {selected ? (
                          <Box asChild position="absolute" inset="0" borderRadius="control" bg="fill">
                            <motion.span layoutId="palette-active" transition={springs.snappy} />
                          </Box>
                        ) : null}
                        <Box position="relative">
                          <IconTile icon={command.icon} size={6} />
                        </Box>
                        <Text as="span" position="relative" flex="1" minW="0" truncate>
                          {command.label}
                        </Text>
                        {command.hint ? (
                          <Text as="span" position="relative" fontSize="xs" color="textSubtle" fontWeight="medium">
                            {command.hint}
                          </Text>
                        ) : null}
                      </Flex>
                    );
                  })}
                </Box>
              );
            })}
          </LayoutGroup>
        )}
      </Box>

      <Flex
        gap="4"
        px="4"
        h="10"
        align="center"
        borderTopWidth="0.5px"
        borderColor="separator"
        fontSize="xs"
        color="textSubtle"
        display={{ base: "none", sm: "flex" }}
      >
        <Flex align="center" gap="1.5">
          <Kbd size="sm">↑</Kbd>
          <Kbd size="sm">↓</Kbd> to move
        </Flex>
        <Flex align="center" gap="1.5">
          <Kbd size="sm">↵</Kbd> to open
        </Flex>
      </Flex>
    </>
  );
}
