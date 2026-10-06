import { Box, Flex, Heading, Text } from "@chakra-ui/react";
import { type ReactNode } from "react";
import { Reveal } from "@/components/motion/PageTransition";

/** iOS "Large Title" header with an optional eyebrow line above it. */
export function PageHeader({
  title,
  description,
  eyebrow,
  actions,
}: {
  title: string;
  description?: string;
  eyebrow?: string;
  actions?: ReactNode;
}) {
  return (
    <Reveal>
      <Flex gap="4" align={{ base: "flex-start", md: "flex-end" }} justify="space-between" wrap="wrap" mb="8">
        <Box minW="0">
          {eyebrow ? (
            <Text
              fontSize="xs"
              fontWeight="semibold"
              color="textSubtle"
              textTransform="uppercase"
              letterSpacing="0.06em"
              mb="1"
            >
              {eyebrow}
            </Text>
          ) : null}
          <Heading
            as="h1"
            fontSize={{ base: "3xl", md: "4xl" }}
            fontWeight="bold"
            letterSpacing="display"
            lineHeight="1.1"
          >
            {title}
          </Heading>
          {description ? (
            <Text mt="2" color="textMuted" fontSize="md" maxW="2xl">
              {description}
            </Text>
          ) : null}
        </Box>
        {actions}
      </Flex>
    </Reveal>
  );
}
