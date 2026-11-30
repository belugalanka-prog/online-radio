export function normalizedClientAudioMime(contentType: string) {
  const value = contentType.toLowerCase().split(";")[0].trim();
  return value.startsWith("audio/") ? value : "audio/mpeg";
}

export async function uploadAudioToR2(file: Blob, fileName: string, contentType = file.type || "audio/mpeg") {
  const response = await fetch("/api/admin/audio-upload", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fileName, contentType, size: file.size }),
  });
  const payload = await response.json().catch(() => ({})) as { uploadUrl?: string; storageKey?: string; contentType?: string; error?: string };
  if (!response.ok || !payload.uploadUrl || !payload.storageKey || !payload.contentType) {
    throw new Error(payload.error || "Could not prepare the Cloudflare upload.");
  }
  let uploadResponse: Response;
  try {
    uploadResponse = await fetch(payload.uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": payload.contentType },
      body: file,
    });
  } catch {
    throw new Error("Could not reach Cloudflare R2. Check the bucket CORS policy allows this site's origin and the PUT method.");
  }
  if (!uploadResponse.ok) {
    if (uploadResponse.type === "opaque") throw new Error("Cloudflare rejected the upload. Check the R2 bucket CORS settings and the upload URL expiration.");
    throw new Error(`Cloudflare R2 upload failed (${uploadResponse.status}). Check the bucket CORS settings and try again.`);
  }
  return payload.storageKey;
}

export async function deleteAudioFromR2(storageKey: string) {
  const response = await fetch("/api/admin/audio-upload", {
    method: "DELETE",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ storageKey }),
  });
  if (!response.ok) throw new Error("The uploaded R2 file could not be cleaned up.");
}
