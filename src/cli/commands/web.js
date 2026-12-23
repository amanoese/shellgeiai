export async function runWebCommand({ host, port }) {
  const { startWebServer } = await import("../../web/server.js");
  const server = await startWebServer({ host, port });
  if (!server.loopback) {
    console.warn("【警告】Web UI に認証はありません。信頼できるネットワークでのみ使用してください。");
  }
  console.log(`ShellGeiAI Web  ${server.url}  (Ctrl+C to stop)`);
  const shutdown = async () => {
    process.off("SIGINT", shutdown);
    process.off("SIGTERM", shutdown);
    await server.close();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}
