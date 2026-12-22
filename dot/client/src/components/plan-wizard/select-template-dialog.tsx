import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useFormContext } from "react-hook-form";
import { Globe, User, AlertTriangle } from "lucide-react";

interface SelectTemplateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface Template {
  id: number;
  name: string;
  description?: string;
  isGlobal: boolean;
}

export default function SelectTemplateDialog({ open, onOpenChange }: SelectTemplateDialogProps) {
  const [selectedTemplate, setSelectedTemplate] = useState<Template | null>(null);
  const [showConfirmation, setShowConfirmation] = useState(false);
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const form = useFormContext();

  // Fetch user templates
  const { data: userTemplates = [] } = useQuery({
    queryKey: ["/api/templates"],
    enabled: open,
  });

  // Fetch global templates
  const { data: globalTemplates = [] } = useQuery({
    queryKey: ["/api/templates/global"],
    enabled: open,
  });

  const allTemplates = [
    ...(globalTemplates as Template[]).map((t: Template) => ({ ...t, isGlobal: true })),
    ...(userTemplates as Template[]).filter((t) => !t.isGlobal).map((t: Template) => ({ ...t, isGlobal: false }))
  ];

  const updateTemplateMutation = useMutation({
    mutationFn: async (templateData: any) => {
      const response = await apiRequest("PATCH", `/api/templates/${selectedTemplate!.id}`, templateData);
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/templates"] });
      queryClient.invalidateQueries({ queryKey: ["/api/templates/global"] });
      toast({
        title: "Template Updated",
        description: `Template "${selectedTemplate?.name}" has been updated with your current configuration.`,
      });
      handleClose();
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to update template.",
        variant: "destructive",
      });
    },
  });

  const handleTemplateSelect = (template: Template) => {
    setSelectedTemplate(template);
    setShowConfirmation(true);
  };

  const handleConfirmUpdate = () => {
    if (!selectedTemplate) return;

    const formData = form.getValues();
    const templateData = {
      name: selectedTemplate.name,
      description: selectedTemplate.description,
      planData: formData,
      isGlobal: selectedTemplate.isGlobal,
    };

    updateTemplateMutation.mutate(templateData);
  };

  const handleClose = () => {
    setSelectedTemplate(null);
    setShowConfirmation(false);
    onOpenChange(false);
  };

  const handleBackToSelection = () => {
    setShowConfirmation(false);
    setSelectedTemplate(null);
  };

  if (showConfirmation && selectedTemplate) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-amber-500" />
              Confirm Template Update
            </DialogTitle>
            <DialogDescription>
              Are you sure you want to overwrite this template with your current plan configuration?
            </DialogDescription>
          </DialogHeader>

          <Card>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="text-base">{selectedTemplate.name}</CardTitle>
                <Badge variant={selectedTemplate.isGlobal ? "default" : "secondary"}>
                  {selectedTemplate.isGlobal ? (
                    <>
                      <Globe className="w-3 h-3 mr-1" />
                      Global
                    </>
                  ) : (
                    <>
                      <User className="w-3 h-3 mr-1" />
                      Personal
                    </>
                  )}
                </Badge>
              </div>
              {selectedTemplate.description && (
                <CardDescription>{selectedTemplate.description}</CardDescription>
              )}
            </CardHeader>
          </Card>

          <div className="bg-amber-50 dark:bg-transparent border border-amber-200 dark:border-amber-800 rounded-lg p-3">
            <p className="text-sm text-amber-800 dark:text-amber-200">
              <strong>Warning:</strong> This action cannot be undone. The template's current configuration will be permanently replaced.
            </p>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={handleBackToSelection}>
              Back
            </Button>
            <Button variant="outline" onClick={handleClose}>
              Cancel
            </Button>
            <Button 
              onClick={handleConfirmUpdate}
              disabled={updateTemplateMutation.isPending}
              data-testid="button-confirm-update"
            >
              {updateTemplateMutation.isPending ? "Updating..." : "Update Template"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Save to Current Template</DialogTitle>
          <DialogDescription>
            Select an existing template to update with your current plan configuration.
          </DialogDescription>
        </DialogHeader>

        <ScrollArea className="h-96">
          <div className="space-y-3">
            {allTemplates.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground">
                <p>No templates available.</p>
                <p className="text-sm">Create a new template first to use this feature.</p>
              </div>
            ) : (
              allTemplates.map((template: Template) => (
                <Card 
                  key={`${template.isGlobal ? 'global' : 'user'}-${template.id}`}
                  className="cursor-pointer hover:bg-accent transition-colors"
                  onClick={() => handleTemplateSelect(template)}
                  data-testid={`card-template-${template.id}`}
                >
                  <CardHeader className="pb-2">
                    <div className="flex items-center justify-between">
                      <CardTitle className="text-base">{template.name}</CardTitle>
                      <Badge variant={template.isGlobal ? "default" : "secondary"}>
                        {template.isGlobal ? (
                          <>
                            <Globe className="w-3 h-3 mr-1" />
                            Global
                          </>
                        ) : (
                          <>
                            <User className="w-3 h-3 mr-1" />
                            Personal
                          </>
                        )}
                      </Badge>
                    </div>
                  </CardHeader>
                  {template.description && (
                    <CardContent className="pt-0">
                      <CardDescription>{template.description}</CardDescription>
                    </CardContent>
                  )}
                </Card>
              ))
            )}
          </div>
        </ScrollArea>

        <DialogFooter>
          <Button variant="outline" onClick={handleClose}>
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}