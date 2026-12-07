import { useState } from "react";
import { Alert, Button, Modal, Space } from "antd";
import { api } from "../../app/api";
import { Grid, post, textColumn, type Row } from "./forms";
export function CsvImport({
  project,
  onClose,
  onSaved,
}: {
  project: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [file, setFile] = useState<File>(),
    [text, setText] = useState(""),
    [preview, setPreview] = useState<Row[]>(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [archived, setArchived] = useState(false);
  return (
    <Modal
      open
      title="导入询价清单"
      footer={null}
      onCancel={() => {
        if (!busy) onClose();
      }}
      width={780}
      maskClosable={false}
    >
      <Space direction="vertical" style={{ width: "100%" }}>
        <a href="/api/v1/sales/inquiry-template">下载 UTF-8 CSV 模板</a>
        <label>
          询价原始附件{" "}
          <input
            type="file"
            accept=".csv,text/csv"
            disabled={busy}
            onChange={async (e) => {
              const f = e.target.files?.[0];
              setFile(f);
              setPreview(undefined);
              setError("");
              setArchived(false);
              setBusy(true);
              try {
                if (f) {
                  const t = await f.text();
                  setText(t);
                  setPreview(
                    await post<Row[]>(
                      "/sales/projects/" + project + "/csv-preview",
                      { csv: t },
                    ),
                  );
                }
              } catch (x) {
                setError((x as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          />
        </label>
        {preview && (
          <Grid
            rows={preview}
            columns={[
              textColumn("行号", "source_row"),
              textColumn("原文", "raw_text"),
              {
                title: "待确认字段",
                render: (_: unknown, r: Row) =>
                  r.invalid.join("、") || "字段完整",
              },
            ]}
          />
        )}
        {error && <Alert type="error" message={error} />}
        <Button
          type="primary"
          disabled={!preview || !file}
          loading={busy}
          onClick={async () => {
            setBusy(true);
            setError("");
            try {
              if (!archived) {
                const form = new FormData();
                form.append("file", file!);
                await api("/attachments/project/" + project, {
                  method: "POST",
                  body: form,
                });
                setArchived(true);
              }
              await post("/sales/projects/" + project + "/inquiries", {
                csv: text,
              });
              onSaved();
            } catch (x) {
              setError((x as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          保存原件与待确认询价行
        </Button>
      </Space>
    </Modal>
  );
}
