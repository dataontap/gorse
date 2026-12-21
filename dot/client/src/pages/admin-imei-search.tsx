import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { useMutation } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { 
  Search, 
  Smartphone, 
  ShieldCheck, 
  ShieldAlert, 
  CheckCircle2, 
  XCircle,
  AlertCircle,
  Info,
  HelpCircle
} from "lucide-react";
import { Badge } from "@/components/ui/badge";

const imeiSchema = z.object({
  imei: z.string().length(15, "IMEI must be exactly 15 digits").regex(/^\d+$/, "IMEI must contain only digits"),
});

type ImeiFormValues = z.infer<typeof imeiSchema>;

interface ImeiResult {
  imei: string;
  status: "clean" | "blacklisted" | "unknown";
  make: string;
  model: string;
  compatibility: {
    network: string;
    isCompatible: boolean;
    notes: string;
  }[];
  blacklistReason?: string;
  notes?: string;
  timestamp: string;
}

export default function AdminImeiSearch() {
  const { toast } = useToast();
  const [result, setResult] = useState<ImeiResult | null>(null);

  const form = useForm<ImeiFormValues>({
    resolver: zodResolver(imeiSchema),
    defaultValues: {
      imei: "",
    },
  });

  const checkImeiMutation = useMutation({
    mutationFn: async (values: ImeiFormValues) => {
      const res = await apiRequest("POST", "/api/admin/imei-check", values);
      return res.json();
    },
    onSuccess: (data) => {
      setResult(data);
      toast({
        title: "IMEI Check Complete",
        description: `Successfully checked IMEI: ${data.imei}`,
      });
    },
    onError: (error: any) => {
      toast({
        title: "Check Failed",
        description: error.message || "Failed to check IMEI",
        variant: "destructive",
      });
    },
  });

  const onSubmit = (values: ImeiFormValues) => {
    checkImeiMutation.mutate(values);
  };

  return (
    <div className="min-h-screenbg-muted">
      <main className="p-8">
        <div className="max-w-4xl mx-auto space-y-6">
          <div className="flex items-center justify-between">
            <h1 className="text-3xl font-bold text-foreground">IMEI Intelligence</h1>
            <Badge variant="outline" className="bg-blue-50 text-blue-700 border-blue-200">
              Admin Tool
            </Badge>
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Search className="h-5 w-5 text-blue-600" />
                Device Search
              </CardTitle>
              <CardDescription>
                Search by 15-digit IMEI to check blacklist status and network compatibility.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Form {...form}>
                <form onSubmit={form.handleSubmit(onSubmit)} className="flex gap-4 items-end">
                  <FormField
                    control={form.control}
                    name="imei"
                    render={({ field }) => (
                      <FormItem className="flex-1">
                        <FormLabel>IMEI Number</FormLabel>
                        <FormControl>
                          <Input 
                            placeholder="Enter 15-digit IMEI..." 
                            className="font-mono text-lg"
                            {...field} 
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <Button 
                    type="submit" 
                    className="h-10 px-8 bg-blue-600 hover:bg-blue-700"
                    disabled={checkImeiMutation.isPending}
                  >
                    {checkImeiMutation.isPending ? "Searching..." : "Search"}
                  </Button>
                </form>
              </Form>
            </CardContent>
          </Card>

          {result && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
              <Card className="md:col-span-2">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <Smartphone className="h-5 w-5 text-muted-foreground" />
                    Device Information
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-1">
                      <p className="text-sm text-muted-foreground">Make</p>
                      <p className="text-lg font-semibold">{result.make}</p>
                    </div>
                    <div className="space-y-1">
                      <p className="text-sm text-muted-foreground">Model</p>
                      <p className="text-lg font-semibold">{result.model}</p>
                    </div>
                    <div className="space-y-1">
                      <div className="flex items-center gap-1.5">
                        <p className="text-sm text-muted-foreground">IMEI</p>
                        <HelpCircle 
                          className="h-3 w-3 text-blue-400 cursor-pointer hover:text-blue-600 transition-colors" 
                          onClick={() => {
                            const pill = document.querySelector('button[aria-label="Open TaaS Help"]') as HTMLButtonElement;
                            if (pill) pill.click();
                            setTimeout(() => {
                              const textarea = document.querySelector('textarea[placeholder="Ask the expert assistant..."]') as HTMLTextAreaElement;
                              if (textarea) {
                                textarea.value = "What is an IMEI and why is it used for device intelligence?";
                                const event = new Event('input', { bubbles: true });
                                textarea.dispatchEvent(event);
                              }
                            }, 500);
                          }}
                        />
                      </div>
                      <p className="text-lg font-mono">{result.imei}</p>
                    </div>
                    <div className="space-y-1">
                      <p className="text-sm text-muted-foreground">Last Checked</p>
                      <p className="text-lg font-semibold">
                        {new Date(result.timestamp).toLocaleTimeString()}
                      </p>
                    </div>
                  </div>

                  <div className="pt-4 border-t">
                    <p className="text-sm font-semibold mb-3">Network Compatibility</p>
                    <div className="space-y-2">
                      {result.compatibility.length > 0 ? (
                        result.compatibility.map((network, idx) => (
                          <div key={idx} className="flex items-start gap-3 p-3 rounded-lg bg-muted border border-border">
                            {network.isCompatible ? (
                              <CheckCircle2 className="h-5 w-5 text-green-500 mt-0.5" />
                            ) : (
                              <XCircle className="h-5 w-5 text-red-500 mt-0.5" />
                            )}
                            <div>
                              <p className="text-sm font-medium">{network.network}</p>
                              <p className="text-xs text-muted-foreground">{network.notes}</p>
                            </div>
                          </div>
                        ))
                      ) : (
                        <div className="flex items-center gap-2 text-muted-foreground italic py-2">
                          <Info className="h-4 w-4" />
                          <span className="text-sm">No compatibility data available for this device.</span>
                        </div>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>

              <div className="space-y-6">
                <Card className={result.status === 'blacklisted' ? 'border-red-200 bg-red-50' : 'border-green-200 bg-green-50'}>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-base flex items-center gap-2">
                      {result.status === 'blacklisted' ? (
                        <ShieldAlert className="h-5 w-5 text-red-600" />
                      ) : (
                        <ShieldCheck className="h-5 w-5 text-green-600" />
                      )}
                      Blacklist Status
                      <HelpCircle 
                        className="h-3.5 w-3.5 text-muted-foreground cursor-pointer hover:text-muted-foreground transition-colors" 
                        onClick={() => {
                          const pill = document.querySelector('button[aria-label="Open TaaS Help"]') as HTMLButtonElement;
                          if (pill) pill.click();
                          setTimeout(() => {
                            const textarea = document.querySelector('textarea[placeholder="Ask the expert assistant..."]') as HTMLTextAreaElement;
                            if (textarea) {
                              textarea.value = "What does it mean if a device is blacklisted?";
                              const event = new Event('input', { bubbles: true });
                              textarea.dispatchEvent(event);
                            }
                          }, 500);
                        }}
                      />
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="flex flex-col gap-1">
                      <span className={`text-2xl font-bold ${result.status === 'blacklisted' ? 'text-red-700' : 'text-green-700'}`}>
                        {result.status.toUpperCase()}
                      </span>
                      {result.blacklistReason && (
                        <span className="text-sm text-red-600 font-medium">
                          Reason: {result.blacklistReason}
                        </span>
                      )}
                    </div>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-base flex items-center gap-2 text-muted-foreground">
                      <AlertCircle className="h-5 w-5" />
                      Intelligence Notes
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <p className="text-sm text-muted-foreground leading-relaxed italic">
                      "{result.notes || "No additional intelligence notes for this device profile."}"
                    </p>
                  </CardContent>
                </Card>
              </div>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
