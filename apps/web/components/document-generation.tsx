"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/icon";
import { ApiError, request, requestFile } from "@/lib/api";
import "./document-generation.css";

type Format = "pdf" | "word" | "sheets";
type Kind = "document" | "spreadsheet";
type DocumentSection = { heading: string; paragraphs: string[] };
type DocumentTable = { heading: string; columns: string[]; rows: string[][] };
type GeneratedDocument = {
  kind: "document"; title: string; subtitle: string; introduction: string;
  sections: DocumentSection[]; tables: DocumentTable[]; conclusion: string;
};
type GeneratedSheet = { name: string; description: string; columns: string[]; rows: (string | number | boolean | null)[][] };
type GeneratedSpreadsheet = {
  kind: "spreadsheet"; title: string; description: string; sheets: GeneratedSheet[]; notes: string[];
};
type Output = GeneratedDocument | GeneratedSpreadsheet;
const formats: { id: Format; title: string; copy: string; icon: "file" | "download" | "chart" }[] = [
  { id: "pdf", title: "PDF document", copy: "A polished print ready PDF", icon: "file" },
  { id: "word", title: "Word document", copy: "An editable Microsoft Word file", icon: "download" },
  { id: "sheets", title: "Google Sheets", copy: "A workbook you can import into Sheets", icon: "chart" },
];
const starterPrompt = {
  pdf: "Create a professional project proposal with an executive summary, objectives, timeline, risks, and a realistic budget table.",
  word: "Write a complete professional report with a clear summary, organized sections, and a practical recommendations section.",
  sheets: "Create a monthly household budget worksheet with categories, planned and actual spending, remaining budget, and a notes sheet.",
};

function keyed<T>(items: T[], identity: (item: T) => string) {
  const counts = new Map<string, number>();
  return items.map((item) => {
    const value = identity(item);
    const count = counts.get(value) ?? 0;
    counts.set(value, count + 1);
    return { item, key: `${value}:${count}` };
  });
}

