import { useState, type ReactNode } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useLanguage } from "@/components/LanguageProvider";

/**
 * Shared "Are you sure you want to log out?" confirmation. Every sign-out
 * button in the app goes through this so the prompt looks and reads the same
 * everywhere. Usage:
 *
 *   const confirm = useLogoutConfirm(() => appSignOut());
 *   <Button onClick={confirm.request}>Logout</Button>
 *   {confirm.dialog}
 */
export function useLogoutConfirm(onConfirm: () => unknown): { request: () => void; dialog: ReactNode } {
  const [open, setOpen] = useState(false);
  const dialog = <LogoutConfirmDialog open={open} onOpenChange={setOpen} onConfirm={onConfirm} />;
  return { request: () => setOpen(true), dialog };
}

export function LogoutConfirmDialog({ open, onOpenChange, onConfirm }: { open: boolean; onOpenChange: (open: boolean) => void; onConfirm: () => unknown }) {
  const { t } = useLanguage();
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent data-testid="dialog-logout-confirm">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("home.confirmLogout")}</AlertDialogTitle>
          <AlertDialogDescription>{t("home.logoutMessage")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel data-testid="button-logout-cancel">{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            onClick={() => { onOpenChange(false); void onConfirm(); }}
            data-testid="button-logout-confirm"
          >
            {t("common.logout")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
