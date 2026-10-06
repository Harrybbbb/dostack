"use client";

import { Box, Flex } from "@chakra-ui/react";
import { motion } from "motion/react";
import { useId } from "react";
import { springs } from "@/theme/motion";

interface SegmentedControlProps<T extends string> {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}

/** iOS segmented control for switching a view's filter (a radio group under the hood). */
export function SegmentedControl<T extends string>({ label, value, options, onChange }: SegmentedControlProps<T>) {
  const layoutId = useId();
  return (
    <Flex role="radiogroup" aria-label={label} display="inline-flex" p="0.5" bg="fill" borderRadius="9px" gap="0.5">
      {options.map((option) => {
        const active = option.value === value;
        return (
          <Box
            key={option.value}
            as="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(option.value)}
            position="relative"
            minW="20"
            px="3.5"
            h="8"
            fontSize="sm"
            fontWeight={active ? "semibold" : "medium"}
            color={active ? "text" : "textMuted"}
            borderRadius="7px"
            transition="color {durations.fast}"
            _hover={{ color: "text" }}
            _focusVisible={{ outline: "2px solid", outlineColor: "focusRing" }}
          >
            {active ? (
              <Box asChild position="absolute" inset="0" bg="control.thumb" borderRadius="7px" boxShadow="thumb">
                <motion.span layoutId={layoutId} transition={springs.smooth} />
              </Box>
            ) : null}
            <Box as="span" position="relative">
              {option.label}
            </Box>
          </Box>
        );
      })}
    </Flex>
  );
}
