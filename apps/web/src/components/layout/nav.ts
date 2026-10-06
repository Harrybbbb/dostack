import { Bot, CheckCheck, LayoutGrid, type LucideIcon, Play, Plug, Settings } from "lucide-react";

export interface NavItem {
  label: string;
  href: string;
  icon: LucideIcon;
  /** Set while a destination is not built yet; the item renders disabled with this note. */
  comingIn?: string;
  /** A live count shown beside the label. */
  badge?: "pendingApprovals";
}

export const NAV_ITEMS: NavItem[] = [
  { label: "Overview", href: "/", icon: LayoutGrid },
  { label: "Agents", href: "/agents", icon: Bot },
  { label: "Runs", href: "/runs", icon: Play },
  { label: "Approvals", href: "/approvals", icon: CheckCheck, badge: "pendingApprovals" },
  { label: "Integrations", href: "/integrations", icon: Plug },
  { label: "Settings", href: "/settings", icon: Settings },
];

export function isActive(item: NavItem, pathname: string): boolean {
  return item.href === "/" ? pathname === "/" : pathname === item.href || pathname.startsWith(`${item.href}/`);
}
