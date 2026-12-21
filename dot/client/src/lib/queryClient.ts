import { checkAccount } from "./account-check";
import { QueryClient, QueryFunction } from "@tanstack/react-query";

async function throwIfResNotOk(res: Response) {
  if (!res.ok) {
    const text = (await res.text()) || res.statusText;
    let message = text;
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === "object") {
        // Server handlers in this codebase use either { message } or { error }
        // for human-readable failure reasons; surface whichever is present so
        // mutation/onError handlers can show the real reason to the user.
        if (typeof parsed.message === "string") {
          message = parsed.message;
        } else if (typeof parsed.error === "string") {
          message = parsed.error;
        }
      }
    } catch {
      // not JSON, use raw text
    }
    throw new Error(message);
  }
}

export async function apiRequest(
  method: string,
  url: string,
  data?: unknown | undefined,
  options?: { headers?: Record<string, string>; signal?: AbortSignal },
): Promise<Response> {
  // A "User" preview is the signed-in person on their OWN account, so their
  // own-account actions work as normal. Other changes stay blocked in preview.
  const portal = queryClient.getQueryData<{ preview?: boolean }>(["/api/portal/context"]);
  let previewSession = false;
  try { previewSession = sessionStorage.getItem("portal-preview-active") === "true"; } catch { /* Browser storage may be disabled. */ }
  const path = url.split("?")[0];
  const ownAccount = /^\/api\/(?:v1\/me|me|user360\/me|v1\/user360\/me|notifications)(?:\/|$)/.test(path)
    || ["/api/portal/preview", "/api/portal/checkout", "/api/auth/role-view", "/api/auth/logout"].includes(path);
  if ((portal?.preview ?? previewSession) && !["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase()) && !ownAccount) {
    throw new Error("This action isn't available while previewing. Exit preview to continue.");
  }
  const res = await fetch(url, {
    method,
    headers: { ...(data ? { "Content-Type": "application/json" } : {}), ...options?.headers },
    signal: options?.signal,
    body: data ? JSON.stringify(data) : undefined,
    credentials: "include",
  });

  await throwIfResNotOk(res);
  return res;
}

type UnauthorizedBehavior = "returnNull" | "throw";
export const getQueryFn: <T>(options: {
  on401: UnauthorizedBehavior;
}) => QueryFunction<T> =
  ({ on401: unauthorizedBehavior }) =>
  async ({ queryKey, signal }) => {
    if (queryKey.length === 1 && queryKey[0] === "/api/auth/user") return checkAccount(signal);
    const res = await fetch(queryKey.join("/") as string, {
      credentials: "include",
      signal,
    });

    if (unauthorizedBehavior === "returnNull" && (res.status === 401 || res.status === 204)) {
      return null;
    }

    await throwIfResNotOk(res);
    return await res.json();
  };

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      queryFn: getQueryFn({ on401: "throw" }),
      refetchInterval: false,
      refetchOnWindowFocus: false,
      staleTime: Infinity,
      retry: false,
    },
    mutations: {
      retry: false,
    },
  },
});
