
import { useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Shield } from "lucide-react";

interface User {
  id: string;
  email: string;
  name: string;
  role: string;
}

interface AdminInfoDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function AdminInfoDialog({ open, onOpenChange }: AdminInfoDialogProps) {
  const { data: user } = useQuery<User>({
    queryKey: ["/api/auth/user"],
  });

  if (!user) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Shield className="h-5 w-5 text-primary" />
            Admin Information
          </DialogTitle>
          <DialogDescription>
            Your admin account details
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-4">
          <div className="grid grid-cols-3 items-center gap-4">
            <span className="text-sm font-medium">Email:</span>
            <span className="col-span-2 text-sm text-muted-foreground">{user.email}</span>
          </div>
          <div className="grid grid-cols-3 items-center gap-4">
            <span className="text-sm font-medium">Name:</span>
            <span className="col-span-2 text-sm text-muted-foreground">{user.name}</span>
          </div>
          <div className="grid grid-cols-3 items-center gap-4">
            <span className="text-sm font-medium">Role:</span>
            <div className="col-span-2">
              <Badge variant="outline" className="capitalize">
                {user.role}
              </Badge>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
