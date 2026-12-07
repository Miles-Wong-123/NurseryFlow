import type { Session } from "@nurseryflow/contracts";
export type { User, Role, Session } from "@nurseryflow/contracts";

let csrfToken = "";
export function setSession(session: Session | null) {
  csrfToken = session?.csrfToken ?? "";
}
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export async function api<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  if (!path.startsWith("/") || path.startsWith("//"))
    throw new Error("无效的接口路径");
  const headers = new Headers(options.headers);
  if (typeof options.body === "string" && !headers.has("content-type"))
    headers.set("content-type", "application/json");
  if (
    csrfToken &&
    options.method &&
    !["GET", "HEAD"].includes(options.method.toUpperCase())
  )
    headers.set("x-csrf-token", csrfToken);
  const response = await fetch("/api/v1" + path, {
    ...options,
    headers,
    credentials: "same-origin",
  });
  const body = await response.text();
  let payload;
  try {
    payload = body ? JSON.parse(body) : null;
  } catch {
    throw new ApiError(response.status, "服务暂时不可用，请稍后重试");
  }
  if (!response.ok) {
    if (response.status === 401 && !path.startsWith("/auth/"))
      window.dispatchEvent(new Event("session-expired"));
    throw new ApiError(
      response.status,
      Array.isArray(payload?.message)
        ? payload.message.join("，")
        : (payload?.message ?? "请求失败"),
    );
  }
  return payload as T;
}
