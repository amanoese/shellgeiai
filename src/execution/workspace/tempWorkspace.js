import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createWorkingDirectory } from "../../shared/fs.js";

export async function withTempWorkspace(files, execute) {
  const root = await createWorkingDirectory();
  try {
    // Keep the parent private. Only the input directory is mounted for the non-root runner.
    const cwd = path.join(root, "input");
    await mkdir(cwd);
    await chmod(cwd, 0o755);
    for (const { name, content } of files) {
      if (!/^[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+$/.test(name)) throw new Error("Invalid input filename.");
      const file = path.join(cwd, name);
      await writeFile(file, content, { flag: "wx" });
      await chmod(file, 0o644);
    }
    return await execute(cwd);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
