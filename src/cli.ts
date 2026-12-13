import { createInterface } from "node:readline/promises";
import { loadConfig } from "./config.js";
import { openDatabase } from "./db.js";
import { createOwner, OwnerError } from "./owner.js";

function parseFlags(argv: string[]): Record<string, string> {
  const flags: Record<string, string> = {};
  for (const arg of argv) {
    const m = /^--([a-z-]+)=(.*)$/.exec(arg);
    if (m) flags[m[1]!] = m[2]!;
  }
  return flags;
}

function readHidden(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    process.stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let typed = "";
    const finish = () => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stdout.write("\n");
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") {
          finish();
          resolve(typed);
          return;
        }
        if (ch === "\u0003") {
          finish();
          reject(new OwnerError("Cancelled."));
          return;
        }
        if (ch === "\u007f" || ch === "\b") typed = typed.slice(0, -1);
        else if (ch >= " ") typed += ch;
      }
    };
    stdin.on("data", onData);
  });
}

type Prompter = (label: string, def?: string) => Promise<string>;

async function value(
  flags: Record<string, string>,
  name: string,
  label: string,
  prompt: Prompter | null,
  def?: string,
): Promise<string> {
  const given = flags[name];
  if (given !== undefined) return given;
  if (!prompt) throw new OwnerError(`Missing --${name}=... (not running interactively).`);
  return prompt(label, def);
}

async function createOwnerCommand(argv: string[]): Promise<void> {
  const config = loadConfig();
  const flags = parseFlags(argv);
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const db = openDatabase(config.dataDir);
  try {
    const rl = interactive ? createInterface({ input: process.stdin, output: process.stdout }) : null;
    const prompt: Prompter | null = rl
      ? async (label, def) => {
          const answer = (await rl.question(`${label}${def ? ` [${def}]` : ""}: `)).trim();
          return answer || def || "";
        }
      : null;
    let username: string, fediverseName: string, email: string;
    try {
      username = await value(flags, "username", "Login username", prompt);
      fediverseName = await value(
        flags,
        "fediverse-name",
        `Fediverse name (the part before @${config.hostname})`,
        prompt,
        username.toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 30),
      );
      email = await value(flags, "email", "Email address", prompt);
    } finally {
      rl?.close();
    }

    let password = process.env.OWNER_PASSWORD;
    if (!password) {
      if (!interactive) throw new OwnerError("Set OWNER_PASSWORD when not running interactively.");
      password = await readHidden("Password: ");
      const again = await readHidden("Password (again): ");
      if (password !== again) throw new OwnerError("Passwords do not match.");
    }
    await createOwner(db, { username, fediverseName, email, password }, Date.now());
    console.log(`Owner "${username}" created. Fediverse handle: @${fediverseName}@${config.hostname}`);
  } finally {
    db.close();
  }
}

const commands: Record<string, (argv: string[]) => Promise<void>> = {
  createowner: createOwnerCommand,
};

const [command, ...rest] = process.argv.slice(2);
const run = command ? commands[command] : undefined;
if (!run) {
  console.error(`Usage: cli <${Object.keys(commands).join("|")}> [options]`);
  process.exit(2);
}
try {
  await run(rest);
} catch (err) {
  console.error(err instanceof OwnerError ? err.message : err);
  process.exit(1);
}
