import { createContext, useContext, type ReactNode } from "react";
import { cn } from "@/lib/utils";

// Draft mode unlocks form fields for local exploration only. Keep subscriberMode
// true so integrations and template actions remain unavailable.
interface WizardReadOnlyValue {
  subscriberMode: boolean;
  draftStep?: (step: number) => void;
}

const WizardReadOnlyContext = createContext<WizardReadOnlyValue>({
  subscriberMode: false,
});

export function WizardReadOnlyProvider({
  subscriberMode,
  draftStep,
  children,
}: {
  subscriberMode: boolean;
  draftStep?: (step: number) => void;
  children: ReactNode;
}) {
  return (
    <WizardReadOnlyContext.Provider value={{ subscriberMode, draftStep }}>
      {children}
    </WizardReadOnlyContext.Provider>
  );
}

export function useWizardReadOnly() {
  return useContext(WizardReadOnlyContext);
}

/**
 * Wraps a region whose form controls must be locked when a subscriber is
 * customizing their plan. In any non-subscriber flow this renders its children
 * untouched (no DOM change), so existing admin flows are unaffected. In
 * subscriber mode it renders a disabled <fieldset> — a block element, so the
 * caller should pass the matching `space-y-*` class to preserve spacing.
 */
export function ReadOnlyFieldset({ children, className }: { children: ReactNode; className?: string }) {
  const { subscriberMode, draftStep } = useWizardReadOnly();
  if (draftStep) return <div className={className}>{children}</div>;
  if (!subscriberMode) return <>{children}</>;
  return (
    <fieldset disabled className={cn("m-0 p-0 border-0 min-w-0", className)}>
      {children}
    </fieldset>
  );
}
