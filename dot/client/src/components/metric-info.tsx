import { HelpCircle, Database, Clock } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { METRIC_DEFINITIONS, type MetricDefinition } from "@/lib/metric-definitions";
import { useLanguage } from "@/components/LanguageProvider";
import { cn } from "@/lib/utils";

interface MetricInfoProps {
  metricId: string;
  isDemo?: boolean;
  className?: string;
}

export function MetricInfo({ metricId, isDemo, className }: MetricInfoProps) {
  const { t } = useLanguage();
  const def = METRIC_DEFINITIONS[metricId];
  if (!def) return null;

  const localized = (field: keyof MetricDefinition): string | undefined => {
    const fallback = def[field];
    if (!fallback) return undefined;
    const key = `metric.${metricId}.${field}`;
    const value = t(key);
    return value === key ? fallback : value;
  };

  const title = localized("title")!;
  const definition = localized("definition")!;
  const recency = localized("recency")!;
  const source = isDemo && def.demoSource ? localized("demoSource")! : localized("source")!;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          onClick={(e) => e.stopPropagation()}
          className={cn(
            "inline-flex shrink-0 items-center justify-center rounded-full text-muted-foreground/70 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
            className,
          )}
          aria-label={t("metricInfo.about", { title })}
          data-testid={`button-metric-info-${metricId}`}
        >
          <HelpCircle className="h-3.5 w-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="start"
        className="w-80 max-w-[calc(100vw-2rem)] p-4"
        onClick={(e) => e.stopPropagation()}
        data-testid={`popover-metric-info-${metricId}`}
      >
        <div className="space-y-3 text-left">
          <div>
            <p className="text-sm font-semibold leading-tight">{title}</p>
            <p className="mt-1 text-xs text-muted-foreground">{definition}</p>
          </div>
          <div className="flex gap-2">
            <Database className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <div className="min-w-0">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                {t("metricInfo.source")}
              </p>
              <p className="text-xs">{source}</p>
              {isDemo && (
                <p className="mt-0.5 text-xs font-medium text-amber-600 dark:text-amber-500">
                  {t("metricInfo.demoNote")}
                </p>
              )}
            </div>
          </div>
          <div className="flex gap-2">
            <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <div className="min-w-0">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                {t("metricInfo.recency")}
              </p>
              <p className="text-xs">{recency}</p>
            </div>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
