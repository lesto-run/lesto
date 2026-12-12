// A D1Database stand-in over node:sqlite, so D1Site's real SQL (lease, fence, upsert) runs in unit tests.
import { DatabaseSync } from "node:sqlite";

type Value = string | number | null;

class Statement {
  private readonly db: DatabaseSync;
  private readonly sql: string;
  private values: Value[] = [];

  constructor(db: DatabaseSync, sql: string) {
    this.db = db;
    this.sql = sql;
  }

  bind(...values: Value[]): Statement {
    const bound = new Statement(this.db, this.sql);
    bound.values = values;
    return bound;
  }

  async first<T>(): Promise<T | null> {
    return (this.db.prepare(this.sql).get(...this.values) as T | undefined) ?? null;
  }

  async all<T>(): Promise<{ results: T[] }> {
    return { results: this.db.prepare(this.sql).all(...this.values) as T[] };
  }

  async run(): Promise<{ meta: { changes: number } }> {
    const result = this.db.prepare(this.sql).run(...this.values);
    return { meta: { changes: Number(result.changes) } };
  }
}

export class SqliteD1 {
  readonly db = new DatabaseSync(":memory:");

  prepare(sql: string): Statement {
    return new Statement(this.db, sql);
  }

  async batch(statements: Statement[]): Promise<unknown[]> {
    const results = [];
    for (const statement of statements) results.push(await statement.run());
    return results;
  }

  asD1(): D1Database {
    return this as unknown as D1Database;
  }
}
