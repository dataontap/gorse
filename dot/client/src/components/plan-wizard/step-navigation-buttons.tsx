import {useWizardReadOnly} from "./wizard-readonly-context";
import { Button } from "@/components/ui/button";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { usePlanWizard } from "@/hooks/use-plan-wizard";
import { useToast } from "@/hooks/use-toast";

interface StepNavigationButtonsProps {
  currentStep: number;
  className?: string;
  onNextBeforeNavigate?: () => Promise<boolean> | boolean;
}

export default function StepNavigationButtons({ 
  currentStep, 
  className = "",
  onNextBeforeNavigate 
}: StepNavigationButtonsProps) {
  const {draftStep}=useWizardReadOnly();
  const wizard = usePlanWizard();
  const { toast } = useToast();

  if (wizard.mode === "view") {
    return (
      <div className={`flex justify-center items-center pt-6 border-t border-border ${className}`}>
        <div className="text-sm text-muted-foreground">
          Viewing Step {currentStep} of 6 (Read-Only)
        </div>
      </div>
    );
  }

  const handlePrevious = async () => {
    if (currentStep > 1) {
      (draftStep ?? wizard.goToStep)(currentStep - 1);
    }
  };

  const handleNext = async () => {
    if (draftStep) return draftStep(currentStep+1);
    // Show notification and allow navigation
    toast({
      title: "Notice",
      description: "Not all recommended configurations provided in previous step. Use the left side menu to navigate.",
      variant: "default",
    });
    
    if (currentStep < 6) {
      wizard.goToStep(currentStep + 1);
    }
  };

  return (
    <div className={`flex justify-between items-center pt-6 border-t border-border ${className}`}>
      {/* Previous Button - only show if not on first step */}
      {currentStep > 1 ? (
        <Button
          type="button"
          variant="outline"
          onClick={handlePrevious}
          className="flex items-center gap-2"
          data-testid="button-previous"
        >
          <ChevronLeft className="w-4 h-4" />
          Previous
        </Button>
      ) : (
        <div></div>
      )}

      {/* Step Indicator */}
      <div className="text-sm text-muted-foreground">
        Step {currentStep} of 6
      </div>

      {/* Next Button - only show if not on last step */}
      {currentStep < 6 ? (
        <Button
          type="button"
          onClick={handleNext}
          className="flex items-center gap-2"
          data-testid="button-next"
        >
          Next
          <ChevronRight className="w-4 h-4" />
        </Button>
      ) : (
        <div></div>
      )}
    </div>
  );
}