import { readFile } from "node:fs/promises";

const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

function parseDoubleQuoted(raw: string, lineNumber: number): string {
  let result = "";
  let escaped = false;
  for (let index = 1; index < raw.length; index += 1) {
    const character = raw[index]!;
    if (escaped) {
      switch (character) {
        case "n":
          result += "\n";
          break;
        case "r":
          result += "\r";
          break;
        case "t":
          result += "\t";
          break;
        case '"':
        case "\\":
          result += character;
          break;
        default:
          result += `\\${character}`;
      }
      escaped = false;
      continue;
    }
    if (character === "\\") {
      escaped = true;
      continue;
    }
    if (character === '"') {
      if (raw.slice(index + 1).trim() !== "") {
        throw new Error(`Invalid trailing content on line ${lineNumber} of environment file`);
      }
      return result;
    }
    result += character;
  }
  throw new Error(`Unterminated double quote on line ${lineNumber} of environment file`);
}

function parseSingleQuoted(raw: string, lineNumber: number): string {
  const closing = raw.indexOf("'", 1);
  if (closing === -1) {
    throw new Error(`Unterminated single quote on line ${lineNumber} of environment file`);
  }
  if (raw.slice(closing + 1).trim() !== "") {
    throw new Error(`Invalid trailing content on line ${lineNumber} of environment file`);
  }
  return raw.slice(1, closing);
}

/**
 * Parses a dotenv-style service environment file strictly as literal data.
 * Never evaluates shell syntax such as `$(...)`, backticks, or `$VAR` expansion.
 */
export function parseEnvFile(contents: string): Record<string, string> {
  const parsed: Record<string, string> = {};
  const lines = contents.split(/\r?\n/);

  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    let line = lines[index]!.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("export ") || line.startsWith("export\t")) {
      line = line.slice("export".length).trimStart();
    }
    const separator = line.indexOf("=");
    if (separator <= 0) {
      throw new Error(`Invalid entry on line ${lineNumber} of environment file`);
    }
    const key = line.slice(0, separator).trim();
    if (!ENV_KEY.test(key)) {
      throw new Error(`Invalid variable name on line ${lineNumber} of environment file`);
    }
    const rawValue = line.slice(separator + 1).trim();
    if (rawValue.startsWith('"')) {
      parsed[key] = parseDoubleQuoted(rawValue, lineNumber);
    } else if (rawValue.startsWith("'")) {
      parsed[key] = parseSingleQuoted(rawValue, lineNumber);
    } else {
      parsed[key] = rawValue;
    }
  }
  return parsed;
}

export async function loadServiceEnv(
  environmentFile: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
): Promise<Record<string, string>> {
  const contents = await readFile(environmentFile, "utf8");
  const parsed = parseEnvFile(contents);
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value !== undefined) env[key] = value;
  }
  return { ...env, ...parsed };
}

if (import.meta.main) {
  const [environmentFile, mise, repository] = process.argv.slice(2);
  if (!environmentFile || !mise || !repository) {
    console.error("Usage: bun scripts/launch-agent.ts <env-file> <mise-path> <repository>");
    process.exit(1);
  }
  try {
    const env = await loadServiceEnv(environmentFile);
    const child = Bun.spawn([mise, "exec", "--", "hum", "--project", repository, "up"], {
      cwd: repository,
      env,
      stdin: "ignore",
      stdout: "inherit",
      stderr: "inherit",
    });
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.on(signal, () => {
        child.kill(signal);
      });
    }
    process.exit(await child.exited);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Failed to start LaunchAgent");
    process.exit(1);
  }
}
