import { chmod, mkdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const LABEL = "com.slackdeskbot.agent";

function xml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function launchAgentPlist(
  repository: string,
  mise: string,
  environmentFile: string,
  logDirectory = join(homedir(), "Library", "Logs", "SlackDeskBot"),
): string {
  const entry = join(repository, "scripts", "launch-agent.ts");
  const stdoutLog = join(logDirectory, "launchd.out.log");
  const stderrLog = join(logDirectory, "launchd.err.log");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(mise)}</string>
    <string>exec</string>
    <string>bun</string>
    <string>--</string>
    <string>bun</string>
    <string>${xml(entry)}</string>
    <string>${xml(environmentFile)}</string>
    <string>${xml(mise)}</string>
    <string>${xml(repository)}</string>
  </array>
  <key>WorkingDirectory</key><string>${xml(repository)}</string>
  <key>StandardOutPath</key><string>${xml(stdoutLog)}</string>
  <key>StandardErrorPath</key><string>${xml(stderrLog)}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>10</integer>
</dict>
</plist>
`;
}

async function launchctl(...arguments_: string[]): Promise<number> {
  return Bun.spawn(["launchctl", ...arguments_], { stdout: "inherit", stderr: "inherit" }).exited;
}

export async function installLaunchAgent(): Promise<string> {
  if (process.platform !== "darwin")
    throw new Error("The supported service deployment requires macOS");
  const mise = Bun.which("mise");
  if (!mise) throw new Error("Mise is not installed or is not on PATH");

  const repository = await realpath(process.cwd());
  const environmentFile = join(homedir(), ".config", "slack-desk-bot", "service.env");
  if (!(await Bun.file(environmentFile).exists())) {
    throw new Error(`Create ${environmentFile} from .env.example before installing the service`);
  }
  if ((await stat(environmentFile)).mode & 0o077) {
    throw new Error(`Protect service credentials first: chmod 600 ${environmentFile}`);
  }

  const logDirectory = join(homedir(), "Library", "Logs", "SlackDeskBot");
  const agentsDirectory = join(homedir(), "Library", "LaunchAgents");
  const plist = join(agentsDirectory, `${LABEL}.plist`);
  await mkdir(logDirectory, { recursive: true, mode: 0o700 });
  await mkdir(agentsDirectory, { recursive: true });
  await Bun.write(plist, launchAgentPlist(repository, mise, environmentFile, logDirectory));
  await chmod(plist, 0o600);

  const domain = `gui/${process.getuid?.()}`;
  await launchctl("bootout", domain, plist);
  if ((await launchctl("bootstrap", domain, plist)) !== 0) {
    throw new Error(`launchctl could not load ${plist}`);
  }
  if ((await launchctl("kickstart", "-k", `${domain}/${LABEL}`)) !== 0) {
    throw new Error(`launchctl could not start ${LABEL}`);
  }
  return plist;
}

if (import.meta.main) {
  try {
    console.log(`Installed and started ${await installLaunchAgent()}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Service installation failed");
    process.exitCode = 1;
  }
}
