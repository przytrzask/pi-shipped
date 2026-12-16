import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
if (!existsSync(join(root, "dist/src/cli.js"))) throw Error("Run pnpm build first");
const dir = join(homedir(), ".pi/agent/extensions");
mkdirSync(dir, { recursive: true });
const file = join(dir, "shipped.ts");
writeFileSync(
  file,
  `import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { register } from ${JSON.stringify(join(root, "src/extension.ts"))}
export default function(pi: ExtensionAPI){ register(pi, ${JSON.stringify(root)}, ${JSON.stringify(process.execPath)}) }
`,
  { flag: "wx", mode: 0o600 },
);
console.log(`Installed ${file}. Use /reload then /shipped.`);
