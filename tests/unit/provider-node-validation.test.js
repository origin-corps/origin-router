import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { removeTempDir } from "../helpers/tempCleanup.js";
import {
  resolveOpenAICompatibleApiType,
  getTargetFormat,
} from "open-sse/services/provider.js";
import { validateAndNormalizeBaseUrl } from "@/lib/providerNodeValidation.js";

const originalDataDir = process.env.DATA_DIR;

function jsonRequest(url, method, body) {
  return new Request(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function spyOnOutboundNetwork() {
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
    throw new Error("Unexpected outbound fetch call during validation");
  });
  const httpRequestSpy = vi.spyOn(http, "request").mockImplementation(() => {
    throw new Error("Unexpected outbound http.request call during validation");
  });
  const httpGetSpy = vi.spyOn(http, "get").mockImplementation(() => {
    throw new Error("Unexpected outbound http.get call during validation");
  });
  const httpsRequestSpy = vi.spyOn(https, "request").mockImplementation(() => {
    throw new Error("Unexpected outbound https.request call during validation");
  });
  const httpsGetSpy = vi.spyOn(https, "get").mockImplementation(() => {
    throw new Error("Unexpected outbound https.get call during validation");
  });

  return {
    fetchSpy,
    assertZeroNetworkCalls() {
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(httpRequestSpy).not.toHaveBeenCalled();
      expect(httpGetSpy).not.toHaveBeenCalled();
      expect(httpsRequestSpy).not.toHaveBeenCalled();
      expect(httpsGetSpy).not.toHaveBeenCalled();
    },
  };
}

