import { Box, Button, Heading, Stack, Text } from "@chakra-ui/react";
import NextLink from "next/link";
import { ProductMark } from "@/components/layout/ProductMark";

export default function NotFound() {
  return (
    <Stack
      as="main"
      minH="100dvh"
      align="center"
      justify="center"
      textAlign="center"
      gap="3"
      px="4"
      bg="canvas"
      style={{
        backgroundImage: "radial-gradient(var(--chakra-colors-chrome-dot) 1px, transparent 1.2px)",
        backgroundSize: "22px 22px",
      }}
    >
      <Box animation="rise-in 520ms {easings.ios} both" mb="2">
        <ProductMark size="lg" />
      </Box>
      <Text fontFamily="mono" fontSize="sm" color="textSubtle">
        404
      </Text>
      <Heading as="h1" fontSize="3xl" fontWeight="bold" letterSpacing="display">
        This page doesn&apos;t exist yet
      </Heading>
      <Text color="textMuted" maxW="sm">
        It may belong to a part of DoStack that hasn&apos;t shipped.
      </Text>
      <Button asChild mt="4">
        <NextLink href="/">Back to overview</NextLink>
      </Button>
    </Stack>
  );
}
