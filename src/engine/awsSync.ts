import { db } from "@/db/database";
import type { SyncEvent } from "@/types";

function readViteAwsSyncUrl(): string {
  try {
    const raw = import.meta.env?.VITE_AWS_SYNC_URL;
    if (typeof raw !== "string") return "";
    return raw.trim().replace(/\/+$/, "");
  } catch {
    return "";
  }
}

/** Empty string when unset so local/dev never throws. */
export function getAwsSyncUrl(): string {
  return readViteAwsSyncUrl();
}

export function isAwsSyncConfigured(): boolean {
  return getAwsSyncUrl().length > 0;
}

export function isBrowserOnline(): boolean {
  if (typeof navigator === "undefined") return false;
  return navigator.onLine;
}

export async function fetchAwsSyncRecords(): Promise<{ ok: boolean; items: unknown[]; error?: string }> {
  if (!isAwsSyncConfigured()) {
    return { ok: false, items: [], error: "not configured" };
  }
  if (!isBrowserOnline()) {
    return { ok: false, items: [], error: "offline" };
  }
  const base = getAwsSyncUrl();
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), 15000) : null;
  try {
    const res = await fetch(`${base}/incidents`, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: controller?.signal,
    });
    if (!res.ok) {
      return { ok: false, items: [], error: `AWS fetch failed (${res.status})` };
    }
    const data = await res.json();
    let items: unknown[] = [];
    if (Array.isArray(data)) {
      items = data;
    } else if (Array.isArray((data as { items?: unknown })?.items)) {
      items = (data as { items: unknown[] }).items;
    } else if (Array.isArray((data as { events?: unknown })?.events)) {
      items = (data as { events: unknown[] }).events;
    } else if (data && typeof data === "object") {
      items = [data];
    }
    return { ok: true, items };
  } catch {
    return { ok: false, items: [], error: "AWS fetch request failed" };
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

async function markEventsSyncedToAws(ids: string[]): Promise<void> {
  const unique = [...new Set(ids.filter(Boolean))];
  for (const id of unique) {
    const event = await db.syncEvents.get(id);
    if (!event) continue;
    await db.syncEvents.update(id, {
      status: "synced",
      syncedToAws: true,
      deliveredAt: event.deliveredAt ?? Date.now(),
      errorMessage: null,
    });

    if (event.entityKind === "incident") {
      const candidates = [event.entityId, `${event.sourcePeerId}_${event.entityId}`];
      const payloadId = (event.payload as { id?: string } | undefined)?.id;
      if (payloadId) candidates.push(payloadId);
      for (const incidentId of candidates) {
        const incident = await db.incidents.get(incidentId);
        if (incident) {
          await db.incidents.update(incidentId, { syncedToAws: true });
        }
      }
    }
  }
}

export async function flushPendingToAws(pendingEvents?: SyncEvent[]): Promise<{
  attempted: boolean;
  ok: boolean;
  syncedIds: string[];
  error?: string;
}> {
  const pending =
    pendingEvents ??
    (await db.syncEvents.where("status").equals("pending").toArray());

  if (pending.length === 0) {
    return { attempted: false, ok: true, syncedIds: [] };
  }

  if (!isAwsSyncConfigured()) {
    return { attempted: false, ok: true, syncedIds: [] };
  }

  if (!isBrowserOnline()) {
    return { attempted: true, ok: false, syncedIds: [], error: "offline" };
  }

  const base = getAwsSyncUrl();
  // Flatten each pending sync event so the stored record carries the incident
  // fields at the top level (easy to find) while keeping the SyncEvent payload.
  const records = pending.map((evt) => {
    const payload = (evt.payload ?? {}) as Record<string, unknown>;
    return {
      ...payload,
      id: evt.id,
      eventId: evt.id,
      entityId: evt.entityId,
      entityKind: evt.entityKind,
      eventKind: evt.eventKind,
      sourcePeerId: evt.sourcePeerId,
      version: evt.version,
      timestamp: evt.timestamp,
      payload,
    };
  });
  try {
    const res = await fetch(`${base}/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(records),
    });
    if (!res.ok) {
      return {
        attempted: true,
        ok: false,
        syncedIds: [],
        error: `AWS sync failed (${res.status})`,
      };
    }

    let syncedIds: string[] = [];
    try {
      const data = (await res.json()) as { syncedIds?: unknown };
      if (Array.isArray(data.syncedIds)) {
        syncedIds = data.syncedIds.map((id) => String(id));
      }
    } catch {
      syncedIds = pending.map((evt) => evt.id);
    }
    if (syncedIds.length === 0) {
      syncedIds = pending.map((evt) => evt.id);
    }

    await markEventsSyncedToAws(syncedIds);
    return { attempted: true, ok: true, syncedIds };
  } catch {
    return {
      attempted: true,
      ok: false,
      syncedIds: [],
      error: "AWS sync request failed",
    };
  }
}
