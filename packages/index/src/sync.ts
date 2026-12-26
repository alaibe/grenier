import {
  folderName,
  fromBase64,
  open,
  RECORD_PARTS,
  SEALED_PARTS,
  seal,
  TEAM_PROTOCOL,
  toBase64,
  VaultError,
} from "@grenier/core";
import type { Change, ChangesAnswer, StoredRecord } from "@grenier/core/team";
import { localDate } from "@grenier/log";
import { type FullRecord, type OutboxEntry, type RecordInput, type Store, toInput } from "@grenier/store";
import type { Embedder } from "./embeddings.ts";
import { newId, type StoreDeps, StoreUseError } from "./records.ts";
import { changedFields, embedding, refusal, write } from "./writes.ts";

export interface TeamClient {
  url: string;
  token: string;
  fetch?: typeof fetch;
}

export class TeamError extends Error {
  override name = "TeamError";
  constructor(
    message: string,
    readonly status: number,
    readonly detail: string,
  ) {
    super(message);
  }
}

export async function teamApi<T>(
  team: TeamClient,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const response = await (team.fetch ?? fetch)(new URL(path, team.url), {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: { authorization: `Bearer ${team.token}`, "content-type": "application/json" },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  }).catch((error: Error) => {
    throw new TeamError(`the team store can't be reached: ${error.message}`, 503, "the team store can't be reached");
  });
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  if (!response.ok) {
    const message = (body as { error?: string } | undefined)?.error ?? `HTTP ${response.status}`;
    throw new TeamError(`the team store answered: ${message}`, response.status, message);
  }
  return body as T;
}

/** A `me` record as it leaves: everything but its id and dates encrypted with the person's own key. */
async function sealRecord(key: string, record: Record<string, unknown>): Promise<Record<string, unknown>> {
  const secret = Object.fromEntries(SEALED_PARTS.map((part) => [part, record[part] ?? null]));
  const sealed = await seal(key, String(record.id), new TextEncoder().encode(JSON.stringify(secret)));
  return {
    ...record,
    type: "Sealed",
    title: "",
    folder: "",
    body: "",
    fields: {},
    anchors: [],
    links: [],
    sealed: toBase64(sealed),
  };
}

async function openRecord(key: string, remote: StoredRecord): Promise<StoredRecord> {
  const plaintext = await open(key, remote.id, fromBase64(remote.sealed as string));
  return { ...remote, ...(JSON.parse(new TextDecoder().decode(plaintext)) as Partial<StoredRecord>), sealed: null };
}

export interface SyncDeps {
  store: Store;
  team: TeamClient;
  embedder: Embedder | null;
  /** The person's own key for the `me` top folder; without it, `me` records stay here. */
  personalKey: string | null;
  now?: () => number;
}

export interface SyncResult {
  pushed: number;
  refused: { recordId: string; reason: string }[];
  pulled: number;
  /** `me` records this machine could not open: its personal key is not the one they were sealed with. */
  unopened: number;
}

/** A change ready for the team store: encrypted in Me, in the clear when it leaves Me. Null while it has to wait. */
export async function teamChange(
  deps: { store: Store; personalKey: string | null },
  change: { changed: readonly string[]; record: Record<string, unknown> },
): Promise<{ changed: string[]; record: Record<string, unknown> } | null> {
  let { record } = change;
  let changed = [...change.changed];
  const everything = () => [...new Set([...changed, ...SEALED_PARTS, "sealed"])];
  const { top } = record;
  // Without its top folder, this could be a `me` record about to leave unencrypted: keep it here.
  if (typeof top !== "string") return null;
  if (top === "me") {
    if (!deps.personalKey) return null;
    return {
      changed: everything(),
      record: await sealRecord(deps.personalKey, record),
    };
  }
  // It left `me`, and the team store only has the encrypted copy: send every part again, in the clear.
  if (changed.includes("top")) {
    record = { ...record, sealed: null };
    changed = everything();
  }
  return { changed, record };
}

async function outgoing(deps: SyncDeps, entries: readonly OutboxEntry[]) {
  const changes: Change[] = [];
  for (const entry of entries) {
    const sent = await teamChange(deps, entry.change as { changed: string[]; record: Record<string, unknown> });
    if (sent) {
      const record = { ...sent.record, id: entry.recordId } as Change["record"];
      changes.push({
        id: entry.id,
        recordId: entry.recordId,
        baseVersion: entry.baseVersion,
        changed: sent.changed,
        record,
      });
    }
  }
  return changes;
}

