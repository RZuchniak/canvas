import { join } from "node:path";
import { once } from "node:events";
import { preview } from "vite";
import { controlPlane } from "./control-plane.mjs";
import { root, work } from "./local.mjs";

const host = "127.0.0.1";
const frontendPort = 3140;
const accountPort = 3150;
const path = join(work, "account-exploration", "accounts.sqlite");
const accounts = controlPlane({ path, demo: true, frontend: `http://${host}:${frontendPort}` });
accounts.listen(accountPort, host);
await once(accounts, "listening");
try {
  await preview({
    root, configFile: false,
    preview: { host, port: frontendPort, strictPort: true, proxy: { "/control/v1": `http://${host}:${accountPort}` } },
  });
  console.log(`Canvas account pilot: http://${host}:${frontendPort}`);
} catch (error) {
  accounts.close();
  throw error;
}
