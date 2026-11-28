import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { PGlite } from "@electric-sql/pglite";
import { citext } from "@electric-sql/pglite/contrib/citext";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { runMigrations } from "../src/migrator.js";

test("Portainer adopts only a complete legacy migration history and preserves edited data", async () => {
  const postgresDirectory = new URL("../../../infra/postgres/", import.meta.url);
  const migrationsDirectory = new URL("migrations/", postgresDirectory);
  const read = url => fs.readFileSync(url, "utf8");
  const adoption = read(new URL("adopt-migration-ledger.sql", postgresDirectory));
  const historicalNames = fs.readdirSync(migrationsDirectory).filter(name => /^\d{3}-.*\.sql$/.test(name)
    && Number(name.slice(0, 3)) <= 41).sort();
  const db = new PGlite({ extensions: { citext, pgcrypto } });
  try {
    await db.exec(read(new URL("init.sql", postgresDirectory)));
    await db.exec(adoption);
    assert.deepEqual((await db.query("SELECT version FROM schema_migrations")).rows, []);

    // The old API prepared the prerequisite inventory table before migrating 025.
    for (const name of [...historicalNames, "024a-inventory-items.sql"].sort()) {
      await db.exec(read(new URL(name, migrationsDirectory)));
    }
    await db.exec("UPDATE roles SET permissions='[\"custom\"]'::jsonb WHERE name='TECHNICIAN'");
    await db.exec(adoption);
    await db.exec(adoption);
    const history = (await db.query("SELECT version FROM schema_migrations ORDER BY version")).rows;
    assert.deepEqual(history.map(row => row.version), historicalNames);
    assert.deepEqual((await db.query("SELECT permissions FROM roles WHERE name='TECHNICIAN'")).rows, [
      { permissions: ["custom"] },
    ]);

    for (const name of ["024a-inventory-items.sql", "042-compliance-audits.sql", "043-electronics-inventory.sql", "044-remove-camera-ai.sql"]) {
      await db.exec(read(new URL(name, migrationsDirectory)));
      await db.query("INSERT INTO schema_migrations(version) VALUES($1)", [name]);
    }
    await db.exec(adoption);
    const state = (await db.query(`SELECT to_regclass('compliance_checks') AS audits,
      to_regclass('inventory_assets') AS inventory,to_regclass('camera_ai_events') AS old_camera_ai,
      (SELECT count(*)::int FROM schema_migrations) AS applied`)).rows[0];
    assert.deepEqual(state, { audits: "compliance_checks", inventory: "inventory_assets", old_camera_ai: null, applied: historicalNames.length + 4 });
  } finally {
    await db.close();
  }
});

test("runMigrations creates schema_migrations and applies pending SQL files", async () => {
  const executedSql = [];
  const mockDb = {
    query: async (sql, params) => {
      executedSql.push({ sql, params });
      if (sql.includes("SELECT version FROM schema_migrations")) {
        return { rows: [{ version: "001-init.sql" }] };
      }
      return { rows: [] };
    },
  };

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "migrations-test-"));
  try {
    fs.writeFileSync(path.join(tempDir, "001-init.sql"), "-- already applied");
    fs.writeFileSync(path.join(tempDir, "044-example.sql"), "CREATE TABLE example(id int);");

    const applied = await runMigrations(mockDb, tempDir);
    assert.deepEqual(applied, ["044-example.sql"]);
    assert.ok(executedSql.some((e) => e.sql.includes("CREATE TABLE example(id int);")));
    assert.ok(executedSql.some((e) => e.params?.[0] === "044-example.sql"));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("camera AI retirement removes model, dataset and analysis state while retaining camera presets", async () => {
  const db = new PGlite();
  const migration = (name) => fs.readFileSync(
    new URL(`../../../infra/postgres/migrations/${name}.sql`, import.meta.url), "utf8"
  );
  try {
    await db.exec(`
      CREATE TABLE users(id uuid PRIMARY KEY DEFAULT gen_random_uuid());
      CREATE TABLE locations(id uuid PRIMARY KEY DEFAULT gen_random_uuid());
      CREATE TABLE rooms(id uuid PRIMARY KEY DEFAULT gen_random_uuid());
      CREATE TABLE cameras(
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        room_id uuid REFERENCES rooms(id),
        provider text NOT NULL
      );
    `);
    for (const name of [
      "032-camera-ai-intelligence", "033-vr-headset-tracking", "034-headset-zones-room-scope",
      "035-ai-capture-sessions", "036-activity-intelligence", "037-activity-camera-integrity",
      "038-ai-auto-capture-sessions",
    ]) await db.exec(migration(name));
    await db.exec(`
      INSERT INTO rooms DEFAULT VALUES;
      INSERT INTO cameras(room_id, provider) SELECT id, 'TUYA' FROM rooms;
      INSERT INTO camera_presets(camera_id, name, ptz_preset)
        SELECT id, 'Entrance', '1' FROM cameras;
      INSERT INTO ai_capture_sessions(camera_id, room_id) SELECT id, room_id FROM cameras;
    `);

    await db.exec(migration("044-remove-camera-ai"));
    await db.exec(migration("044-remove-camera-ai"));
    await db.exec("UPDATE cameras SET room_id=NULL");
    const { rows: tables } = await db.query(`
      SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename
    `);
    assert.deepEqual(tables.map(row => row.tablename), ["camera_presets", "cameras", "locations", "rooms", "users"]);
    assert.deepEqual((await db.query("SELECT name, ptz_preset FROM camera_presets")).rows, [
      { name: "Entrance", ptz_preset: "1" },
    ]);
    assert.deepEqual((await db.query("SELECT provider, room_id FROM cameras")).rows, [
      { provider: "TUYA", room_id: null },
    ]);
  } finally {
    await db.close();
  }
});
