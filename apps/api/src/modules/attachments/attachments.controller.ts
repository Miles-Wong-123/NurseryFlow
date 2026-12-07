import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import type { Response } from "express";
import type { PoolClient } from "pg";
import type { User } from "@nurseryflow/contracts";
import sharp from "sharp";
import { PDFDocument } from "pdf-lib";
import { pool, transaction } from "../../common/db";
import { audit } from "../../common/access";
import { checkId, IdentityRequest } from "../identity/session";

const byteLimit = 8 * 1024 * 1024;
const kinds = [
  "contract",
  "project",
  "batch-photo",
  "measurement-photo",
  "shipment-photo",
  "acceptance-proof",
  "receipt-proof",
  "cost-proof",
];
const attachmentFields =
  'id,filename,mime_type AS "mimeType",size_bytes::integer AS size,created_at AS "createdAt"';
function view(row: Record<string, unknown>) {
  return { ...row, downloadUrl: "/api/v1/attachments/" + row.id + "/download" };
}

async function authorize(
  client: Pick<PoolClient, "query">,
  user: User,
  kind: string,
  id: string,
  write: boolean,
) {
  if (!kinds.includes(kind)) throw new BadRequestException("附件类型无效");
  checkId(id);
  const finance = kind === "receipt-proof" || kind === "cost-proof";
  const stock = kind === "batch-photo" || kind === "measurement-photo";
  const field =
    stock || kind === "shipment-photo" || kind === "acceptance-proof";
  const writeRole = finance ? "finance" : field ? "nursery" : "sales";
  if (write && user.role !== "admin" && user.role !== writeRole)
    throw new ForbiddenException("无权上传该附件");
  if (
    (user.role === "nursery" && !field) ||
    (user.role === "sales" && finance) ||
    (user.role === "finance" && kind === "project")
  )
    throw new ForbiddenException("无权访问该附件");
  let query: string;
  if (stock)
    query =
      kind === "batch-photo"
        ? "SELECT id FROM batches WHERE id=$1"
        : "SELECT id FROM measurements WHERE id=$1";
  else {
    const base =
      kind === "project"
        ? "FROM projects p WHERE p.id=$1"
        : kind === "acceptance-proof"
          ? "FROM shipment_lines l JOIN shipments s ON s.id=l.shipment_id JOIN orders o ON o.id=s.order_id JOIN projects p ON p.id=o.project_id WHERE l.id=$1"
          : kind === "shipment-photo"
            ? "FROM shipments s JOIN orders o ON o.id=s.order_id JOIN projects p ON p.id=o.project_id WHERE s.id=$1"
            : "FROM orders o JOIN projects p ON p.id=o.project_id WHERE o.id=$1";
    query = "SELECT p.id " + base;
    if (user.role === "sales") query += " AND p.owner_id=$2";
  }
  const params = user.role === "sales" && !stock ? [id, user.id] : [id];
  if (!(await client.query(query, params)).rowCount)
    throw new NotFoundException("找不到附件所属记录");
}

async function validateFile(kind: string, file?: Express.Multer.File) {
  if (!file || !file.size || file.size > byteLimit || !file.buffer)
    throw new BadRequestException("请选择 8 MB 以内的文件");
  if (kind === "project") {
    if (
      file.size > 1024 * 1024 ||
      !file.originalname.toLowerCase().endsWith(".csv")
    )
      throw new BadRequestException("询价原文须为 1 MB 以内的 UTF-8 CSV 文件");
    try {
      const csv = new TextDecoder("utf-8", { fatal: true }).decode(file.buffer);
      if (!csv.trim() || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(csv))
        throw new Error();
    } catch {
      throw new BadRequestException("CSV 文件内容无效");
    }
    return "text/csv";
  }
  if (file.buffer.subarray(0, 5).toString() === "%PDF-") {
    if (["batch-photo", "measurement-photo", "shipment-photo"].includes(kind))
      throw new BadRequestException("照片须为 JPEG 或 PNG");
    try {
      const document = await PDFDocument.load(file.buffer);
      if (!document.getPageCount()) throw new Error();
    } catch {
      throw new BadRequestException("PDF 文件无效或已加密");
    }
    return "application/pdf";
  }
  try {
    const decoder = sharp(file.buffer, {
      limitInputPixels: 24_000_000,
      failOn: "error",
    });
    const meta = await decoder.metadata();
    if (
      !["jpeg", "png"].includes(meta.format ?? "") ||
      !meta.width ||
      !meta.height ||
      (meta.pages ?? 1) > 1
    )
      throw new Error();
    await decoder.stats(); // Decode pixels, so truncated images cannot pass a header-only check.
    return meta.format === "jpeg" ? "image/jpeg" : "image/png";
  } catch {
    throw new BadRequestException("JPEG 或 PNG 照片无效，或超过 2400 万像素");
  }
}

