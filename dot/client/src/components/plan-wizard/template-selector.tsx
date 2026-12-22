
import React, { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Scroll, FileText, Trash2, Globe } from "lucide-react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useFormContext } from "react-hook-form";
import { isDefaultTemplate } from "@shared/global-templates";

interface Template {
  id: number;
  templateUid: string;
  name: string;
  description: string;
  planData: any;
  isGlobal: boolean;
  createdAt: string;
  updatedAt: string;
}

interface TemplateSelectorProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export default function TemplateSelector({ open, onOpenChange }: TemplateSelectorProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const form = useFormContext();
  const [selectedTemplate, setSelectedTemplate] = useState<Template | null>(null);

  const { data: visibleTemplates = [], isLoading, refetch: refetchTemplates } = useQuery<Template[]>({
    queryKey: ["/api/templates"],
    queryFn: async () => {
      const response = await apiRequest("GET", "/api/templates");
      return response.json();
    },
  });

  const { data: globalTemplates = [], refetch: refetchGlobalTemplates } = useQuery<Template[]>({
    queryKey: ["/api/templates/global"],
    queryFn: async () => {
      const response = await apiRequest("GET", "/api/templates/global");
      return response.json();
    },
  });

  // Refetch templates when dialog opens
  React.useEffect(() => {
    if (open) {
      refetchTemplates();
      refetchGlobalTemplates();
    }
  }, [open, refetchTemplates, refetchGlobalTemplates]);

  const deleteTemplateMutation = useMutation({
    mutationFn: async (id: number) => {
      const response = await apiRequest("DELETE", `/api/templates/${id}`);
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/templates"] });
      toast({
        title: "Template Deleted",
        description: "Template has been deleted successfully.",
      });
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to delete template.",
        variant: "destructive",
      });
    },
  });

  const makeGlobalMutation = useMutation({
    mutationFn: async (id: number) => {
      const response = await apiRequest("PATCH", `/api/templates/${id}`, { isGlobal: true });
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/templates"] });
      queryClient.invalidateQueries({ queryKey: ["/api/templates/global"] });
      toast({
        title: "Template Made Global",
        description: "Template is now available to all users.",
      });
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to make template global.",
        variant: "destructive",
      });
    },
  });

  const applyTemplate = (template: Template) => {
    // Apply template data to form
    Object.keys(template.planData).forEach(key => {
      if (template.planData[key] !== undefined && template.planData[key] !== null) {
        form.setValue(key, template.planData[key]);
      }
    });

    // Set the templateUid to show which template was applied
    form.setValue('templateUid', template.templateUid);

    toast({
      title: "Template Applied",
      description: `Template "${template.name}" has been applied to your plan.`,
    });

    onOpenChange(false);
  };

  // The first request also returns global templates, which have their own list.
  const templates = visibleTemplates.filter((template) => !template.isGlobal);
  const allTemplates = [...globalTemplates, ...templates];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl max-h-[80vh] overflow-y-auto mx-0 sm:mx-4 w-[calc(100vw-2rem)] sm:w-full">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileText className="w-5 h-5" />
            Choose a Template
          </DialogTitle>
          <DialogDescription>
            Select from saved templates or global templates to quickly set up your plan.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-6">
          {isLoading ? (
            <div className="text-center py-8">Loading templates...</div>
          ) : allTemplates.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground">
              <Scroll className="w-12 h-12 mx-auto mb-4 text-muted-foreground" />
              <p>No templates found</p>
              <p className="text-sm">Save your first template from the summary step</p>
            </div>
          ) : (
            <>
              {globalTemplates.length > 0 && (
                <div>
                  <h3 className="text-lg font-medium mb-3 flex items-center gap-2">
                    <Badge variant="secondary">Global Templates</Badge>
                  </h3>
                  <div className="grid grid-cols-1 gap-4">
                    {globalTemplates.map((template) => (
                      <TemplateCard
                        key={template.id}
                        template={template}
                        onApply={applyTemplate}
                        onDelete={deleteTemplateMutation.mutate}
                        canDelete={false}
                      />
                    ))}
                  </div>
                </div>
              )}

              {templates.length > 0 && (
                <div>
                  <h3 className="text-lg font-medium mb-3 flex items-center gap-2">
                    <Badge variant="outline">My Templates</Badge>
                  </h3>
                  <div className="grid grid-cols-1 gap-4">
                    {templates.map((template) => (
                      <TemplateCard
                        key={template.id}
                        template={template}
                        onApply={applyTemplate}
                        onDelete={deleteTemplateMutation.mutate}
                        onMakeGlobal={makeGlobalMutation.mutate}
                        canDelete={true}
                        canMakeGlobal={true}
                        isMakingGlobal={makeGlobalMutation.isPending}
                      />
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface TemplateCardProps {
  template: Template;
  onApply: (template: Template) => void;
  onDelete: (id: number) => void;
  onMakeGlobal?: (id: number) => void;
  canDelete: boolean;
  canMakeGlobal?: boolean;
  isMakingGlobal?: boolean;
}

function TemplateCard({ template, onApply, onDelete, onMakeGlobal, canDelete, canMakeGlobal, isMakingGlobal }: TemplateCardProps) {
  return (
    <Card className="hover:shadow-md transition-shadow">
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex-1 min-w-0">
            <CardTitle className="text-base truncate">{template.name}</CardTitle>
            {template.description && (
              <p className="text-sm text-muted-foreground mt-1 line-clamp-2">{template.description}</p>
            )}
          </div>
          <div className="flex items-center gap-2 flex-shrink-0">
            {isDefaultTemplate(template) && <Badge className="text-xs">Default</Badge>}
            {template.isGlobal && (
              <Badge variant="secondary" className="text-xs">
                Global
              </Badge>
            )}
            {canDelete && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => onDelete(template.id)}
                className="text-red-600 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300 h-6 w-6 p-0"
              >
                <Trash2 className="w-3 h-3" />
              </Button>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent className="pt-0">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="text-xs text-muted-foreground">
            Created {new Date(template.createdAt).toLocaleDateString()}
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            {canMakeGlobal && onMakeGlobal && !template.isGlobal && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => onMakeGlobal(template.id)}
                disabled={isMakingGlobal}
                className="h-7 w-full sm:w-auto flex-shrink-0"
              >
                <Globe className="w-3 h-3 mr-1" />
                {isMakingGlobal ? "Saving..." : "Make it Global"}
              </Button>
            )}
            <Button
              size="sm"
              onClick={() => onApply(template)}
              className="h-7 w-full sm:w-auto flex-shrink-0"
            >
              Apply Template
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
