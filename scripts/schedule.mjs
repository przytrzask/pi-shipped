import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, mkdirSync, writeFileSync, rmSync } from "node:fs";

const label = "me.trzasq.pi-shipped";
const agents = join(homedir(), "Library/LaunchAgents");
const file = join(agents, `${label}.plist`);
const logs = join(homedir(), "Library/Logs/pi-shipped");
const domain = `gui/${process.getuid()}`;
const cli = fileURLToPath(new URL("../dist/src/cli.js", import.meta.url));
const escape = (value) =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const plist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array><string>${escape(process.execPath)}</string><string>${escape(cli)}</string><string>sweep</string></array>
<key>StartCalendarInterval</key><dict><key>Hour</key><integer>22</integer><key>Minute</key><integer>0</integer></dict>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>${escape(process.env.PATH)}</string></dict>
<key>StandardOutPath</key><string>${escape(logs)}/daily.log</string>
<key>StandardErrorPath</key><string>${escape(logs)}/error.log</string>
</dict></plist>`;
const mode = process.argv[2];
if (mode === "preview") console.log(plist);
else if (mode === "install") {
  if (!existsSync(cli)) throw Error("Run pnpm build first");
  mkdirSync(agents, { recursive: true });
  mkdirSync(logs, { recursive: true, mode: 0o700 });
  writeFileSync(file, plist, { flag: "wx", mode: 0o600 });
  try {
    execFileSync("launchctl", ["bootstrap", domain, file]);
  } catch (error) {
    rmSync(file);
    throw error;
  }
  console.log(`Scheduled at 22:00 local time. Logs: ${logs}`);
} else if (mode === "remove") {
  execFileSync("launchctl", ["bootout", domain, file]);
  rmSync(file);
} else throw Error("Expected preview, install or remove");
