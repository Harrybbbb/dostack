import { type Metadata } from "next";
import { NotchApp } from "@/features/voice/notch/NotchApp";

export const metadata: Metadata = { title: "Voice" };

/** The Mac app's voice notch (apps/desktop, ADR 0017). Outside the app shell: it draws only the notch. */
export default function NotchPage() {
  return <NotchApp />;
}
