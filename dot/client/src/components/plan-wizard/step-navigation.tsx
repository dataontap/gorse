import { cn } from "@/lib/utils";
import { Check, Shield, Home } from "lucide-react";
import { useLocation } from "wouter";

interface StepNavigationProps {
  subscriberDraft?: boolean;
  currentStep: number;
  completedSteps: number[];
  onStepClick: (step: number) => void;
  isCollapsed: boolean;
  isMobile: boolean;
  onNavigate?: (path: string) => void;
}

const steps = [
  { number: 1, title: "Plan Information" },
  { number: 2, title: "Type & Lifecycle" },
  { number: 3, title: "Data Configuration" },
  { number: 4, title: "Voice & SMS" },
  { number: 5, title: "Pricing & Channels" },
  { number: 6, title: "Summary & Deploy" },
];

export default function StepNavigation({ subscriberDraft, currentStep, completedSteps, onStepClick, isCollapsed, isMobile, onNavigate }: StepNavigationProps) {
  const [, setLocation] = useLocation();
  const handleNavigate = (path: string) => {
    if (onNavigate) {
      onNavigate(path);
    } else {
      setLocation(path);
    }
  };
  
  const getStepStatus = (stepNumber: number) => {
    if (completedSteps.includes(stepNumber)) return "completed";
    if (stepNumber === currentStep) return "current";
    return "pending";
  };

  return (
    <nav className={cn("relative flex flex-col h-full", isMobile && "h-auto")}>
      <div className={cn(
        "flex-1 overflow-y-auto pb-40 space-y-2",
        isMobile && "flex flex-row items-center gap-1 overflow-x-auto overflow-y-hidden pb-0 space-y-0"
      )}>
        {steps.map((original) => {
          const step = subscriberDraft && original.number===6 ? {...original,title:"Plan summary"}:original;
          const status = getStepStatus(step.number);
          
          return (
            <button
              key={step.number}
              onClick={() => onStepClick(step.number)}
              className={cn(
                "w-full flex items-center transition-colors rounded-lg",
                isCollapsed ? "p-2 justify-center" : "p-3",
                isMobile && "w-10 h-10 shrink-0 p-1 justify-center",
                status === "completed" && "bg-green-50 border border-green-200 dark:bg-transparent dark:border-green-800",
                status === "current" && "bg-primary/10 border border-primary/20 dark:bg-transparent dark:border-primary/50",
                status === "pending" && "hover:bg-muted"
              )}
              aria-label={`Step ${step.number}: ${step.title}${status === "current" ? ", current" : status === "completed" ? ", completed" : ""}`}
              title={isCollapsed || isMobile ? step.title : undefined}
            >
              <div
                className={cn(
                  "w-8 h-8 rounded-full flex items-center justify-center text-sm font-medium",
                  !isCollapsed && "mr-3",
                  status === "completed" && "bg-green-500 text-white",
                  status === "current" && "bg-primary text-white",
                  status === "pending" && "border text-muted-foreground"
                )}
              >
                {status === "completed" ? (
                  <Check className="w-4 h-4" />
                ) : (
                  step.number
                )}
              </div>
              {!isCollapsed && (
                <span
                  className={cn(
                    "font-medium text-left",
                    status === "completed" && "text-green-700 dark:text-green-300",
                    status === "current" && "text-primary",
                    status === "pending" && "text-muted-foreground"
                  )}
                >
                  {step.title}
                </span>
              )}
            </button>
          );
        })}
      </div>
      
      {/* Admin & Home Buttons - Hidden per request */}
      {/* <div className="sticky bottom-0 left-0 right-0 bg-background border-t pt-3 pb-3 space-y-2 px-2">
        <button
          onClick={() => handleNavigate("/admin")}
          className={cn(
            "w-full flex items-center transition-all rounded-lg bg-purple-50 border border-purple-200 hover:bg-purple-100 hover:border-purple-300 dark:bg-transparent dark:border-purple-800 dark:hover:bg-purple-950/40 dark:hover:border-purple-700",
            isCollapsed ? "p-2 justify-center" : "p-3"
          )}
          title={isCollapsed ? "Admin Dashboard" : undefined}
          data-testid="button-admin"
        >
          <div
            className={cn(
              "w-8 h-8 rounded-full flex items-center justify-center bg-purple-500",
              !isCollapsed && "mr-3"
            )}
          >
            <Shield className="w-4 h-4 text-white" />
          </div>
          {!isCollapsed && (
            <span className="font-medium text-left text-purple-700 dark:text-purple-300">
              Admin Dashboard
            </span>
          )}
        </button>

        <button
          onClick={() => handleNavigate("/")}
          className={cn(
            "w-full flex items-center transition-all rounded-lg bg-blue-50 border border-blue-200 hover:bg-blue-100 hover:border-blue-300 dark:bg-transparent dark:border-blue-800 dark:hover:bg-blue-950/40 dark:hover:border-blue-700",
            isCollapsed ? "p-2 justify-center" : "p-3"
          )}
          title={isCollapsed ? "Home" : undefined}
          data-testid="button-home"
        >
          <div
            className={cn(
              "w-8 h-8 rounded-full flex items-center justify-center bg-blue-500",
              !isCollapsed && "mr-3"
            )}
          >
            <Home className="w-4 h-4 text-white" />
          </div>
          {!isCollapsed && (
            <span className="font-medium text-left text-blue-700 dark:text-blue-300">
              Home
            </span>
          )}
        </button>
      </div> */}
    </nav>
  );
}