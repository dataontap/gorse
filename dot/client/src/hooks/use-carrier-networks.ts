import { useQuery } from "@tanstack/react-query";

export interface CountryCarrier {
  id: string;
  country: string;
  name: string;
  isActive: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * Loads the admin-configurable carrier catalog and returns it grouped by
 * country as a `Record<string, string[]>`, preserving the legacy
 * `CARRIER_NETWORKS` shape consumed by the plan wizard. Only active carriers
 * are included. The raw list is also returned for callers that need it.
 */
export function useCarrierNetworks() {
  const { data, isLoading } = useQuery<CountryCarrier[]>({
    queryKey: ["/api/admin/country-carriers"],
  });

  const carriersByCountry: Record<string, string[]> = {};
  for (const carrier of data ?? []) {
    if (!carrier.isActive) continue;
    (carriersByCountry[carrier.country] ??= []).push(carrier.name);
  }

  return { carriersByCountry, carriers: data ?? [], isLoading };
}
