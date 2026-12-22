import { DatabaseSync } from "node:sqlite";
import { random, digest } from "./auth.js";
import { PERSONAL_TENANT, uuid } from "./microsoft.js";

export function address(value) {
  if (typeof value !== "string" || value.length > 254) return;
  const email = value.trim().toLowerCase();
  if (/^[a-z0-9._+%-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email)) return email;
}

// Mail addresses name invitations. Only a verified, immutable tenant + object
// ID may unlock a device. Neither the code nor OAuth tokens go into SQLite.
export function invitations(database, tenant) {
  if (!uuid.test(tenant)) throw Error("Invalid tenant");
  const db = new DatabaseSync(database);
  db.exec(`PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS invitations(
      tenant TEXT NOT NULL, email TEXT NOT NULL, token TEXT,
      expires INTEGER NOT NULL, owner TEXT,
      PRIMARY KEY(tenant,email), UNIQUE(tenant,owner),
      CHECK((token IS NULL) <> (owner IS NULL))
    ) STRICT`);
  const lookup = db.prepare(
    "SELECT 1 FROM invitations WHERE tenant=? AND owner=?",
  );
  const pending = db.prepare(
    "SELECT 1 FROM invitations WHERE tenant=? AND email=? AND token=? AND expires>?",
  );
  const consume = db.prepare(
    "UPDATE OR IGNORE invitations SET owner=?, token=NULL, expires=0 WHERE tenant=? AND email=? AND token=? AND expires>?",
  );
  return {
    close: () => db.close(),
    allows: (id) => !!lookup.get(tenant, id),
    issue(email, token, now = Date.now()) {
      if (!email || address(email) !== email || !/^[\w-]{43}$/.test(token))
        throw Error("Invalid email or digest");
      const result = db
        .prepare(
          `INSERT INTO invitations(tenant,email,token,expires) VALUES(?,?,?,?)
        ON CONFLICT(tenant,email) DO UPDATE SET token=excluded.token,expires=excluded.expires WHERE owner IS NULL`,
        )
        .run(tenant, email, token, now + 86400000);
      if (!result.changes)
        throw Error("Already bound. Revoke before inviting another account.");
    },
    check(email, code) {
      email = address(email);
      if (!email || !/^[\w-]{43}$/.test(code)) return;
      const token = digest(code);
      if (pending.get(tenant, email, token, Date.now()))
        return { email, token };
    },
    bind({ email, token }, profile) {
      if (!uuid.test(profile.id) || !email || address(profile.email) !== email)
        return false;
      return (
        consume.run(profile.id, tenant, email, token, Date.now()).changes === 1
      );
    },
    revoke(email) {
      return (
        db
          .prepare("DELETE FROM invitations WHERE tenant=? AND email=?")
          .run(tenant, email).changes === 1
      );
    },
  };
}
