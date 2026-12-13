import { BackupError, restoreSnapshot, takeSnapshot } from "./backup.js";
import { createInterface } from "node:readline/promises";
import { loadConfig } from "./config.js";
import { openDatabase } from "./db.js";
import {
  changeOwnerPassword,
  createOwner,
  getOwner,
  OwnerError,
  validateEmail,
  validateFediverseName,
  validateOwnerPassword,
  validateUsername,
} from "./owner.js";
import { revokeAllSessions } from "./sessions.js";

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

type Validator = (value: string) => string | null;

async function createOwnerCommand(argv: string[]): Promise<void> {
  const config = loadConfig();
  const flags = parseFlags(argv);
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const db = openDatabase(config.dataDir);
  try {
    if (getOwner(db)) throw new OwnerError("An owner already exists; refusing to create another.");

    const rl = interactive ? createInterface({ input: process.stdin, output: process.stdout }) : null;

    /** Use the flag if given; otherwise ask, repeating until the answer is valid. */
    const field = async (name: string, label: string, validate: Validator, def?: string): Promise<string> => {
      const given = flags[name];
      if (given !== undefined) {
        const problem = validate(given);
        if (problem) throw new OwnerError(`--${name}: ${problem}`);
        return given;
      }
      if (!rl) throw new OwnerError(`Missing --${name}=... (not running interactively).`);
      for (;;) {
        const answer = (await rl.question(`${label}${def ? ` [${def}]` : ""}: `)).trim() || def || "";
        const problem = validate(answer);
        if (!problem) return answer;
        console.error(problem);
      }
    };

    let username: string, fediverseName: string, email: string;
    try {
      username = await field("username", "Login username", validateUsername);
      fediverseName = await field(
        "fediverse-name",
        `Fediverse name (the part before @${config.hostname})`,
        validateFediverseName,
        username.toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 30),
      );
      email = await field("email", "Email address", validateEmail);
    } finally {
      rl?.close();
    }

    const related = { username, fediverseName, email };
    let password = process.env.OWNER_PASSWORD;
    if (password) {
      const problem = validateOwnerPassword(password, related);
      if (problem) throw new OwnerError(problem);
    } else {
      if (!interactive) throw new OwnerError("Set OWNER_PASSWORD when not running interactively.");
      for (;;) {
        const first = await readHidden("Password: ");
        const problem = validateOwnerPassword(first, related);
        if (problem) {
          console.error(problem);
          continue;
        }
        const again = await readHidden("Password (again): ");
        if (first !== again) {
          console.error("Passwords do not match. Try again.");
          continue;
        }
        password = first;
        break;
      }
    }
    await createOwner(db, { username, fediverseName, email, password }, Date.now());
    console.log(`Owner "${username}" created. Fediverse handle: @${fediverseName}@${config.hostname}`);
  } finally {
    db.close();
  }
}

async function changePasswordCommand(): Promise<void> {
  const config = loadConfig();
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const db = openDatabase(config.dataDir);
  try {
    const owner = getOwner(db);
    if (!owner) throw new OwnerError("There is no owner yet. Run createowner first.");
    let password = process.env.OWNER_PASSWORD;
    if (password) {
      const problem = validateOwnerPassword(password, owner);
      if (problem) throw new OwnerError(problem);
    } else {
      if (!interactive) throw new OwnerError("Set OWNER_PASSWORD when not running interactively.");
      for (;;) {
        const first = await readHidden("New password: ");
        const problem = validateOwnerPassword(first, owner);
        if (problem) {
          console.error(problem);
          continue;
        }
        const again = await readHidden("New password (again): ");
        if (first !== again) {
          console.error("Passwords do not match. Try again.");
          continue;
        }
        password = first;
        break;
      }
    }
    await changeOwnerPassword(db, password, Date.now());
    revokeAllSessions(db);
    console.log("The password was changed and every session was signed out.");
  } finally {
    db.close();
  }
}

async function revokeSessionsCommand(): Promise<void> {
  const config = loadConfig();
  const db = openDatabase(config.dataDir);
  try {
    revokeAllSessions(db);
    console.log("Every session was signed out.");
  } finally {
    db.close();
  }
}

async function backupCommand(argv: string[]): Promise<void> {
  const config = loadConfig();
  const to = parseFlags(argv).to;
  if (!to) throw new BackupError("Usage: backup --to=<folder>");
  const { files } = takeSnapshot(config.dataDir, to, Date.now());
  console.log(`Backup written to ${to} (${files} picture files).`);
}

async function restoreCommand(argv: string[]): Promise<void> {
  const config = loadConfig();
  const from = parseFlags(argv).from;
  if (!from) throw new BackupError("Usage: restore --from=<backup folder>  (DATA_DIR must be empty)");
  restoreSnapshot(from, config.dataDir);
  console.log(`Restored ${from} into ${config.dataDir}. Start the site as usual.`);
}

const commands: Record<string, (argv: string[]) => Promise<void>> = {
  createowner: createOwnerCommand,
  changepassword: () => changePasswordCommand(),
  "revoke-sessions": () => revokeSessionsCommand(),
  backup: backupCommand,
  restore: restoreCommand,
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
  console.error(err instanceof OwnerError || err instanceof BackupError ? err.message : err);
  process.exit(1);
}