/** Pushes this machine's changes, then pulls the store's since the last round; offline, it throws and loses nothing. */
export async function syncOnce(deps: SyncDeps): Promise<SyncResult> {
  const { store, team } = deps;
  const result: SyncResult = { pushed: 0, refused: [], pulled: 0, unopened: 0 };

  // An older store would drop what it does not know, or hand out what this Grenier no longer has.
  const me = await teamApi<{ me: string; name: string; role: string; protocol: number }>(team, "/api/me");
  await store.state.set("team_protocol", String(me.protocol));
  if (me.protocol < TEAM_PROTOCOL) {
    throw new TeamError(
      "the team store is older than this Grenier: update it on the app's Team screen, and sync waits until then",
      426,
      "the team store is older than this Grenier",
    );
  }
  // The role too: an admin can change it at any time, and what this machine may write follows it.
  await store.state.set("team_me_top", me.me);
  await store.state.set("team_member", me.name);
  await store.state.set("team_role", me.role);

  for (;;) {
    // Without the personal key, `me` changes wait here; they must not hold back the others.
    const entries = await store.outbox.pending(200, !deps.personalKey);
    const changes = await outgoing(deps, entries);
    if (changes.length === 0) break;
    const answer = await teamApi<ChangesAnswer>(team, "/api/changes", { body: { changes } });
    for (const applied of answer.applied) {
      const local = await store.records.get(applied.recordId);
      if (local && local.version < applied.version) await store.records.setVersion(applied.recordId, applied.version);
    }
    // Drop what the team store refuses: this machine already checked the same rules before each write.
    await store.outbox.remove([...answer.applied, ...answer.refused].map((change) => change.id));
    for (const refused of answer.refused) {
      const entry = entries.find((candidate) => candidate.id === refused.id);
      result.refused.push({ recordId: entry?.recordId ?? refused.id, reason: refused.reason });
    }
    result.pushed += answer.applied.length;
    if (answer.applied.length + answer.refused.length === 0) break;
  }

  let cursor = Number((await store.state.get("team_cursor")) ?? 0);
  const waiting = new Set((await store.outbox.list()).map((entry) => entry.recordId));
  // Keep the ids of Me pages this machine can't open, as the cursor moves past them: Settings shows them until it can.
  const unopened = new Set(await unopenedIds(store));
  for (;;) {
    const page = await teamApi<{
      records: StoredRecord[];
      next: number;
      version: number;
    }>(team, `/api/changes?after=${cursor}&limit=500`);
    for (let remote of page.records) {
      if (waiting.has(remote.id)) continue;
      if (remote.top === me.me) {
        const opened = deps.personalKey
          ? await openRecord(deps.personalKey, remote).catch((error: Error) => {
              if (error instanceof VaultError) return null;
              throw error;
            })
          : null;
        if (!opened) {
          result.unopened += 1;
          if (remote.retiredAt === null) unopened.add(remote.id);
          else unopened.delete(remote.id);
          continue;
        }
        unopened.delete(remote.id);
        remote = { ...opened, top: "me" };
      }
      const { sealed: _sealed, ...record } = remote;
      const before = await store.records.get(record.id);
      const same = before && before.title === record.title && before.body === record.body;
      await store.records.put(record, same ? undefined : await embedding(deps.embedder, record));
      await store.history.add({
        recordId: record.id,
        version: record.version,
        author: record.author,
        device: record.device,
        ts: record.updatedAt,
        snapshot: { ...record },
      });
      result.pulled += 1;
    }
    cursor = page.next;
    await store.state.set("team_unopened", JSON.stringify([...unopened]));
    await store.state.set("team_cursor", String(cursor));
    if (page.records.length === 0 || cursor >= page.version) break;
  }

  await pushUsage(deps);
  await store.state.set("last_sync", String((deps.now ?? Date.now)()));
  return result;
}

async function unopenedIds(store: Store): Promise<string[]> {
  return JSON.parse((await store.state.get("team_unopened")) ?? "[]") as string[];
}

