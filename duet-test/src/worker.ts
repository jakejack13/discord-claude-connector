import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// This server is public while it is deployed. It has no Discord access and no secrets.
const mcp = createMcpHandler(() => {
  const server = new McpServer({ name: "duet-test", version: "0.0.0" });
  server.registerTool(
    "get_test_code",
    {
      title: "Get test code",
      description: "Returns a new random code. Use it when asked for the connector test code.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const code = crypto.randomUUID().slice(0, 8);
      // Matching this line in the logs to Claude's answer proves the call was real.
      console.log(`get_test_code returned ${code}`);
      return { content: [{ type: "text", text: code }] };
    },
  );
  return server;
});

export default {
  fetch(request: Request) {
    if (new URL(request.url).pathname !== "/mcp") return new Response("Not found", { status: 404 });
    return mcp.fetch(request);
  },
};
