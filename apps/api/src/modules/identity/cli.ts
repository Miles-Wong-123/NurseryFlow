import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import type { Role } from "@nurseryflow/contracts";
import { pool, transaction } from "../../common/db";
import { audit } from "../../common/access";
import { checkPassword, checkUsername, hashPassword } from "./session";

const devAccounts: Array<[Role, string]> = [
  ["admin", "系统管理员"],
  ["boss", "经营负责人"],
  ["sales", "销售专员"],
  ["nursery", "苗圃主管"],
  ["finance", "财务专员"],
];

async function seedDev() {
  if (!["development", "test"].includes(process.env.NODE_ENV ?? ""))
    throw new Error("演示种子仅用于开发或测试环境");
  const password = process.env.DEV_INITIAL_PASSWORD;
  checkPassword(password);
  await transaction(async (client) => {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('account-administration',0))",
    );
    for (const [role, name] of devAccounts) {
      const existing = await client.query(
        "SELECT 1 FROM app_user WHERE username=$1",
        [role],
      );
      if (existing.rowCount) continue;
      const {
        rows: [user],
      } = await client.query(
        "INSERT INTO app_user(username,display_name,role,password_hash) VALUES($1,$2,$1,$3) RETURNING id",
        [role, name, await hashPassword(password)],
      );
      await audit(client, user, "account-seeded", "account", user.id, {
        username: role,
        role,
      });
    }
  });
  process.stdout.write("开发岗位账号已就绪。首次登录后须修改临时密码。\n");
}

async function readSecret() {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error("请在交互终端运行首管理员初始化");
  // readline's terminal writes are suppressed so input and pasted passwords are never echoed.
  const hidden = new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
  const reader = createInterface({
    input: process.stdin,
    output: hidden,
    terminal: true,
  });
  try {
    process.stdout.write("临时密码（至少 12 个字符，输入时隐藏）：");
    const password = await reader.question("");
    process.stdout.write("\n再次输入临时密码：");
    const confirmation = await reader.question("");
    process.stdout.write("\n");
    if (password !== confirmation) throw new Error("两次密码输入不一致");
    checkPassword(password);
    return password;
  } finally {
    reader.close();
  }
}

async function bootstrapAdmin(
  usernameInput = "admin",
  displayName = "系统管理员",
) {
  const username = checkUsername(usernameInput);
  if (!displayName.trim() || displayName.length > 80)
    throw new Error("姓名须为 1 至 80 个字符");
  const existing = await pool.query(
    "SELECT 1 FROM app_user WHERE role='admin' LIMIT 1",
  );
  if (existing.rowCount) throw new Error("系统已初始化管理员");
  const password = await readSecret();
  const hashed = await hashPassword(password);
  await transaction(async (client) => {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('account-administration',0))",
    );
    const other = await client.query(
      "SELECT 1 FROM app_user WHERE role='admin' LIMIT 1",
    );
    if (other.rowCount) throw new Error("系统已初始化管理员");
    const {
      rows: [user],
    } = await client.query(
      "INSERT INTO app_user(username,display_name,role,password_hash) VALUES($1,$2,'admin',$3) RETURNING id",
      [username, displayName.trim(), hashed],
    );
    await audit(client, user, "admin-initialized", "account", user.id, {
      username,
    });
  });
  process.stdout.write("首管理员已创建，请登录后修改临时密码。\n");
}

async function run() {
  const [cmd, ...args] = process.argv.slice(2);
  if (cmd === "seed-dev" && args.length === 0) await seedDev();
  else if (cmd === "bootstrap-admin" && args.length <= 2)
    await bootstrapAdmin(args[0], args[1]);
  else throw new Error("用法：seed-dev 或 bootstrap-admin [账号] [姓名]");
}
run()
  .catch((error) => {
    process.stderr.write(
      (error instanceof Error ? error.message : "初始化失败") + "\n",
    );
    process.exitCode = 1;
  })
  .finally(() => pool.end());