async function setupRouteContext() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "originrouter-provider-node-validation-"));
  process.env.DATA_DIR = tempDir;
  vi.resetModules();
  vi.doMock("next/server", () => ({
    NextResponse: {
      json(body, init = {}) {
        return new Response(JSON.stringify(body), {
          status: init.status || 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    },
  }));

  const nodesRoute = await import("@/app/api/provider-nodes/route.js");
  const nodeByIdRoute = await import("@/app/api/provider-nodes/[id]/route.js");
  const validateRoute = await import("@/app/api/provider-nodes/validate/route.js");
  const providersRoute = await import("@/app/api/providers/route.js");
  const models = await import("@/models/index.js");

  return {
    createNode: nodesRoute.POST,
    listNodes: nodesRoute.GET,
    updateNode: nodeByIdRoute.PUT,
    validateNode: validateRoute.POST,
    createConnection: providersRoute.POST,
    getProviderConnections: models.getProviderConnections,
    getProviderNodeById: models.getProviderNodeById,
    cleanup() {
      removeTempDir(tempDir);
    },
  };
}

describe("provider-node validation and normalization", () => {
  let cleanup = () => {};

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.doUnmock("next/server");
    vi.restoreAllMocks();
    vi.resetModules();
    cleanup();
    cleanup = () => {};
    if (originalDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = originalDataDir;
  });

  describe("invalid endpoint configurations and secret-free errors", () => {
    it("rejects empty, whitespace-only, and non-string names and prefixes without outbound calls", async () => {
      const ctx = await setupRouteContext();
      cleanup = ctx.cleanup;
      const network = spyOnOutboundNetwork();

      for (const badName of ["", "   ", "\t\n", null, 123]) {
        const res = await ctx.createNode(
          jsonRequest("https://originrouter.local/api/provider-nodes", "POST", {
            name: badName,
            prefix: "custom",
            type: "openai-compatible",
            apiType: "chat",
            baseUrl: "https://api.openai.com/v1",
          })
        );
        expect(res.status).toBe(400);
        const body = await res.json();
        expect(body.error).toBe("Name is required");
      }

      for (const badPrefix of ["", "   ", "\n", null, 42]) {
        const res = await ctx.createNode(
          jsonRequest("https://originrouter.local/api/provider-nodes", "POST", {
            name: "Valid Node",
            prefix: badPrefix,
            type: "openai-compatible",
            apiType: "chat",
            baseUrl: "https://api.openai.com/v1",
          })
        );
        expect(res.status).toBe(400);
        const body = await res.json();
        expect(body.error).toBe("Prefix is required");
      }

      network.assertZeroNetworkCalls();
    });

    it("rejects unsupported node types and apiType values on create, update, and validate", async () => {
      const ctx = await setupRouteContext();
      cleanup = ctx.cleanup;
      const network = spyOnOutboundNetwork();

      const invalidTypeRes = await ctx.createNode(
        jsonRequest("https://originrouter.local/api/provider-nodes", "POST", {
          name: "Bad Type",
          prefix: "bt",
          type: "gemini-compatible",
          apiType: "chat",
          baseUrl: "https://api.openai.com/v1",
        })
      );
      expect(invalidTypeRes.status).toBe(400);
      expect((await invalidTypeRes.json()).error).toBe("Invalid provider node type");

      for (const badApiType of ["", "   ", "completions", "messages", "graphql", null, 123]) {
        const res = await ctx.createNode(
          jsonRequest("https://originrouter.local/api/provider-nodes", "POST", {
            name: "OpenAI Bad ApiType",
            prefix: "oba",
            type: "openai-compatible",
            apiType: badApiType,
            baseUrl: "https://api.openai.com/v1",
          })
        );
        expect(res.status).toBe(400);
        expect((await res.json()).error).toBe("Invalid OpenAI compatible API type");
      }

      for (const badAnthropicApiType of ["chat", "responses", "", "bogus"]) {
        const res = await ctx.createNode(
          jsonRequest("https://originrouter.local/api/provider-nodes", "POST", {
            name: "Anthropic Bad ApiType",
            prefix: "aba",
            type: "anthropic-compatible",
            apiType: badAnthropicApiType,
            baseUrl: "https://api.anthropic.com/v1",
          })
        );
        expect(res.status).toBe(400);
        expect((await res.json()).error).toBe("Invalid Anthropic compatible API type");
      }

      // Create valid node, then reject unsupported apiType on PUT
      const createdRes = await ctx.createNode(
        jsonRequest("https://originrouter.local/api/provider-nodes", "POST", {
          name: "Valid OpenAI",
          prefix: "voa",
          type: "openai-compatible",
          apiType: "chat",
          baseUrl: "https://api.openai.com/v1",
        })
      );
      const { node } = await createdRes.json();

      const badPutRes = await ctx.updateNode(
        jsonRequest(`https://originrouter.local/api/provider-nodes/${node.id}`, "PUT", {
          name: "Valid OpenAI",
          prefix: "voa",
          apiType: "unsupported-mode",
          baseUrl: "https://api.openai.com/v1",
        }),
        { params: Promise.resolve({ id: node.id }) }
      );
      expect(badPutRes.status).toBe(400);
      expect((await badPutRes.json()).error).toBe("Invalid OpenAI compatible API type");

      // Validate endpoint must also reject unsupported type/apiType before network calls
      const badValidateType = await ctx.validateNode(
        jsonRequest("https://gateway.example.com/api/provider-nodes/validate", "POST", {
          baseUrl: "https://api.openai.com/v1",
          apiKey: "sk-secret-value-123",
          type: "unsupported-type",
        })
      );
      expect(badValidateType.status).toBe(400);
      const badValidateTypeBody = await badValidateType.json();
      expect(badValidateTypeBody.error).toBe("Invalid provider node type");
      expect(JSON.stringify(badValidateTypeBody)).not.toContain("sk-secret-value-123");

      const badValidateApiType = await ctx.validateNode(
        jsonRequest("https://gateway.example.com/api/provider-nodes/validate", "POST", {
          baseUrl: "https://api.openai.com/v1",
          apiKey: "sk-secret-value-123",
          type: "openai-compatible",
          apiType: "graphql",
        })
      );
      expect(badValidateApiType.status).toBe(400);
      const badValidateApiTypeBody = await badValidateApiType.json();
      expect(badValidateApiTypeBody.error).toBe("Invalid OpenAI compatible API type");
      expect(JSON.stringify(badValidateApiTypeBody)).not.toContain("sk-secret-value-123");

      network.assertZeroNetworkCalls();
    });

    it("rejects malformed base URLs (protocol, host, whitespace, garbage) with zero outbound calls", async () => {
      const ctx = await setupRouteContext();
      cleanup = ctx.cleanup;
      const network = spyOnOutboundNetwork();

      const malformedUrls = [
        "",
        "   ",
        "\t\n",
        "not-a-url",
        "api.openai.com/v1",
        "//api.openai.com/v1",
        "https:api.openai.com/v1",
        "ftp://api.openai.com/v1",
        "file:///etc/passwd",
        "javascript:alert(1)",
        "ws://api.openai.com/v1",
        "https://",
        "https:///v1",
        "https://..",
        "https://-invalid.example.com/v1",
        "https://invalid-.example.com/v1",
        "https://foo..bar.example.com/v1",
        "https://api.openai.com./v1",
        "https://api.openai.com:/v1",
        "https://api.openai.com:99999/v1",
        "https://api.openai.com:0/v1",
        "https://api.open ai.com/v1",
        "https://api.openai.com/v1 /models",
        "https://api.\nopenai.com/v1",
        "https://api.openai.com\\v1",
        "https://api.openai.com/v1#fragment",
      ];

      const secretKey = "sk-never-leak-this-token-9876";

      for (const badUrl of malformedUrls) {
        const createRes = await ctx.createNode(
          jsonRequest("https://originrouter.local/api/provider-nodes", "POST", {
            name: "Bad URL Node",
            prefix: "bun",
            type: "openai-compatible",
            apiType: "chat",
            baseUrl: badUrl,
          })
        );
        expect(createRes.status, `POST should reject ${JSON.stringify(badUrl)}`).toBe(400);
        const createBody = await createRes.json();
        expect(createBody.error).toBeTruthy();

        const validateRes = await ctx.validateNode(
          jsonRequest("https://gateway.example.com/api/provider-nodes/validate", "POST", {
            baseUrl: badUrl,
            apiKey: secretKey,
            type: "openai-compatible",
          })
        );
        expect(validateRes.status, `validate should reject ${JSON.stringify(badUrl)}`).toBe(400);
        const validateBody = await validateRes.json();
        expect(validateBody.error).toBeTruthy();
        expect(JSON.stringify(validateBody)).not.toContain(secretKey);
      }

      network.assertZeroNetworkCalls();
    });

    it("never echoes credentials, tokens, or API keys in error responses", async () => {
      const ctx = await setupRouteContext();
      cleanup = ctx.cleanup;
      const network = spyOnOutboundNetwork();

      const embeddedUserSecret = "sk-embedded-secret-456";
      const embeddedPassSecret = "pw-top-secret-789";
      const queryTokenSecret = "tok-query-secret-321";
      const headerApiKey = "sk-header-api-key-000";

      const credentialUrls = [
        `https://${embeddedUserSecret}:${embeddedPassSecret}@api.openai.com/v1`,
        `https://${embeddedUserSecret}@api.openai.com/v1`,
        `https://api.openai.com/v1?api_key=${queryTokenSecret}`,
        headerApiKey,
      ];

      for (const url of credentialUrls) {
        const createRes = await ctx.createNode(
          jsonRequest("https://originrouter.local/api/provider-nodes", "POST", {
            name: "Secret URL Node",
            prefix: "sec",
            type: "openai-compatible",
            apiType: "chat",
            baseUrl: url,
          })
        );
        expect(createRes.status).toBe(400);
        const createPayload = await createRes.text();
        for (const secret of [embeddedUserSecret, embeddedPassSecret, queryTokenSecret, headerApiKey]) {
          expect(createPayload).not.toContain(secret);
        }

        const validateRes = await ctx.validateNode(
          jsonRequest("https://gateway.example.com/api/provider-nodes/validate", "POST", {
            baseUrl: url,
            apiKey: headerApiKey,
            type: "anthropic-compatible",
          })
        );
        expect(validateRes.status).toBe(400);
        const validatePayload = await validateRes.text();
        for (const secret of [embeddedUserSecret, embeddedPassSecret, queryTokenSecret, headerApiKey]) {
          expect(validatePayload).not.toContain(secret);
        }
      }

      network.assertZeroNetworkCalls();
    });

    it("redacts echoed API keys or Bearer tokens from upstream custom-embedding error bodies", async () => {
      const ctx = await setupRouteContext();
      cleanup = ctx.cleanup;
      const secretKey = "sk-embed-secret-xyz";

      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
        new Response(`Invalid token: Bearer ${secretKey} rejected`, { status: 422 })
      );

      const res = await ctx.validateNode(
        jsonRequest("https://gateway.example.com/api/provider-nodes/validate", "POST", {
          baseUrl: "https://api.example.com/v1/",
          apiKey: secretKey,
          type: "custom-embedding",
          modelId: "text-embedding-3-small",
        })
      );

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.valid).toBe(false);
      expect(body.error).toContain("[REDACTED]");
      expect(body.error).not.toContain(secretKey);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    });

    it("rejects SSRF loopback/private targets from remote callers without outbound fetch", async () => {
      const ctx = await setupRouteContext();
      cleanup = ctx.cleanup;
      const network = spyOnOutboundNetwork();

      for (const internalUrl of [
        "http://127.0.0.1:8080/v1",
        "http://localhost:11434/v1",
        "http://169.254.169.254/latest/meta-data",
      ]) {
        const res = await ctx.validateNode(
          jsonRequest("https://gateway.example.com/api/provider-nodes/validate", "POST", {
            baseUrl: internalUrl,
            apiKey: "sk-local-test",
            type: "openai-compatible",
          })
        );
        expect(res.status).toBe(400);
        expect((await res.json()).error).toBe("URL not allowed");
      }

      network.assertZeroNetworkCalls();
    });
  });

  describe("API type preservation and compatibility detection", () => {
    it("preserves OpenAI chat and responses apiType through node creation, connection creation, and open-sse detection", async () => {
      const ctx = await setupRouteContext();
      cleanup = ctx.cleanup;
      const network = spyOnOutboundNetwork();

      const chatNodeRes = await ctx.createNode(
        jsonRequest("https://originrouter.local/api/provider-nodes", "POST", {
          name: "OpenAI Chat Node",
          prefix: "ochat",
          type: "openai-compatible",
          apiType: "chat",
          baseUrl: "https://chat.example.com/v1/",
        })
      );
      expect(chatNodeRes.status).toBe(201);
      const { node: chatNode } = await chatNodeRes.json();
      expect(chatNode.type).toBe("openai-compatible");
      expect(chatNode.apiType).toBe("chat");
      expect(chatNode.id.startsWith("openai-compatible-chat-")).toBe(true);
      expect(chatNode.baseUrl).toBe("https://chat.example.com/v1");

      const chatConnRes = await ctx.createConnection(
        jsonRequest("https://originrouter.local/api/providers", "POST", {
          provider: chatNode.id,
          apiKey: "sk-chat-key",
          name: "Chat Conn",
        })
      );
      expect(chatConnRes.status).toBe(201);
      const [storedChatConn] = await ctx.getProviderConnections({ provider: chatNode.id });
      expect(storedChatConn.providerSpecificData.apiType).toBe("chat");
      expect(resolveOpenAICompatibleApiType(chatNode.id, storedChatConn)).toBe("chat");
      expect(getTargetFormat(chatNode.id, storedChatConn)).toBe("openai");

      const respNodeRes = await ctx.createNode(
        jsonRequest("https://originrouter.local/api/provider-nodes", "POST", {
          name: "OpenAI Responses Node",
          prefix: "oresp",
          type: "openai-compatible",
          apiType: "responses",
          baseUrl: "https://responses.example.com/v1///",
        })
      );
      expect(respNodeRes.status).toBe(201);
      const { node: respNode } = await respNodeRes.json();
      expect(respNode.type).toBe("openai-compatible");
      expect(respNode.apiType).toBe("responses");
      expect(respNode.id.startsWith("openai-compatible-responses-")).toBe(true);
      expect(respNode.baseUrl).toBe("https://responses.example.com/v1");

      const respConnRes = await ctx.createConnection(
        jsonRequest("https://originrouter.local/api/providers", "POST", {
          provider: respNode.id,
          apiKey: "sk-resp-key",
          name: "Responses Conn",
        })
      );
      expect(respConnRes.status).toBe(201);
      const [storedRespConn] = await ctx.getProviderConnections({ provider: respNode.id });
      expect(storedRespConn.providerSpecificData.apiType).toBe("responses");
      expect(resolveOpenAICompatibleApiType(respNode.id, storedRespConn)).toBe("responses");
      expect(getTargetFormat(respNode.id, storedRespConn)).toBe("openai-responses");

      // Updating chat -> responses preserves the updated apiType on both node and connection
      const updateRes = await ctx.updateNode(
        jsonRequest(`https://originrouter.local/api/provider-nodes/${chatNode.id}`, "PUT", {
          name: "OpenAI Upgraded Responses",
          prefix: "ochat",
          apiType: "responses",
          baseUrl: "https://chat.example.com/v2//",
        }),
        { params: Promise.resolve({ id: chatNode.id }) }
      );
      expect(updateRes.status).toBe(200);
      const { node: updatedChatNode } = await updateRes.json();
      expect(updatedChatNode.apiType).toBe("responses");
      expect(updatedChatNode.baseUrl).toBe("https://chat.example.com/v2");

      const [updatedChatConn] = await ctx.getProviderConnections({ provider: chatNode.id });
      expect(updatedChatConn.providerSpecificData.apiType).toBe("responses");
      expect(resolveOpenAICompatibleApiType(chatNode.id, updatedChatConn)).toBe("responses");
      expect(getTargetFormat(chatNode.id, updatedChatConn)).toBe("openai-responses");

      network.assertZeroNetworkCalls();
    });

    it("preserves Anthropic-compatible nodes and resolves claude target format", async () => {
      const ctx = await setupRouteContext();
      cleanup = ctx.cleanup;
      const network = spyOnOutboundNetwork();

      const defaultApiRes = await ctx.createNode(
        jsonRequest("https://originrouter.local/api/provider-nodes", "POST", {
          name: "Anthropic Proxy",
          prefix: "apx",
          type: "anthropic-compatible",
          baseUrl: "https://claude-proxy.example.com/v1/messages/",
        })
      );
      expect(defaultApiRes.status).toBe(201);
      const { node: anthNode } = await defaultApiRes.json();
      expect(anthNode.type).toBe("anthropic-compatible");
      expect(anthNode.id.startsWith("anthropic-compatible-")).toBe(true);
      expect(anthNode.baseUrl).toBe("https://claude-proxy.example.com/v1");

      const explicitMsgRes = await ctx.createNode(
        jsonRequest("https://originrouter.local/api/provider-nodes", "POST", {
          name: "Anthropic Explicit Messages",
          prefix: "aem",
          type: "anthropic-compatible",
          apiType: "messages",
          baseUrl: "https://claude-explicit.example.com/v1///",
        })
      );
      expect(explicitMsgRes.status).toBe(201);
      const { node: explicitNode } = await explicitMsgRes.json();
      expect(explicitNode.type).toBe("anthropic-compatible");
      expect(explicitNode.apiType).toBe("messages");
      expect(explicitNode.baseUrl).toBe("https://claude-explicit.example.com/v1");

      await ctx.createConnection(
        jsonRequest("https://originrouter.local/api/providers", "POST", {
          provider: anthNode.id,
          apiKey: "sk-ant-key",
          name: "Ant Conn",
        })
      );
      const [storedAnthConn] = await ctx.getProviderConnections({ provider: anthNode.id });
      expect(getTargetFormat(anthNode.id, storedAnthConn)).toBe("claude");
      expect(getTargetFormat(explicitNode.id, null)).toBe("claude");

      network.assertZeroNetworkCalls();
    });
  });

  describe("URL normalization and host integrity", () => {
    it("normalizes trailing slashes safely and consistently across create, update, and validate", async () => {
      const cases = [
        {
          input: "https://api.openai.com/v1",
          nodeType: "openai-compatible",
          expected: "https://api.openai.com/v1",
        },
        {
          input: "https://api.openai.com/v1/",
          nodeType: "openai-compatible",
          expected: "https://api.openai.com/v1",
        },
        {
          input: "  https://api.openai.com/v1///  ",
          nodeType: "openai-compatible",
          expected: "https://api.openai.com/v1",
        },
        {
          input: "https://api.openai.com/",
          nodeType: "openai-compatible",
          expected: "https://api.openai.com",
        },
        {
          input: "https://api.openai.com///",
          nodeType: "openai-compatible",
          expected: "https://api.openai.com",
        },
        {
          input: "http://localhost:8080/v1///",
          nodeType: "openai-compatible",
          expected: "http://localhost:8080/v1",
        },
        {
          input: "http://[::1]:8080/v1/",
          nodeType: "openai-compatible",
          expected: "http://[::1]:8080/v1",
        },
        {
          input: "https://api.example.com:8443/TenantA/v1/",
          nodeType: "openai-compatible",
          expected: "https://api.example.com:8443/TenantA/v1",
        },
        {
          input: "https://api.anthropic.com/v1/messages///",
          nodeType: "anthropic-compatible",
          expected: "https://api.anthropic.com/v1",
        },
      ];

      for (const testCase of cases) {
        expect(validateAndNormalizeBaseUrl(testCase.input, { nodeType: testCase.nodeType })).toEqual({
          valid: true,
          baseUrl: testCase.expected,
        });
      }

      // Verify /validate calls fetch with the exact normalized URL (no double slashes)
      const ctx = await setupRouteContext();
      cleanup = ctx.cleanup;

      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true });
      const res = await ctx.validateNode(
        jsonRequest("https://gateway.example.com/api/provider-nodes/validate", "POST", {
          baseUrl: "  https://api.openai.com/v1///  ",
          apiKey: "sk-valid-key",
          type: "openai-compatible",
          apiType: "responses",
        })
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ valid: true });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledWith(
        "https://api.openai.com/v1/models",
        expect.objectContaining({
          headers: { Authorization: "Bearer sk-valid-key" },
        })
      );
    });

    it("rejects host-altering inputs rather than silently rewriting the host", async () => {
      const ctx = await setupRouteContext();
      cleanup = ctx.cleanup;
      const network = spyOnOutboundNetwork();

      const hostAlteringInputs = [
        "https://2130706433/v1", // decimal integer IP -> 127.0.0.1
        "https://127.1/v1", // shorthand IPv4 -> 127.0.0.1
        "https://0x7f000001/v1", // hex IPv4 -> 127.0.0.1
        "https://0177.0.0.1/v1", // octal IPv4 -> 127.0.0.1
        "https://api%2eopenai.com/v1", // percent-encoded dot in host
        "https://api.openai.com\\@evil.com/v1", // backslash authority confusion
        "https://api.\nopenai.com/v1", // newline stripped by WHATWG URL
        "https://api.\topenai.com/v1", // tab stripped by WHATWG URL
        "https://[::ffff:127.0.0.1]/v1", // IPv4-mapped IPv6 rewritten to hex
        "https://аpi.openai.com/v1", // non-ASCII Cyrillic homograph rewritten to punycode
      ];

      for (const badHostUrl of hostAlteringInputs) {
        const direct = validateAndNormalizeBaseUrl(badHostUrl, { nodeType: "openai-compatible" });
        expect(direct.valid, `helper should reject ${badHostUrl}`).toBe(false);

        const createRes = await ctx.createNode(
          jsonRequest("https://originrouter.local/api/provider-nodes", "POST", {
            name: "Host Alter Node",
            prefix: "hal",
            type: "openai-compatible",
            apiType: "chat",
            baseUrl: badHostUrl,
          })
        );
        expect(createRes.status, `POST should reject ${badHostUrl}`).toBe(400);

        const validateRes = await ctx.validateNode(
          jsonRequest("https://gateway.example.com/api/provider-nodes/validate", "POST", {
            baseUrl: badHostUrl,
            apiKey: "sk-host-alter-key",
            type: "openai-compatible",
          })
        );
        expect(validateRes.status, `validate should reject ${badHostUrl}`).toBe(400);
        expect(JSON.stringify(await validateRes.json())).not.toContain("sk-host-alter-key");
      }

      network.assertZeroNetworkCalls();
    });
  });
});
