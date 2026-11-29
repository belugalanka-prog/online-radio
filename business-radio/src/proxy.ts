import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

function preserveAuthState(destination: NextResponse, source: NextResponse) {
  source.cookies.getAll().forEach(cookie => destination.cookies.set(cookie));
  for (const name of ["cache-control", "expires", "pragma"]) {
    const value = source.headers.get(name);
    if (value) destination.headers.set(name, value);
  }
  return destination;
}

export async function proxy(request: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return NextResponse.next();

  let response = NextResponse.next({ request });
  const supabase = createServerClient(url, key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(values, headers) {
        values.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        values.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
        Object.entries(headers ?? {}).forEach(([name, value]) => response.headers.set(name, value));
      },
    },
  });
  const { data: claimsData } = await supabase.auth.getClaims();
  const claims = claimsData?.claims;
  const authenticated = Boolean(claims?.sub);
  const path = request.nextUrl.pathname;
  if (!authenticated && path !== "/login") {
    const destination = request.nextUrl.clone();
    destination.pathname = "/login";
    destination.searchParams.set("next", path);
    return preserveAuthState(NextResponse.redirect(destination), response);
  }
  if (authenticated && path === "/login") {
    const destination = request.nextUrl.clone();
    destination.pathname = "/admin";
    destination.search = "";
    return preserveAuthState(NextResponse.redirect(destination), response);
  }
  return response;
}

export const config = {
  matcher: ["/admin/:path*", "/business/:path*", "/login"],
};
