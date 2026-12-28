// What a run has open: its temporary folders and the agents it started. Stopping halfway closes all of it.
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const folders = new Set<string>();
const agents = new Set<ChildProcess>();

export function openFolder(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  folders.add(dir);
  return dir;
}

export function closeFolder(dir: string) {
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  folders.delete(dir);
}

export function started<T extends ChildProcess>(child: T): T {
  agents.add(child);
  child.once("close", () => agents.delete(child));
  return child;
}

export function closeAll() {
  for (const c of agents) c.kill("SIGKILL");
  for (const d of folders) closeFolder(d);
}
