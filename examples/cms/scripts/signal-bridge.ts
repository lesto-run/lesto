// Connects a Signal number registered for the site (never the owner's own: every message to it reaches the site) to the
// site. Run it on the machine that runs `signal-cli -a <site number> daemon --http 127.0.0.1:8080`.
// It reads signal-cli's local event stream, posts each message to the site, and sends the site's replies; it opens no
// port to the internet.
// Usage: SIGNAL_BRIDGE_SECRET=... bun scripts/signal-bridge.ts            (the same value as the site's SIGNAL_BRIDGE_SECRET)
//        SIGNAL_DAEMON_URL=http://127.0.0.1:8080 is the default daemon address.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { runSignalBridge } from "@lesto/cms-channels/signal-bridge";
import { nodeDeps, readWranglerConfig } from "@lesto/cms/cli";

const deps = nodeDeps(join(dirname(fileURLToPath(import.meta.url)), ".."));
const secret = process.env.SIGNAL_BRIDGE_SECRET ?? "";
if (secret === "") throw new Error("Set SIGNAL_BRIDGE_SECRET to the site's SIGNAL_BRIDGE_SECRET setting.");
const siteOrigin = readWranglerConfig(deps, deps.configPath).vars.SITE_ORIGIN;
const daemonUrl = process.env.SIGNAL_DAEMON_URL ?? "http://127.0.0.1:8080";

const stop = new AbortController();
process.on("SIGINT", () => stop.abort());
console.log(`Forwarding Signal messages from ${daemonUrl} to ${siteOrigin}. Ctrl-C stops.`);
await runSignalBridge({ daemonUrl, siteOrigin, secret }, stop.signal);
