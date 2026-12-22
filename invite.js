import { pathToFileURL } from "node:url";
import { address, invitations } from "./src/relay/invite.js";
import { random, digest } from "./src/relay/auth.js";
import { PERSONAL_TENANT } from "./src/relay/microsoft.js";
export { invitations };

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (["pairing", "lan"].includes(process.env.KITEDOCK_AUTH))
    throw Error("Pairing code mode does not use invitations");
  const [action, value, hash] = process.argv.slice(2);
  const email = address(value);
  const database = process.env.KITEDOCK_DB;
  if (
    !email ||
    !database ||
    database === ":memory:" ||
    !["issue", "revoke"].includes(action)
  )
    throw Error(
      "Use node invite.js issue|revoke user@example.org with a persistent KITEDOCK_DB",
    );
  const registry = invitations(
    database,
    process.env.MICROSOFT_TENANT_ID?.trim().toLowerCase() || PERSONAL_TENANT,
  );
  try {
    if (action === "issue") {
      const code = random();
      registry.issue(email, hash ?? digest(code));
      console.log(
        hash
          ? "INVITE_CREATED"
          : "Valid for 24 hours. Share privately.\n" +
              process.env.PUBLIC_ORIGIN +
              "/invite\n" +
              code,
      );
    } else console.log(registry.revoke(email) ? "Revoked" : "Not found");
  } finally {
    registry.close();
  }
}
