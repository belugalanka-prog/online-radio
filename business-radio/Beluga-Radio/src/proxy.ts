import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

function preserveAuthState(destination: NextResponse, source: NextResponse) {
  source.cookies.getAll().forEach(cookie => destination.cookies.set(cookie));
  for (const name of ["cache-control", "expires", "pragma", "content-security-policy", "x-content-type-options", "referrer-policy", "permissions-policy", "strict-transport-security", "x-frame-options"]) {
    const value = source.headers.get(name);
    if (value) destination.headers.set(name, value);
  }
  return destination;
}

export async function proxy(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  let supabaseOrigin = "";
  let supabaseSocket = "";
  try {
    const parsedUrl = new URL(supabaseUrl || "");
    supabaseOrigin = parsedUrl.origin;
    supabaseSocket = `${parsedUrl.protocol === "https:" ? "wss:" : "ws:"}//${parsedUrl.host}`;
  } catch { /* CSP only permits the configured Supabase origin when one is set. */ }
  const policy = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
    "style-src 'self' 'unsafe-inline'",
    `connect-src 'self' ${supabaseOrigin} ${supabaseSocket} https://*.r2.cloudflarestorage.com`,
    `img-src 'self' data: blob: ${supabaseOrigin}`,
    `media-src 'self' blob: ${supabaseOrigin} https://*.r2.cloudflarestorage.com`,
    "font-src 'self' data:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(process.env.NODE_ENV === "production" ? ["upgrade-insecure-requests"] : []),
  ].filter(Boolean).join("; ");
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("Content-Security-Policy", policy);
  requestHeaders.set("x-nonce", nonce);
  const nextRequest = { request: { headers: requestHeaders } };
  const addSecurityHeaders = (response: NextResponse) => {
    response.headers.set("Content-Security-Policy", policy);
    response.headers.set("X-Content-Type-Options", "nosniff");
    response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
    response.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    response.headers.set("X-Frame-Options", "DENY");
    if (request.nextUrl.protocol === "https:") response.headers.set("Strict-Transport-Security", "max-age=63072000");
    return response;
  };
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return addSecurityHeaders(NextResponse.next(nextRequest));

  let response = NextResponse.next(nextRequest);
  const supabase = createServerClient(url, key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(values, headers) {
        values.forEach(({ name, value }) => request.cookies.set(name, value));
        requestHeaders.set("cookie", request.cookies.toString());
        response = NextResponse.next(nextRequest);
        values.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        Object.entries(headers ?? {}).forEach(([name, value]) => response.headers.set(name, value));
      },
    },
  });
  const { data: claimsData } = await supabase.auth.getClaims();
  const claims = claimsData?.claims;
  const authenticated = Boolean(claims?.sub);
  const path = request.nextUrl.pathname;
  const isWorkspacePath = path === "/admin" || path.startsWith("/admin/") || path === "/business" || path.startsWith("/business/");
  const isLoginPath = path === "/login";
  if (!isWorkspacePath && !isLoginPath) return addSecurityHeaders(response);
  if (!authenticated && path !== "/login") {
    const destination = request.nextUrl.clone();
    destination.pathname = "/login";
    destination.searchParams.set("next", path);
    return addSecurityHeaders(preserveAuthState(NextResponse.redirect(destination), response));
  }
  if (authenticated && path === "/login") {
    const destination = request.nextUrl.clone();
    destination.pathname = "/admin";
    destination.search = "";
    return addSecurityHeaders(preserveAuthState(NextResponse.redirect(destination), response));
  }
  return addSecurityHeaders(response);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
