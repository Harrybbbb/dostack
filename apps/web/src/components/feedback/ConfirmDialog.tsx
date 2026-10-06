"use client";

import { Button, Dialog, HStack, Portal, Text } from "@chakra-ui/react";
import { type ReactNode } from "react";

interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  pending?: boolean;
  /** Destructive actions get a red confirm button. Cancel is always equally visible. */
  destructive?: boolean;
}

/** An iOS-style alert: centred title and message, two equal-width actions. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  onConfirm,
  pending,
  destructive,
}: ConfirmDialogProps) {
  return (
    <Dialog.Root open={open} onOpenChange={(e) => onOpenChange(e.open)} role="alertdialog" placement="center" size="xs">
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner px="4">
          <Dialog.Content textAlign="center" maxW="sm">
            <Dialog.Header justifyContent="center" pt="6" pb="1">
              <Dialog.Title>{title}</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body pb="5">
              <Text fontSize="sm" color="textMuted">
                {description}
              </Text>
            </Dialog.Body>
            <Dialog.Footer pt="0" pb="5" px="5">
              <HStack w="full" gap="2.5">
                <Dialog.ActionTrigger asChild>
                  <Button variant="outline" flex="1" disabled={pending}>
                    Cancel
                  </Button>
                </Dialog.ActionTrigger>
                <Button flex="1" colorPalette={destructive ? "red" : "brand"} onClick={onConfirm} loading={pending}>
                  {confirmLabel}
                </Button>
              </HStack>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}
