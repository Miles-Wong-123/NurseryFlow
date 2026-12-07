import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { Request, Response, NextFunction } from "express";
import { AppModule } from "./app.module";
import { db } from "./common/db";

async function main() {
  for (const name of ["DATABASE_URL", "PUBLIC_ORIGIN", "ATTACHMENT_DIR"])
    if (!process.env[name]) throw new Error("缺少配置 " + name);
  const origin = new URL(process.env.PUBLIC_ORIGIN!);
  if (process.env.NODE_ENV === "production" && origin.protocol !== "https:")
    throw new Error("生产 PUBLIC_ORIGIN 需要 HTTPS");
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  // A 1 MiB UTF-8 CSV may expand when wrapped in JSON. The inquiry module enforces its own file limit.
  app.useBodyParser("json", { limit: "8mb" });
  app.setGlobalPrefix("api/v1");
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.use((req: Request, res: Response, next: NextFunction) => {
    const requestId = randomUUID();
    res.setHeader("x-request-id", requestId);
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("cache-control", "no-store");
    res.on("finish", () => {
      if (!req.path.includes("/health/"))
        console.info(
          JSON.stringify({
            requestId,
            method: req.method,
            status: res.statusCode,
            version: process.env.APP_VERSION ?? "dev",
          }),
        );
    });
    next();
  });
  const port = Number(process.env.PORT ?? 3100);
  await app.listen(port, process.env.BIND_ADDRESS ?? "127.0.0.1");
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await app.close();
    await db.end();
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
