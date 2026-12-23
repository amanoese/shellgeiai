export async function runWebCommand({ port }) {
  const { startWebServer } = await import("../../web/server.js");
  const server = await startWebServer({ port });
  console.log(`ShellGeiAI Web  ${server.url}  (Ctrl+C to stop)`);
  const shutdown = async () => {
    process.off("SIGINT", shutdown);
    process.off("SIGTERM", shutdown);
    await server.close();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}
