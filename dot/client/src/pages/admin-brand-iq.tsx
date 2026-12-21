import { BarChart3 } from "lucide-react";
import { AdminBackLink } from "@/components/AdminBackLink";
import { BrandIqContent } from "@/components/BrandIqContent";

export default function AdminBrandIq() {
  return (
    <div className="space-y-6 p-4 md:p-6 overflow-x-hidden w-full max-w-none">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="space-y-2 min-w-0">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <BarChart3 className="h-4 w-4 text-fuchsia-600" />
            BrandIQ Reporting
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight break-words">BrandIQ Intelligence Center</h1>
          <p className="max-w-full sm:max-w-3xl text-muted-foreground break-words">
            A central place to understand the business: the same KPI view as Network Dashboard, plus insights,
            canned reports, and a place to ask new questions.
          </p>
        </div>
        <div className="flex w-full justify-start sm:w-auto">
          <AdminBackLink />
        </div>
      </div>

      <BrandIqContent />
    </div>
  );
}
