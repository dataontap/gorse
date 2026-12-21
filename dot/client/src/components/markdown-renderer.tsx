import React, { type ReactNode } from "react";
import { Separator } from "@/components/ui/separator";

function renderInline(text: string): ReactNode[] {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*)/).map((part, index) => {
    if (part.startsWith("`") && part.endsWith("`")) {
      return <code key={index} className="rounded bg-muted px-1.5 py-0.5 text-xs font-mono">{part.slice(1, -1)}</code>;
    }
    if (part.startsWith("**") && part.endsWith("**")) {
      return <strong key={index} className="font-semibold text-foreground">{part.slice(2, -2)}</strong>;
    }
    return part;
  });
}

/**
 * Small markdown renderer used for repository README content. It intentionally
 * handles presentation-only markdown and never turns README links into
 * executable controls on operational surfaces.
 */
export function MarkdownRenderer({ content }: { content: string }) {
  const lines = content.trim().split("\n");
  const elements: ReactNode[] = [];
  let inCode = false;
  let codeLines: string[] = [];
  let inTable = false;
  let tableRows: string[][] = [];
  let tableKey = 0;

  const flushTable = () => {
    if (tableRows.length > 0) {
      const headerRow = tableRows[0];
      const dataRows = tableRows.slice(2);
      elements.push(
        <div key={`table-${tableKey++}`} className="my-4 overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-border">
                {headerRow.map((cell, index) => (
                  <th key={index} className="bg-muted/50 p-2 text-left font-semibold text-foreground">{cell.trim()}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {dataRows.map((row, rowIndex) => (
                <tr key={rowIndex} className="border-b border-border/50">
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex} className="p-2 text-muted-foreground">
                      {cell.trim().startsWith("`")
                        ? <code className="rounded bg-muted px-1.5 py-0.5 text-xs font-mono">{cell.trim().replace(/`/g, "")}</code>
                        : cell.trim()}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      tableRows = [];
      inTable = false;
    }
  };

  lines.forEach((line, index) => {
    if (line.startsWith("```")) {
      if (inCode) {
        elements.push(
          <pre key={`code-${index}`} className="my-3 overflow-x-auto rounded-lg bg-slate-900 p-4 text-sm text-green-400 dark:bg-slate-950">
            <code>{codeLines.join("\n")}</code>
          </pre>,
        );
        codeLines = [];
        inCode = false;
      } else {
        flushTable();
        inCode = true;
      }
      return;
    }
    if (inCode) {
      codeLines.push(line);
      return;
    }
    if (line.startsWith("|")) {
      if (!inTable) {
        flushTable();
        inTable = true;
      }
      tableRows.push(line.split("|").filter((_, cellIndex, cells) => cellIndex > 0 && cellIndex < cells.length - 1));
      return;
    } else if (inTable) {
      flushTable();
    }
    if (line.startsWith("## ")) {
      elements.push(<h2 key={index} className="mb-4 mt-8 text-2xl font-bold text-foreground">{line.slice(3)}</h2>);
    } else if (line.startsWith("### ")) {
      elements.push(<h3 key={index} className="mb-3 mt-6 text-xl font-semibold text-foreground">{line.slice(4)}</h3>);
    } else if (line.startsWith("#### ")) {
      elements.push(<h4 key={index} className="mb-2 mt-4 text-lg font-medium text-foreground">{line.slice(5)}</h4>);
    } else if (line.startsWith("---")) {
      elements.push(<Separator key={index} className="my-6" />);
    } else if (line.startsWith("> ")) {
      elements.push(<div key={index} className="my-3 border-l-4 border-blue-500 bg-blue-50 p-3 text-sm text-muted-foreground dark:bg-blue-950/30">{renderInline(line.slice(2))}</div>);
    } else if (line.startsWith("- [ ] ")) {
      elements.push(<div key={index} className="flex items-center gap-2 py-1"><div className="h-4 w-4 rounded border border-muted-foreground" /><span className="text-sm text-muted-foreground">{renderInline(line.slice(6))}</span></div>);
    } else if (line.startsWith("- ")) {
      elements.push(<div key={index} className="ml-4 flex items-start gap-2 py-0.5"><span className="mt-1.5 text-muted-foreground">•</span><span className="text-sm text-muted-foreground">{renderInline(line.slice(2))}</span></div>);
    } else if (line.trim()) {
      elements.push(<p key={index} className="my-2 text-sm leading-relaxed text-muted-foreground">{renderInline(line)}</p>);
    }
  });

  if (inCode && codeLines.length > 0) {
    elements.push(<pre key="code-final" className="my-3 overflow-x-auto rounded-lg bg-slate-900 p-4 text-sm text-green-400 dark:bg-slate-950"><code>{codeLines.join("\n")}</code></pre>);
  }
  flushTable();
  return <div className="space-y-0">{elements}</div>;
}

export default MarkdownRenderer;