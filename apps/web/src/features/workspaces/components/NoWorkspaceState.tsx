"use client";

import { Box, Button, Heading, Stack, Text } from "@chakra-ui/react";
import { Plus } from "lucide-react";
import { motion } from "motion/react";
import { useState } from "react";
import { Reveal } from "@/components/motion/PageTransition";
import { springs } from "@/theme/motion";
import { CreateWorkspaceDialog } from "./CreateWorkspaceDialog";

const TILES = [
  { x: 0, y: 6, rotate: -10 },
  { x: 34, y: 0, rotate: 0 },
  { x: 68, y: 6, rotate: 10 },
];

/** Shown when the user belongs to no workspace (e.g. they left their last one). */
export function NoWorkspaceState() {
  const [open, setOpen] = useState(false);
  return (
    <Reveal>
      <Stack
        align="center"
        textAlign="center"
        gap="3"
        py="14"
        px="6"
        bg="surface"
        borderRadius="sheet"
        boxShadow="panel"
      >
        <Box position="relative" w="24" h="14" mb="2" aria-hidden>
          {TILES.map((tile, i) => (
            <Box
              asChild
              key={i}
              position="absolute"
              boxSize="30px"
              borderRadius="8px"
              borderWidth="1.5px"
              borderColor="border.strong"
              bg="surface"
              style={{ left: tile.x }}
            >
              <motion.div
                initial={{ y: 20, opacity: 0, rotate: 0 }}
                animate={{ y: tile.y, opacity: 1, rotate: tile.rotate }}
                transition={{ ...springs.pop, delay: 0.1 + i * 0.08 }}
              />
            </Box>
          ))}
        </Box>
        <Heading as="h2" fontSize="xl" fontWeight="bold" letterSpacing="title">
          You&apos;re not in a workspace
        </Heading>
        <Text color="textMuted" maxW="sm" fontSize="sm">
          Workspaces hold your agents, runs, and teammates. Create one, or ask a teammate to add you to theirs.
        </Text>
        <Button mt="2" onClick={() => setOpen(true)}>
          <Plus aria-hidden /> Create workspace
        </Button>
        <CreateWorkspaceDialog open={open} onOpenChange={setOpen} />
      </Stack>
    </Reveal>
  );
}
