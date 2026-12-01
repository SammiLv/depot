"use client";

import { useState } from "react";

export function DraftTemplateSelect({ templates, className }: {
  templates: Array<{ id: string; name: string; version: number; configRevision: number }>;
  className: string;
}) {
  const [id, setId] = useState(templates[0]?.id ?? "");
  const selected = templates.find((row) => row.id === id) ?? templates[0];
  return <>
    <select name="templateVersionId" required className={className} value={selected?.id ?? ""} onChange={(event) => setId(event.target.value)}>
      {templates.map((row) => <option key={row.id} value={row.id}>{row.name} V{row.version}</option>)}
    </select>
    <input type="hidden" name="expectedRevision" value={selected?.configRevision ?? ""}/>
  </>;
}
