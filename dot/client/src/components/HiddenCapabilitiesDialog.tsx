import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useLanguage } from "@/components/LanguageProvider";
import { HIDDEN_CAPABILITIES, type PreviewRole } from "@/lib/hiddenCapabilities";
import { EyeOff } from "lucide-react";

interface HiddenCapabilitiesDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  role: PreviewRole;
}

export function HiddenCapabilitiesDialog({ open, onOpenChange, role }: HiddenCapabilitiesDialogProps) {
  const { t } = useLanguage();
  const items = HIDDEN_CAPABILITIES[role] ?? [];
  const roleLabel = t(`home.role.${role}`);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[480px]" data-testid="dialog-hidden-capabilities">
        <DialogHeader>
          <DialogTitle data-testid="text-hidden-capabilities-title">
            {t("home.previewHiddenTitle", { role: roleLabel })}
          </DialogTitle>
          <DialogDescription>
            {t("home.previewHiddenDesc", { role: roleLabel })}
          </DialogDescription>
        </DialogHeader>
        <ul className="space-y-2 mt-2" data-testid="list-hidden-capabilities">
          {items.map((key) => {
            const slug = key.split(".").pop() ?? key;
            return (
              <li
                key={key}
                className="flex items-center gap-2 text-sm"
                data-testid={`item-hidden-${slug}`}
              >
                <EyeOff className="h-4 w-4 text-muted-foreground shrink-0" />
                <span>{t(key)}</span>
              </li>
            );
          })}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
