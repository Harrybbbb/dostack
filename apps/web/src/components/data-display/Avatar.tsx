import { Flex } from "@chakra-ui/react";
import { initials } from "@/lib/formatting/time";

/** iOS Contacts-style monogram: silver gradient disc with white initials. */
export function Avatar({ name, size = 8 }: { name: string; size?: 7 | 8 | 9 | 10 }) {
  return (
    <Flex
      boxSize={size}
      flexShrink={0}
      align="center"
      justify="center"
      borderRadius="full"
      color="white"
      fontSize={size >= 9 ? "sm" : "xs"}
      fontWeight="semibold"
      letterSpacing="0.02em"
      bgGradient="to-b"
      gradientFrom="avatar.top"
      gradientTo="avatar.bottom"
      boxShadow="inset 0 0.5px 0 rgba(255,255,255,0.4)"
      aria-hidden
    >
      {initials(name)}
    </Flex>
  );
}
