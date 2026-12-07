import { useState } from "react";
import { Alert, Button, Space, Spin } from "antd";
import { api } from "../../app/api";
import { Grid, Row, Section, useRecord } from "../sales/forms";

export function EvidenceFiles({
  orderId,
  kind,
  canWrite,
}: {
  orderId: string;
  kind: "receipt-proof" | "cost-proof";
  canWrite: boolean;
}) {
  const path = "/attachments/" + kind + "/" + orderId;
  const { data, loading, error, reload } = useRecord(
    () => api<Row[]>(path),
    path,
  );
  const [file, setFile] = useState<File>(),
    [saving, setSaving] = useState(false),
    [issue, setIssue] = useState(""),
    [uploaded, setUploaded] = useState("");
  const title = kind === "receipt-proof" ? "到账凭证" : "费用凭证";
  return (
    <Section title={title}>
      <Grid
        rows={data ?? []}
        columns={[
          {
            title: "文件",
            render: (_: unknown, r: Row) => (
              <a href={r.downloadUrl}>{r.filename}</a>
            ),
          },
        ]}
      />
      {loading && <Spin />}
      {(error || issue) && <Alert type="error" message={error || issue} />}
      {canWrite && (
        <Space wrap>
          <label>
            {"选择" + title}{" "}
            <input
              type="file"
              accept=".jpg,.jpeg,.png,.pdf"
              disabled={saving}
              onChange={(e) => {
                setFile(e.target.files?.[0]);
                setUploaded("");
              }}
            />
          </label>
          <Button
            disabled={!file}
            loading={saving}
            onClick={async () => {
              if (!file) return;
              setSaving(true);
              setIssue("");
              const body = new FormData();
              body.append("file", file);
              try {
                await api(path, { method: "POST", body });
                setUploaded(file.name + " 已保存");
                setFile(undefined);
                reload();
              } catch (e) {
                setIssue((e as Error).message);
              } finally {
                setSaving(false);
              }
            }}
          >
            上传
          </Button>
        </Space>
      )}
      {uploaded && <p role="status">{uploaded}</p>}
    </Section>
  );
}
