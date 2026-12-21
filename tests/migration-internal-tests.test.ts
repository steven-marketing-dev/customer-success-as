import "./setup";
import test from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";

test("a database from before DIS-636 gets the column, and past script sessions are marked once", async () => {
  // widget_questions as the previous release had it, with rows, before the app opens the file
  const old = new Database(process.env.DATABASE_PATH!);
  old.exec(`
    CREATE TABLE widget_questions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, installation_id INTEGER NOT NULL, exchange_id TEXT NOT NULL,
      question TEXT NOT NULL, question_norm TEXT NOT NULL, answer TEXT NOT NULL, articles_json TEXT NOT NULL DEFAULT '[]',
      ip_hash TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      status TEXT NOT NULL DEFAULT 'ok', session_id TEXT, user_email TEXT, account TEXT
    );
  `);
  const insert = old.prepare("INSERT INTO widget_questions (installation_id, exchange_id, question, question_norm, answer, ip_hash, session_id) VALUES (1, ?, 'q', 'q', 'a', 'ip', ?)");
  const sessions = ["dis616-r2-01", "dis616-final-07", "1b2c3d4e-0000-4000-8000-000000000001", null, "display-1", "dis-616"];
  sessions.forEach((s, i) => insert.run(`ex-${i}`, s));
  old.close();

  const { getDb } = await import("@/lib/db/index");
  const db = getDb();
  const flags = () => (db.prepare("SELECT is_internal_test FROM widget_questions ORDER BY id").all() as Array<{ is_internal_test: number }>).map((r) => r.is_internal_test);
  assert.deepEqual(flags(), [1, 1, 0, 0, 0, 0]);
  const meta = JSON.parse((db.prepare("SELECT value FROM app_meta WHERE key = 'widget_test_backfill'").get() as { value: string }).value);
  assert.equal(meta.marked, 2);

  // Someone unmarks a row by hand (the rollback): a restart doesn't mark it again
  db.prepare("UPDATE widget_questions SET is_internal_test = 0 WHERE id = 1").run();
  db.close();
  (global as unknown as { __db?: unknown }).__db = undefined;
  const again = (getDb().prepare("SELECT is_internal_test FROM widget_questions ORDER BY id").all() as Array<{ is_internal_test: number }>).map((r) => r.is_internal_test);
  assert.deepEqual(again, [0, 1, 0, 0, 0, 0]);
});
