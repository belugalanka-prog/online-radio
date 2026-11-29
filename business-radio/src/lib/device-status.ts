export const DEFAULT_DEVICE_HEARTBEAT_SECONDS = 60;

export function normalizeHeartbeatSeconds(value: unknown) {
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0
    ? Math.min(600, Math.max(15, Math.floor(seconds)))
    : DEFAULT_DEVICE_HEARTBEAT_SECONDS;
}

export function isHeartbeatRecent(lastHeartbeatAt: string | null, now = Date.now(), intervalSeconds = DEFAULT_DEVICE_HEARTBEAT_SECONDS) {
  if (!lastHeartbeatAt) return false;
  const heartbeat = Date.parse(lastHeartbeatAt);
  const age = now - heartbeat;
  return Number.isFinite(heartbeat) && age >= 0 && age <= normalizeHeartbeatSeconds(intervalSeconds) * 2000;
}
