import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Link } from "wouter";
import { ArrowLeft, Shield } from "lucide-react";
import { SSOManagement } from "@/components/sso/SSOManagement";

interface User {
  role: string;
}

export default function AdminSsoManagement() {
  const { data: user } = useQuery<User>({
    queryKey: ["/api/auth/user"],
    staleTime: 0,
    retry: false,
  });

  if (!user || user.role !== "owner") {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-red-50 to-orange-50">
        <Card className="max-w-md">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-red-600">
              <Shield className="h-5 w-5" />
              Owner Access Only
            </CardTitle>
            <CardDescription>
              SSO management is restricted to owners.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Link href="/admin">
              <Button variant="outline" className="w-full">
                <ArrowLeft className="h-4 w-4 mr-2" />
                Back to Admin
              </Button>
            </Link>
          </CardContent>
        </Card>
      </div>
    );
  }

  return <SSOManagement />;
}