import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useLanguage } from "@/components/LanguageProvider";
import type { User } from "@shared/schema";

// A role-aware "Back to <portal>" link used by the eight wholesale-facing
// pages (Wholesale Contracts, Business Planning, Brand Management, etc.)
// that are mounted under both /admin/* and /partner/*. For a Partner the
// link points back to the Partner Portal landing page; for any other role
// (admin, owner, agent, user) it points back to /admin to preserve the
// previous behaviour exactly.
interface AdminBackLinkProps {
  variant?: "outline" | "ghost" | "default";
  size?: "sm" | "default";
  className?: string;
  /** Optional: hide the button text on small screens. */
  responsive?: boolean;
  /** Optional override for the test id (each call site is unique). */
  testId?: string;
}

export function AdminBackLink({
  variant = "outline",
  size = "sm",
  className,
  responsive = false,
  testId,
}: AdminBackLinkProps) {
  const { t } = useLanguage();
  const { data: user } = useQuery<User>({ queryKey: ["/api/auth/user"], retry: false });
  const isPartner = user?.role === "partner";
  const href = isPartner ? "/partner" : "/admin";
  const label = isPartner ? t("nav.backToWholesalePortal") : t("nav.backToAdmin");

  return (
    <Link href={href}>
      <Button
        variant={variant}
        size={size}
        className={`gap-2 w-full sm:w-auto ${className || ""}`}
        data-testid={testId || (isPartner ? "button-back-to-partner" : "button-back-to-admin")}
      >
        <ArrowLeft className="h-4 w-4" />
        <span className={responsive ? "hidden sm:inline" : undefined}>{label}</span>
      </Button>
    </Link>
  );
}
