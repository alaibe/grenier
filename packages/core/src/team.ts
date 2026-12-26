import type { Anchor, Link } from "./api.ts";

/** The version of the protocol between a machine and the team store, checked before a sync. */
export const TEAM_PROTOCOL = 9;

/** The parts of a record a change carries, which the team store applies over what it has. */
export const RECORD_PARTS = [
  "top",
  "type",
  "title",
  "folder",
  "body",
  "fields",
  "retiredAt",
  "anchors",
  "links",
] as const;

/** The parts of a `me` record that are encrypted: all but its top folder and when it was retired. */
export const SEALED_PARTS = ["type", "title", "folder", "body", "fields", "anchors", "links"] as const;

/** Every page is in Me, which is private and encrypted, or in Team. */
export const TOPS = ["me", "team"] as const;

/** The name people and agents see for a top folder. A person's Me is "me" here and "me:<member>" in the team store. */
export const topName = (top: string): "Me" | "Team" => (top === "team" ? "Team" : "Me");

/** The link an admin sends a new machine: the team store's host, the invite and its secret. */
export const inviteLink = (url: string, invite: string, secret: string) =>
  `grenier://join/${new URL(url).host}/${invite}/${secret}`;

/** A record as the team store keeps and sends it. In a `me` top folder, `sealed` holds it encrypted and the rest is empty. */
export interface StoredRecord {
  id: string;
  top: string;
  type: string;
  title: string;
  folder: string;
  body: string;
  fields: Record<string, unknown>;
  author: string;
  device: string | null;
  sessionId: string | null;
  createdAt: number;
  updatedAt: number;
  retiredAt: number | null;
  version: number;
  anchors: Anchor[];
  links: Link[];
  sealed: string | null;
}

/** A member's own top folder in the team store. */
export const meTop = (memberId: string) => `me:${memberId}`;

/** One change a machine sends the team store: the parts it touched, over the version it started from. */
export interface Change {
  id: string;
  recordId: string;
  baseVersion: number;
  changed: string[];
  record: Partial<StoredRecord> & { id: string };
  /** Refuse instead of overwriting a field someone else changed since `baseVersion`: the editor's save. */
  check?: boolean;
}

/** The team store's answer to a batch of changes. */
export interface ChangesAnswer {
  applied: { id: string; recordId: string; version: number }[];
  refused: { id: string; reason: string }[];
  conflicts: { id: string; current: StoredRecord }[];
}
