"use client";

import { Button, type ButtonProps, chakra } from "@chakra-ui/react";
import { Upload } from "lucide-react";
import { useRef } from "react";
import { toaster } from "@/components/feedback/toaster";
import { ApiRequestError } from "@/lib/api/client";
import { resumeFileProblem, useUploadResume } from "../api/queries";

/** Picks a resume file and uploads it (ADR 0014). Runs waiting for a resume continue right away. */
export function ResumeUploadButton({
  label = "Upload resume",
  ...button
}: { label?: string } & Omit<ButtonProps, "onClick" | "children">) {
  const input = useRef<HTMLInputElement>(null);
  const upload = useUploadResume();

  async function pick(file: File | undefined) {
    if (input.current) input.current.value = "";
    if (!file) return;
    const problem = resumeFileProblem(file);
    if (problem) {
      toaster.error({ title: "Can't use this file", description: problem });
      return;
    }
    try {
      const resume = await upload.mutateAsync(file);
      const waiting = resume.resumedRuns ?? 0;
      toaster.success({
        title: "Resume saved",
        description: waiting
          ? `${waiting} run${waiting === 1 ? "" : "s"} waiting for it continue now.`
          : `${resume.fileName} is ready for your agents.`,
      });
    } catch (error) {
      toaster.error({
        title: "Couldn't save the resume",
        description: error instanceof ApiRequestError ? error.message : undefined,
      });
    }
  }

  return (
    <>
      <chakra.input
        ref={input}
        type="file"
        accept=".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain"
        display="none"
        aria-hidden
        tabIndex={-1}
        onChange={(event) => void pick(event.target.files?.[0])}
      />
      <Button size="sm" {...button} loading={upload.isPending} onClick={() => input.current?.click()}>
        <Upload aria-hidden /> {label}
      </Button>
    </>
  );
}
