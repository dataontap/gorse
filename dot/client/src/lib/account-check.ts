// A missed check is not evidence that access was refused. Only an explicit
// response from the admission service can establish that distinction.
export class AccountCheckError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
  get denied() {
    return !!this.code.trim() && [400, 403, 404, 409, 410, 422].includes(this.status);
  }
}

export async function readAccountResponse(response: Response) {
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new AccountCheckError(
      response.status,
      typeof body?.code === "string" ? body.code : "",
      typeof body?.message === "string" ? body.message : "Account verification failed.",
    );
  }
  if (!body || typeof body.id !== "string" || !body.id || typeof body.role !== "string" || !body.role) {
    throw new Error("Incomplete account response");
  }
  return body;
}

export async function checkAccount(signal: AbortSignal) {
  const response = await fetch("/api/auth/user", {
    credentials: "include",
    signal: AbortSignal.any?.([signal, AbortSignal.timeout(15000)]) ?? signal,
  });
  if (response.status === 204) return null;
  return readAccountResponse(response);
}
