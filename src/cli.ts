import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { loadConfig } from "./config.js";
import { openDatabase } from "./db.js";
import { createOwner, OwnerError, validateNewOwner } from "./owner.js";

function parseFlags(argv: string[]): Record<string, string> {
  const flags: Record<string, string> = {};
  for (const arg of argv) {
    const m = /^--([a-z-]+)=(.*)$/.exec(arg);
    if (m) flags[m[1]!] = m[2]!;
  }
  return flags;
}

function ask(question: string, hidden = false): Promise<string> {
  const muted = new Writable({
    write(chunk, _enc, cb) {
      if (!hidden) process.stdout.write(chunk);
      cb();
    },
  });
  const rl = createInterface({ input: process.stdin, output: muted, terminal: process.stdin.isTTY });
  process.stdout.write(question);
  return new Promise((resolve) => {
    rl.question("", (answer) => {
      if (hidden) process.stdout.write("\n");
      rl.close();
      resolve(answer);
    });
  });
}

async function value(flags: Record<string, string>, name: string, label: string, def?: string) {
  const given = flags[name];
  if (given !== undefined) return given;
  if (!process.stdin.isTTY) throw new OwnerError(`Missing --${name}=... (not running interactively).`);
  const suffix = def ? ` [${def}]` : "";
  return (await ask(`${label}${suffix}: `)) || def || "";
}

async function createOwnerCommand(argv: string[]): Promise<void> {
  const config = loadConfig();
  const flags = parseFlags(argv);
  const db = openDatabase(config.dataDir);
  try {
    const username = await value(flags, "username", "Login username");
    const fediverseName = await value(
      flags,
      "fediverse-name",
      "Fediverse name (the part before @" + config.hostname + ")",
      username.toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 30),
    );
    const email = await value(flags, "email", "Email address");
    let password = process.env.OWNER_PASSWORD;
    if (!password) {
      if (!process.stdin.isTTY) throw new OwnerError("Set OWNER_PASSWORD when not running interactively.");
      password = await ask("Password: ", true);
      const again = await ask("Password (again): ", true);
      if (password !== again) throw new OwnerError("Passwords do not match.");
    }
    const input = { username, fediverseName, email, password };
    const problem = validateNewOwner(input);
    if (problem && problem.includes("already")) throw new OwnerError(problem);
    await createOwner(db, input, Date.now());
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
