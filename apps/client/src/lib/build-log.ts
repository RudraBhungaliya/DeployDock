export type LogLine = { number: number; text: string; level: "info" | "warn" | "error" };

/** Splits an archived log into lines, keeping those that contain `query`. */
export function filterLog(text: string, query = ""): LogLine[] {
  const needle = query.trim().toLowerCase();
  const lines: LogLine[] = [];
  text.replace(/\n$/, "").split("\n").forEach((line, index) => {
    if (needle && !line.toLowerCase().includes(needle)) return;
    // The worker writes "[time] [stage] [level] message".
    const level = /^\[[^\]]*\] \[[^\]]*\] \[(error|warn)\]/.exec(line)?.[1];
    lines.push({ number: index, text: line, level: (level as LogLine["level"]) || "info" });
  });
  return lines;
}
