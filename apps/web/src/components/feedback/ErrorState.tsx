import { Box, Button, Code, Flex, Heading, Text } from "@chakra-ui/react";
import { RotateCw, TriangleAlert } from "lucide-react";
import { type ReactNode } from "react";

interface ErrorStateProps {
  title: string;
  message: string;
  code?: string;
  hint?: ReactNode;
  onRetry?: () => void;
  retrying?: boolean;
}

export function ErrorState({ title, message, code, hint, onRetry, retrying }: ErrorStateProps) {
  return (
    <Flex role="alert" gap="3" p="4" bg="status.error.bg" borderRadius="12px" align="flex-start">
      <Box asChild boxSize="5" color="status.error.solid" flexShrink={0} mt="0.5">
        <TriangleAlert aria-hidden />
      </Box>
      <Flex direction="column" align="flex-start" gap="2" minW="0">
        <Heading as="h3" fontSize="sm" fontWeight="semibold" color="status.error.fg">
          {title}
        </Heading>
        <Text fontSize="sm" color="text">
          {message}
          {code ? (
            <>
              {" "}
              <Code fontSize="xs" bg="surface" color="textMuted" borderRadius="6px">
                {code}
              </Code>
            </>
          ) : null}
        </Text>
        {hint ? (
          <Text fontSize="sm" color="textMuted">
            {hint}
          </Text>
        ) : null}
        {onRetry ? (
          <Button size="sm" variant="outline" mt="1" onClick={onRetry} loading={retrying} loadingText="Retrying">
            <RotateCw aria-hidden /> Try again
          </Button>
        ) : null}
      </Flex>
    </Flex>
  );
}
