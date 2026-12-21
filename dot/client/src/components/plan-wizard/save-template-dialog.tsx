
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { useMutation, useQueryClient, useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useFormContext } from "react-hook-form";

interface SaveTemplateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface User {
  id: string;
  email: string;
  name: string;
  role: string;
}

export default function SaveTemplateDialog({ open, onOpenChange }: SaveTemplateDialogProps) {
  const [templateName, setTemplateName] = useState("");
  const [templateDescription, setTemplateDescription] = useState("");
  const [isGlobal, setIsGlobal] = useState(false);
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const form = useFormContext();

  const { data: user } = useQuery<User>({
    queryKey: ["/api/auth/user"],
  });

  const isAdmin = user?.role === "admin";

  const saveTemplateMutation = useMutation({
    mutationFn: async (templateData: any) => {
      const response = await apiRequest("POST", "/api/templates", templateData);
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/templates"] });
      if (isGlobal) {
        queryClient.invalidateQueries({ queryKey: ["/api/templates/global"] });
      }
      toast({
        title: "Template Saved",
        description: "Your template has been saved successfully.",
      });
      handleClose();
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to save template.",
        variant: "destructive",
      });
    },
  });

  const handleSave = () => {
    if (!templateName.trim()) {
      toast({
        title: "Name Required",
        description: "Please enter a name for the template.",
        variant: "destructive",
      });
      return;
    }

    const formData = form.getValues();
    const templateData = {
      name: templateName,
      description: templateDescription,
      planData: formData,
      isGlobal,
    };

    saveTemplateMutation.mutate(templateData);
  };

  const handleClose = () => {
    setTemplateName("");
    setTemplateDescription("");
    setIsGlobal(false);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Save as Template</DialogTitle>
          <DialogDescription>
            Save your current plan configuration as a template for future use.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div>
            <Label htmlFor="template-name">Template Name</Label>
            <Input
              id="template-name"
              placeholder="e.g., Enterprise Plan Template"
              value={templateName}
              onChange={(e) => setTemplateName(e.target.value)}
            />
          </div>

          <div>
            <Label htmlFor="template-description">Description (Optional)</Label>
            <Textarea
              id="template-description"
              placeholder="Describe when to use this template..."
              value={templateDescription}
              onChange={(e) => setTemplateDescription(e.target.value)}
              rows={3}
            />
          </div>

          {isAdmin && (
            <div className="flex items-center space-x-2">
              <Checkbox
                id="is-global"
                checked={isGlobal}
                onCheckedChange={(checked) => setIsGlobal(checked === true)}
              />
              <Label htmlFor="is-global" className="text-sm">
                Make this template available globally (Admin only)
              </Label>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={handleClose}>
            Cancel
          </Button>
          <Button 
            onClick={handleSave}
            disabled={saveTemplateMutation.isPending}
          >
            {saveTemplateMutation.isPending ? "Saving..." : "Save Template"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
