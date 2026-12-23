import { useQuery } from "@tanstack/react-query";
import type { CheckinStep } from "@shared/checkins";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const LABELS: Record<CheckinStep, string> = {
  purchase: "Bought the eSIM", install: "Installed the eSIM", plan: "Added a plan", data: "Used mobile data",
};

/** Where new customers get stuck, and how likely they are to recommend Dot at each step. */
export function CheckinSummary() {
  const { data, isError } = useQuery<{ step: CheckinStep; answers: number; neededHelp: number; stillStuck: number; scores: number; nps: number | null }[]>({
    queryKey: ["/api/admin/checkins"],
  });
  return (
    <Card data-testid="card-checkin-summary">
      <CardHeader>
        <CardTitle>New customer check-ins</CardTitle>
        <CardDescription>Last 90 days. These scores are separate from the main NPS, which is asked after a week.</CardDescription>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        {isError ? <p className="text-sm text-destructive">Could not load check-ins.</p> : !data ? <p className="text-sm text-muted-foreground">Loading…</p> : (
          <Table>
            <TableHeader><TableRow>
              <TableHead>Step</TableHead><TableHead>Answers</TableHead><TableHead>Asked for help</TableHead><TableHead>Still need help</TableHead><TableHead>NPS</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {data.map((row) => (
                <TableRow key={row.step} data-testid={`row-checkin-${row.step}`}>
                  <TableCell className="font-medium">{LABELS[row.step]}</TableCell>
                  <TableCell>{row.answers}</TableCell><TableCell>{row.neededHelp}</TableCell><TableCell>{row.stillStuck}</TableCell>
                  <TableCell>{row.nps === null ? "No scores yet" : `${row.nps} (${row.scores} ${row.scores === 1 ? "score" : "scores"})`}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
