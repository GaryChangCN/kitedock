import { pathToFileURL } from "node:url";
import { relay } from "./src/relay/server.js";
export { relay };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  relay().listen(8080, "0.0.0.0", () => console.log("KiteDock relay ready"));
