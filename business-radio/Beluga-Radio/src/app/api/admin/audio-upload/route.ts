import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createR2UploadUrl, deleteR2Audio, isAudioUploadAllowed, normalizedAudioContentType } from "@/lib/r2/server";

export const runtime = "nodejs";

async function getPlatformAdmin(request: NextRequest) {
  if (request.headers.get("origin") !== request.nextUrl.origin) return { error: NextResponse.json({ error: "Request origin is not allowed." }, { status: 403 }) };
  const supabase = await createSupabaseServerClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return { error: NextResponse.json({ error: "Sign in again to upload audio." }, { status: 401 }) };
  const { data: profile, error: profileError } = await supabase.from("profiles").select("platform_role").eq("id", user.id).maybeSingle();
  if (profileError) return { error: NextResponse.json({ error: "Your account permissions could not be checked." }, { status: 500 }) };
  if (profile?.platform_role !== "super_admin") return { error: NextResponse.json({ error: "Only platform administrators can upload central audio." }, { status: 403 }) };
  return { user };
}

export async function POST(request: NextRequest) {
  const auth = await getPlatformAdmin(request);
  if (auth.error) return auth.error;
  try {
    const body = await request.json() as { fileName?: unknown; contentType?: unknown; size?: unknown };
    const fileName = typeof body.fileName === "string" ? body.fileName.trim() : "";
    const contentType = typeof body.contentType === "string" ? body.contentType.trim() : "";
    const size = typeof body.size === "number" ? body.size : Number.NaN;
    if (!fileName || fileName.length > 240 || !isAudioUploadAllowed(fileName, contentType, size)) {
      return NextResponse.json({ error: "Choose a valid audio file up to 100 MB." }, { status: 400 });
    }
    const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
    const storageKey = `audio/${auth.user.id}/${randomUUID()}-${safeName}`;
    const normalizedType = normalizedAudioContentType(contentType);
    const uploadUrl = await createR2UploadUrl(storageKey, normalizedType);
    return NextResponse.json({ uploadUrl, storageKey, contentType: normalizedType, expiresIn: 600 }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "An upload link could not be created." }, { status: 503 });
  }
}

export async function DELETE(request: NextRequest) {
  const auth = await getPlatformAdmin(request);
  if (auth.error) return auth.error;
  try {
    const body = await request.json() as { storageKey?: unknown };
    const storageKey = typeof body.storageKey === "string" ? body.storageKey : "";
    if (!storageKey.startsWith("audio/") || storageKey.includes("..") || storageKey.length > 500) {
      return NextResponse.json({ error: "Invalid audio object key." }, { status: 400 });
    }
    await deleteR2Audio(storageKey);
    return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "The uploaded file could not be removed." }, { status: 503 });
  }
}