function safeHtml(value: string) {
  return value.replace(/[&<>"']/gu, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character] ?? character);
}

function printableDocument(document: GeneratedDocument) {
  const sections = document.sections.map((item) => (
    `<section><h2>${safeHtml(item.heading)}</h2>${item.paragraphs.map((paragraph) => `<p>${safeHtml(paragraph)}</p>`).join("")}</section>`
  )).join("");
  const tables = document.tables.map((table) => (
    `<section><h2>${safeHtml(table.heading)}</h2><table><thead><tr>${table.columns.map((heading) => `<th>${safeHtml(heading)}</th>`).join("")}</tr></thead><tbody>${table.rows.map((row) => `<tr>${row.map((cell) => `<td>${safeHtml(cell)}</td>`).join("")}</tr>`).join("")}</tbody></table></section>`
  )).join("");
  const introduction = document.introduction ? `<p class="intro">${safeHtml(document.introduction)}</p>` : "";
  const subtitle = document.subtitle ? `<p class="subtitle">${safeHtml(document.subtitle)}</p>` : "";
  const conclusion = document.conclusion ? `<section><h2>Conclusion</h2><p>${safeHtml(document.conclusion)}</p></section>` : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${safeHtml(document.title)}</title><link rel="stylesheet" href="/generated-document-print.css"></head><body><header><h1>${safeHtml(document.title)}</h1>${subtitle}</header>${introduction}${sections}${tables}${conclusion}<footer class="brand">Prepared with Personal AI Assistant</footer></body></html>`;
}

function saveDownload(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = window.document.createElement("a");
  link.href = url;
  link.download = name;
  link.style.display = "none";
  window.document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function DocumentGenerator({ initialFormat, onClose }: { initialFormat: Format; onClose: () => void }) {
  const [format, setFormat] = useState(initialFormat);
  const [prompt, setPrompt] = useState(starterPrompt[initialFormat]);
  const [output, setOutput] = useState<Output | null>(null);
  const [generating, setGenerating] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const trigger = window.document.activeElement;
    element.showModal();
    promptRef.current?.focus();
    return () => {
      element.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, []);

  function changeFormat(next: Format) {
    setFormat(next);
    setOutput((current) => current?.kind === (next === "sheets" ? "spreadsheet" : "document") ? current : null);
    setError("");
  }

  async function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = prompt.trim();
    if (generating || value.length < 12) return;
    setGenerating(true);
    setError("");
    setOutput(null);
    try {
      const kind: Kind = format === "sheets" ? "spreadsheet" : "document";
      const result = await request<Output>("/tools/document-generation/generate", {
        method: "POST",
        body: JSON.stringify({ kind, prompt: value }),
      });
      if (result.kind !== kind) throw new ApiError("The AI returned the wrong document format. Please try again.", 502);
      setOutput(result);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The document could not be generated. Please try again.");
    } finally { setGenerating(false); }
  }

  function exportPdf(document: GeneratedDocument) {
    const popup = window.open("", "_blank");
    if (!popup) {
      setError("Allow popups for this site to open the print ready document and save it as PDF.");
      return;
    }
    popup.opener = null;
    let printScheduled = false;
    const print = () => {
      if (printScheduled) return;
      printScheduled = true;
      window.setTimeout(() => { if (!popup.closed) popup.print(); }, 120);
    };
    popup.document.open();
    popup.document.write(printableDocument(document));
    popup.document.close();
    popup.addEventListener("afterprint", () => popup.close(), { once: true });
    const stylesheet = popup.document.querySelector<HTMLLinkElement>('link[rel="stylesheet"]');
    if (!stylesheet || stylesheet.sheet) print();
    else {
      stylesheet.addEventListener("load", print, { once: true });
      stylesheet.addEventListener("error", print, { once: true });
      window.setTimeout(print, 4000);
    }
  }

  async function exportFile() {
    if (!output || exporting) return;
    if (output.kind === "document" && format === "pdf") {
      exportPdf(output);
      return;
    }
    setExporting(true);
    setError("");
    try {
      if (output.kind === "document") {
        saveDownload(await requestFile("/tools/document-generation/export/word", { document: output }),
          `${output.title.replace(/[^\p{L}\p{N}._-]+/gu, "-").slice(0, 72) || "document"}.docx`);
      } else {
        saveDownload(await requestFile("/tools/document-generation/export/spreadsheet", { spreadsheet: output }),
          `${output.title.replace(/[^\p{L}\p{N}._-]+/gu, "-").slice(0, 72) || "workbook"}.xlsx`);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The file could not be exported. Please try again.");
    } finally { setExporting(false); }
  }

  return <dialog ref={dialog} className="document-generation-overlay" aria-labelledby="document-generation-title"
    onCancel={(event) => { event.preventDefault(); if (!generating && !exporting) onClose(); }}>
    <button type="button" className="image-generation-scrim" aria-label="Close document generator" disabled={generating || exporting} onClick={onClose} />
    <section className="document-generation-dialog">
      <header className="document-generation-header"><div className="document-generation-heading">
        <span className="dialog-mark"><Icon name={format === "sheets" ? "chart" : "file"} size={22} /></span>
        <h2 id="document-generation-title">AI document generator</h2>
        <p>Turn your instructions into a polished document or structured workbook.</p>
      </div><button type="button" className="image-generation-close" aria-label="Close document generator" disabled={generating || exporting} onClick={onClose}><Icon name="close" /></button></header>
      <fieldset className="document-generation-formats" aria-label="Choose output format">
        {formats.map((item) => <button key={item.id} type="button" className={format === item.id ? "selected" : ""} aria-pressed={format === item.id} onClick={() => changeFormat(item.id)}>
          <span className="tool-icon"><Icon name={item.icon} size={19} /></span><span><strong>{item.title}</strong><small>{item.copy}</small></span>
        </button>)}
      </fieldset>
      <form className="document-generation-prompt" onSubmit={(event) => void generate(event)}>
        <label htmlFor="document-generation-instructions">What would you like to create?</label>
        <textarea ref={promptRef} id="document-generation-instructions" minLength={12} maxLength={12_000} required rows={4}
          value={prompt} onChange={(event) => setPrompt(event.target.value)}
          placeholder="Describe the subject, audience, key details, structure, and source information to include." />
        <div className="document-generation-form-footer"><span>{prompt.length.toLocaleString()} / 12,000 characters</span>
          <button className="button button-primary" type="submit" disabled={generating || exporting || prompt.trim().length < 12}>
            {generating ? "Creating…" : output ? "Regenerate" : format === "sheets" ? "Generate workbook" : "Generate document"}
          </button></div>
      </form>
      {error && <p className="notice notice-error document-generation-error" role="alert">{error}</p>}
      {generating && <p className="document-generation-loading" role="status" aria-live="polite"><span className="spinner" />Creating your file from the details you supplied…</p>}
      {output && <section className="document-generation-result" aria-label="Generated preview">
        {output.kind === "document" ? <article className="document-preview">
          <h3>{output.title}</h3>{output.subtitle && <p className="document-preview-subtitle">{output.subtitle}</p>}
          {output.introduction && <p className="document-preview-intro">{output.introduction}</p>}
          {keyed(output.sections, (section) => section.heading).map(({ item: section, key }) => <section key={key}><h4>{section.heading}</h4>{keyed(section.paragraphs, (paragraph) => paragraph).map(({ item, key: paragraphKey }) => <p key={paragraphKey}>{item}</p>)}</section>)}
          {keyed(output.tables, (table) => table.heading).map(({ item: table, key }) => <section key={key}><h4>{table.heading}</h4><div className="document-preview-table-wrap"><table><thead><tr>{keyed(table.columns, (column) => column).map(({ item, key: columnKey }) => <th key={columnKey}>{item}</th>)}</tr></thead>
            <tbody>{keyed(table.rows, (row) => JSON.stringify(row)).map(({ item: row, key: rowKey }) => <tr key={rowKey}>{keyed(row, (cell) => cell).map(({ item, key: cellKey }) => <td key={cellKey}>{item}</td>)}</tr>)}</tbody></table></div></section>)}
          {output.conclusion && <section><h4>Conclusion</h4><p>{output.conclusion}</p></section>}
        </article> : <div className="workbook-preview"><h3>{output.title}</h3><p>{output.description}</p>
          <div className="workbook-sheet-tabs">{keyed(output.sheets, (sheet) => sheet.name).map(({ item: sheet, key }) => <span key={key}><Icon name="grid" size={14} />{sheet.name}<small>{sheet.rows.length} rows</small></span>)}</div>
          {keyed(output.sheets, (sheet) => sheet.name).map(({ item: sheet, key }) => <section key={key}><h4>{sheet.name}</h4>{sheet.description && <p>{sheet.description}</p>}
            <div className="document-preview-table-wrap"><table><thead><tr>{keyed(sheet.columns, (column) => column).map(({ item, key: columnKey }) => <th key={columnKey}>{item}</th>)}</tr></thead>
              <tbody>{keyed(sheet.rows, (row) => JSON.stringify(row)).map(({ item: row, key: rowKey }) => <tr key={rowKey}>{keyed(row, (value) => String(value)).map(({ item, key: cellKey }) => <td key={cellKey}>{item === null ? "" : String(item)}</td>)}</tr>)}</tbody></table></div></section>)}
          {output.notes.length > 0 && <section className="workbook-notes"><h4>Notes and assumptions</h4><ul>{keyed(output.notes, (note) => note).map(({ item, key }) => <li key={key}>{item}</li>)}</ul></section>}
        </div>}
        <div className="document-generation-downloads">
          <button className="button document-generation-download" type="button" disabled={exporting || (format === "sheets" && output.kind !== "spreadsheet") || (format !== "sheets" && output.kind !== "document")}
            onClick={() => void exportFile()}><Icon name="download" size={16} />{exporting ? "Preparing file…" : format === "pdf" ? "Print or save as PDF" : format === "word" ? "Download Word document" : "Download Google Sheets workbook"}</button>
          {format === "sheets" && output.kind === "spreadsheet" && <a href="https://docs.google.com/spreadsheets/u/0/" target="_blank" rel="noreferrer">
            Open Google Sheets<Icon name="arrowUpRight" size={14} />
          </a>}
        </div>
        {format === "sheets" && output.kind === "spreadsheet" && <p className="document-generation-sheets-note">Download the workbook, then in Google Sheets choose File → Import → Upload to bring in every worksheet.</p>}
      </section>}
      <p className="document-generation-privacy"><Icon name="shield" size={15} />Files are created when you request them and are not added to your saved chats.</p>
    </section>
  </dialog>;
}
