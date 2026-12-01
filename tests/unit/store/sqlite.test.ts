import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Migration, migrations, StoreError, schema } from "@grenier/store";
import { openSqliteStore } from "@grenier/store/sqlite";
import Database from "better-sqlite3";
import { eq, is, sql } from "drizzle-orm";
import { type BetterSQLite3Database, drizzle } from "drizzle-orm/better-sqlite3";
import { getTableConfig, SQLiteTable } from "drizzle-orm/sqlite-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const LATEST = migrations.at(-1)?.version ?? 0;

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "grenier-store-"));
  file = join(dir, "grenier.db");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const version = () =>
  inspect((db) => (db.prepare("SELECT max(version) AS v FROM schema_migrations").get() as { v: number }).v);

function inspect<T>(read: (db: Database.Database) => T): T {
  const db = new Database(file, { readonly: true });
  try {
    return read(db);
  } finally {
    db.close();
  }
}

function tableNames(): string[] {
  return inspect((db) =>
    (db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map(
      (row) => row.name,
    ),
  );
}

describe("openSqliteStore", () => {
  it("creates a new database at the latest schema version", async () => {
    const store = openSqliteStore(file);
    expect(version()).toBe(LATEST);
    await store.close();

    expect(tableNames()).toEqual(
      expect.arrayContaining([
        "anchors",
        "approvals",
        "clients",
        "events",
        "history",
        "links",
        "outbox",
        "records",
        "records_fts",
        "runs",
        "schema_migrations",
        "repos",
        "sessions",
        "usage",
      ]),
    );
  });

  it("makes the database file readable by this user only", async () => {
    await openSqliteStore(file).close();
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("applies each migration once across reopenings", async () => {
    await openSqliteStore(file).close();
    const store = openSqliteStore(file);
    expect(version()).toBe(LATEST);
    await store.close();
    expect(inspect((db) => db.prepare("SELECT count(*) AS n FROM schema_migrations").get())).toEqual({
      n: migrations.length,
    });
  });

  it("applies only the migrations a database is missing", async () => {
    const first: Migration = { version: 1, name: "0001_a", sql: "CREATE TABLE a (x INTEGER) STRICT;" };
    const second: Migration = { version: 2, name: "0002_b", sql: "CREATE TABLE b (y INTEGER) STRICT;" };
    await openSqliteStore(file, { migrations: [first] }).close();

    const store = openSqliteStore(file, { migrations: [first, second] });
    expect(version()).toBe(2);
    await store.close();
    expect(tableNames()).toEqual(["a", "b", "schema_migrations"]);
  });

  it("keeps each record in its top folder when spaces became top folders, and the changes waiting to leave", async () => {
    await openSqliteStore(file, { migrations: migrations.filter((migration) => migration.version <= 4) }).close();
    const old = new Database(file);
    const space = old.prepare("INSERT INTO spaces (id, name, kind, repo_id, root) VALUES (?, ?, ?, ?, ?)");
    space.run("me", "me", "me", null, null);
    space.run("team", "team", "team", null, null);
    space.run("repo:abc", "app", "repo", "abc", "/work/app");
    const record = old.prepare(
      "INSERT INTO records (id, space, type, title, folder, author, created_at, updated_at) VALUES (?, ?, 'Doc', ?, ?, 'ada', 1, 1)",
    );
    record.run("m1", "me", "Dentist", "Health");
    record.run("t1", "team", "Runbook", "Ops");
    record.run("r1", "repo:abc", "Routing", "");
    old
      .prepare(
        "INSERT INTO outbox (id, seq, record_id, change, base_version, created_at) VALUES ('o1', 1, 'm1', ?, 0, 1)",
      )
      .run(JSON.stringify({ changed: ["space", "title"], record: { id: "m1", space: "me", title: "Dentist" } }));
    old.close();

    const store = openSqliteStore(file);
    expect(version()).toBe(LATEST);
    for (const [id, top, folder] of [
      ["m1", "me", "Health"],
      ["t1", "team", "Ops"],
    ]) {
      expect(await store.records.get(id as string)).toMatchObject({ top, folder });
    }
    expect(await store.records.get("r1")).toBeUndefined();
    expect(await store.repos.get("abc")).toEqual({ id: "abc", name: "app", root: "/work/app" });
    const [waiting] = await store.outbox.list();
    expect(waiting?.change).toEqual({ changed: ["top", "title"], record: { id: "m1", top: "me", title: "Dentist" } });
    await store.close();
  });

  it("leaves nothing pointing at the repository memories and suggestions its migrations drop", async () => {
    await openSqliteStore(file, { migrations: migrations.filter((migration) => migration.version <= 8) }).close();
    const old = new Database(file);
    old
      .prepare(
        "INSERT INTO tops (id, name, kind, repo_id, root) VALUES ('repo:abc', 'app', 'repo', 'abc', '/work/app')",
      )
      .run();
    const record = old.prepare(
      "INSERT INTO records (id, top, type, title, author, created_at, updated_at) VALUES (?, ?, ?, ?, 'ada', 1, 1)",
    );
    record.run("r1", "repo:abc", "Memory", "Routing");
    record.run("s1", "me", "Suggestion", "Try this");
    record.run("m1", "me", "Memory", "Dentist");
    for (const id of ["r1", "s1", "m1"]) {
      old.prepare("INSERT INTO anchors (record_id, kind, ref, version) VALUES (?, 'file', 'a.ts', 'v1')").run(id);
      old.prepare("INSERT INTO links (record_id, kind, ref) VALUES (?, 'record', 'x')").run(id);
      old.prepare("INSERT INTO record_embeddings (record_id, model, vector) VALUES (?, 'm', x'00000000')").run(id);
      old
        .prepare(
          "INSERT INTO outbox (id, seq, record_id, change, base_version, created_at) VALUES (?, 1, ?, '{}', 0, 1)",
        )
        .run(`o-${id}`, id);
    }
    old.close();

    await openSqliteStore(file).close();
    expect(version()).toBe(LATEST);
    for (const table of ["anchors", "links", "record_embeddings", "outbox"]) {
      expect(inspect((db) => db.prepare(`SELECT record_id FROM ${table}`).all())).toEqual([{ record_id: "m1" }]);
    }
  });

  it("applies nothing when a migration fails", () => {
    const good: Migration = { version: 1, name: "0001_a", sql: "CREATE TABLE a (x INTEGER) STRICT;" };
    const bad: Migration = { version: 2, name: "0002_bad", sql: "CREATE TABLE oops (" };
    expect(() => openSqliteStore(file, { migrations: [good, bad] })).toThrow();
    expect(tableNames()).toEqual(["schema_migrations"]);
  });

  it("keeps the rows that point at a table its migration rebuilds, and checks them after", async () => {
    const tables: Migration = {
      version: 1,
      name: "0001_tables",
      sql: `CREATE TABLE parent (id TEXT PRIMARY KEY) STRICT;
        CREATE TABLE child (parent_id TEXT NOT NULL REFERENCES parent(id) ON DELETE CASCADE) STRICT;
        INSERT INTO parent VALUES ('p1'); INSERT INTO child VALUES ('p1');`,
    };
    const rebuild: Migration = {
      version: 2,
      name: "0002_rebuild",
      sql: `CREATE TABLE parent_new (id TEXT PRIMARY KEY, name TEXT) STRICT;
        INSERT INTO parent_new (id) SELECT id FROM parent; DROP TABLE parent;
        ALTER TABLE parent_new RENAME TO parent;`,
    };
    await openSqliteStore(file, { migrations: [tables] }).close();
    await openSqliteStore(file, { migrations: [tables, rebuild] }).close();
    expect(inspect((db) => db.prepare("SELECT parent_id FROM child").all())).toEqual([{ parent_id: "p1" }]);

    const orphan: Migration = { version: 3, name: "0003_orphan", sql: "INSERT INTO child VALUES ('gone');" };
    expect(() => openSqliteStore(file, { migrations: [tables, rebuild, orphan] })).toThrow(
      "rows of child point at rows that do not exist",
    );
    expect(version()).toBe(2);
  });

  it("refuses a database written by a newer build", async () => {
    await openSqliteStore(file).close();
    const older = migrations.slice(0, -1);
    expect(() => openSqliteStore(file, { migrations: older })).toThrow(StoreError);
    expect(() => openSqliteStore(file, { migrations: older })).toThrow(
      `has schema version ${LATEST}, newer than this build of grenier knows (${LATEST - 1})`,
    );
  });
});

describe("the schema", () => {
  function withDb(test: (db: BetterSQLite3Database<typeof schema>, sqlite: Database.Database) => void): void {
    const sqlite = new Database(file);
    sqlite.pragma("foreign_keys = ON");
    try {
      test(drizzle(sqlite, { schema }), sqlite);
    } finally {
      sqlite.close();
    }
  }

  function addRecord(db: BetterSQLite3Database<typeof schema>, id: string, title: string): void {
    db.insert(schema.records)
      .values({ id, top: "team", type: "Doc", title, body: "a body", author: "ada", createdAt: 0, updatedAt: 0 })
      .run();
  }

  function search(db: BetterSQLite3Database<typeof schema>, query: string): string[] {
    return db
      .all<{ id: string }>(
        sql`SELECT records.id FROM records_fts JOIN records ON records.seq = records_fts.rowid WHERE records_fts MATCH ${query}`,
      )
      .map((row) => row.id);
  }

  it("matches schema.ts, column by column, once migrated", async () => {
    await openSqliteStore(file).close();
    withDb((_, sqlite) => {
      const tables = Object.values(schema).filter((value) => is(value, SQLiteTable));
      expect(tables.length).toBeGreaterThan(0);
      for (const table of tables) {
        const config = getTableConfig(table);
        const columns = sqlite.pragma(`table_info(${config.name})`) as {
          name: string;
          type: string;
          notnull: number;
          pk: number;
        }[];
        const actual = columns.map((column) => ({
          name: column.name,
          type: column.type.toLowerCase(),
          notNull: column.notnull === 1 || column.pk > 0,
        }));
        const expected = config.columns.map((column) => ({
          name: column.name,
          type: column.getSQLType().toLowerCase(),
          notNull: column.notNull || column.primary,
        }));
        expect(actual, config.name).toEqual(expect.arrayContaining(expected));
        expect(actual, config.name).toHaveLength(expected.length);
      }
    });
  });

  it("keeps the full-text index in step with the records", async () => {
    await openSqliteStore(file).close();
    withDb((db, sqlite) => {
      addRecord(db, "a1", "How does the proxy stream responses?");
      addRecord(db, "a2", "Where are routines dispatched?");
      expect(search(db, "proxy")).toEqual(["a1"]);

      db.update(schema.records).set({ title: "How is the store keyed?" }).where(eq(schema.records.id, "a1")).run();
      expect(search(db, "proxy")).toEqual([]);
      expect(search(db, "store")).toEqual(["a1"]);

      db.update(schema.records)
        .set({ hits: sql`${schema.records.hits} + 1` })
        .where(eq(schema.records.id, "a2"))
        .run();
      expect(search(db, "routines")).toEqual(["a2"]);

      db.delete(schema.records).where(eq(schema.records.id, "a2")).run();
      expect(search(db, "routines")).toEqual([]);
      expect(() => sqlite.exec("INSERT INTO records_fts (records_fts) VALUES ('integrity-check')")).not.toThrow();
    });
  });

  it("removes a record's anchors and links with the record", async () => {
    await openSqliteStore(file).close();
    withDb((db) => {
      addRecord(db, "a1", "question");
      db.insert(schema.anchors)
        .values({ recordId: "a1", kind: "git", repoId: "r", ref: "src/x.ts", version: "abc" })
        .run();
      db.insert(schema.links).values({ recordId: "a1", kind: "repo", ref: "r" }).run();
      db.delete(schema.records).where(eq(schema.records.id, "a1")).run();
      expect(db.select().from(schema.anchors).all()).toEqual([]);
      expect(db.select().from(schema.links).all()).toEqual([]);
    });
  });

  it("refuses an anchor for a record that does not exist", async () => {
    await openSqliteStore(file).close();
    withDb((db) => {
      expect(() =>
        db
          .insert(schema.anchors)
          .values({ recordId: "nope", kind: "git", repoId: "r", ref: "x", version: "abc" })
          .run(),
      ).toThrow(/FOREIGN KEY constraint failed/);
    });
  });
});