/** How many of the person's Me pages this machine cannot open: they were sealed with another personal key. */
export async function unopenedCount(store: Store): Promise<number> {
  return (await unopenedIds(store)).length;
}

/**
 * After the personal key changed: sends Me again, encrypted with it, and pulls from the start for the pages skipped.
 */
export async function rekeyed(store: Store): Promise<void> {
  const now = Date.now();
  const waiting = new Set((await store.outbox.list()).map((entry) => entry.recordId));
  for (const record of await store.records.list({ tops: ["me"], retired: true, limit: 1_000_000 })) {
    if (waiting.has(record.id)) continue;
    const rest = toInput(record);
    await store.outbox.add({
      id: newId(),
      recordId: record.id,
      change: { changed: [...RECORD_PARTS], record: rest },
      baseVersion: record.version,
      createdAt: now,
    });
  }
  await store.state.set("team_cursor", "0");
  await store.state.set("team_unopened", "[]");
}

interface UsageTotal {
  day: string;
  repo: string;
  requests: number;
  inputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  cost: number;
  routineMinutes: number;
}

/** This machine's usage by day and repository folder, as totals the team store replaces. */
async function pushUsage(deps: SyncDeps): Promise<void> {
  const since = (deps.now ?? Date.now)() - 35 * 86_400_000;
  const rows = await deps.store.usage.list({ since });
  const runs = await deps.store.runs.list({ since, limit: 10_000 });
  const totals = new Map<string, UsageTotal>();
  const totalFor = (ts: number, repo: string): UsageTotal => {
    const day = localDate(ts);
    const key = `${day}\u0000${repo}`;
    const total = totals.get(key) ?? {
      day,
      repo,
      requests: 0,
      inputTokens: 0,
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0,
      cost: 0,
      routineMinutes: 0,
    };
    totals.set(key, total);
    return total;
  };
  for (const row of rows) {
    const folder = row.repoRoot ?? row.cwd;
    const total = totalFor(row.ts, folder ? folderName(folder) : "");
    total.requests += 1;
    total.inputTokens += row.inputTokens ?? 0;
    total.cacheWriteTokens += row.cacheWriteTokens ?? 0;
    total.cacheReadTokens += row.cacheReadTokens ?? 0;
    total.outputTokens += row.outputTokens ?? 0;
    total.cost += row.cost ?? 0;
  }
  for (const run of runs) {
    if (run.endedAt) totalFor(run.startedAt, "").routineMinutes += (run.endedAt - run.startedAt) / 60_000;
  }
  if (totals.size === 0) return;
  await teamApi(deps.team, "/api/usage", { method: "PUT", body: { rows: [...totals.values()] } });
}

/**
 * A person's save from the editor. A Team page goes straight to the team store, which reports a conflict when a field
 * changed since `baseVersion`. Anything else waits here, as does a Team page when offline or the store is outdated.
 */
export async function save(
  deps: StoreDeps & { team: TeamClient | null; personalKey: string | null },
  record: RecordInput,
  before: FullRecord | undefined,
  baseVersion: number,
): Promise<{ saved: string; waiting: boolean } | { conflict: StoredRecord }> {
  const why = await refusal(deps.store, record, before);
  if (why) throw new StoreUseError(`the record is refused: ${why}`);
  const current = Number((await deps.store.state.get("team_protocol")) ?? 0) >= TEAM_PROTOCOL;
  if (deps.team && current && record.top === "team") {
    const sent = await teamChange(deps, { changed: changedFields(before, record), record: { ...record } });
    try {
      const answer = await teamApi<ChangesAnswer>(deps.team, "/api/changes", {
        body: { changes: [{ id: newId(), recordId: record.id, baseVersion, ...sent, check: true }] },
      });
      if (answer.conflicts[0]) return { conflict: answer.conflicts[0].current };
      if (answer.refused[0]) throw new StoreUseError(`the team store refused it: ${answer.refused[0].reason}`);
      const version = answer.applied[0]?.version ?? record.version;
      await deps.store.records.put({ ...record, version }, await embedding(deps.embedder, record));
      return { saved: record.id, waiting: false };
    } catch (error) {
      if (error instanceof StoreUseError) throw error;
      if (error instanceof TeamError && error.status < 500) throw new StoreUseError(error.detail);
    }
  }
  await write(deps, record, before);
  return { saved: record.id, waiting: true };
}