function directory() {
  if (!process.env.ATTACHMENT_DIR) throw new Error("ATTACHMENT_DIR 未配置");
  return resolve(process.env.ATTACHMENT_DIR);
}

@Controller("attachments")
export class AttachmentsController {
  // Declare the download route first; otherwise /:kind/:ownerId would capture it.
  @Get(":id/download")
  async download(
    @Req() req: IdentityRequest,
    @Res() res: Response,
    @Param("id") id: string,
  ) {
    checkId(id);
    const {
      rows: [row],
    } = await pool.query(
      "SELECT kind,owner_id,storage_key,filename,mime_type,checksum FROM attachment WHERE id=$1",
      [id],
    );
    if (!row) throw new NotFoundException("找不到附件");
    await authorize(pool, req.user, row.kind, row.owner_id, false);
    const bytes = await readFile(join(directory(), row.storage_key));
    if (createHash("sha256").update(bytes).digest("hex") !== row.checksum)
      throw new Error("附件校验失败");
    res.setHeader("Content-Type", row.mime_type);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    res.setHeader(
      "Content-Disposition",
      "attachment; filename*=UTF-8''" +
        encodeURIComponent(row.filename).replace(
          /['()*]/g,
          (c) => "%" + c.charCodeAt(0).toString(16),
        ),
    );
    res.send(bytes);
  }

  @Get(":kind/:ownerId")
  async list(
    @Req() req: IdentityRequest,
    @Param("kind") kind: string,
    @Param("ownerId") id: string,
  ) {
    await authorize(pool, req.user, kind, id, false);
    return (
      await pool.query(
        "SELECT " +
          attachmentFields +
          " FROM attachment WHERE kind=$1 AND owner_id=$2 ORDER BY created_at,id",
        [kind, id],
      )
    ).rows.map(view);
  }

  @Post(":kind/:ownerId")
  @UseInterceptors(
    FileInterceptor("file", {
      limits: { fileSize: byteLimit, files: 1, fields: 0, parts: 2 },
    }),
  )
  async upload(
    @Req() req: IdentityRequest,
    @Param("kind") kind: string,
    @Param("ownerId") id: string,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    await authorize(pool, req.user, kind, id, true);
    const mime = await validateFile(kind, file);
    if (!file) throw new BadRequestException("请选择文件");
    const key = randomUUID();
    const dir = directory();
    // Multipart parsers expose latin1 header bytes. Preserve already-decoded Unicode as supplied.
    let original = file.originalname;
    if (/^[\x00-\xff]*$/.test(original)) {
      try {
        original = new TextDecoder("utf-8", { fatal: true }).decode(
          Buffer.from(original, "latin1"),
        );
      } catch {
        /* native single-byte filename */
      }
    }
    const filename =
      basename(original.replace(/\\/g, "/"))
        .replace(/[\x00-\x1f\x7f]/g, "")
        .slice(0, 180) || "附件";
    const checksum = createHash("sha256").update(file.buffer).digest("hex");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, key);
    await writeFile(path, file.buffer, { flag: "wx", mode: 0o600 });
    try {
      return await transaction(async (client) => {
        await authorize(client, req.user, kind, id, true);
        const {
          rows: [row],
        } = await client.query(
          `INSERT INTO attachment(kind,owner_id,filename,mime_type,size_bytes,checksum,storage_key,uploaded_by)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ` + attachmentFields,
          [kind, id, filename, mime, file.size, checksum, key, req.user.id],
        );
        await audit(client, req.user, "attachment-uploaded", kind, id, {
          attachmentId: row.id,
          filename,
          size: file.size,
        });
        return view(row);
      });
    } catch (error) {
      await rm(path, { force: true });
      throw error;
    }
  }
}
