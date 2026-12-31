import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import REGISTRY from "open-sse/providers/registry/index.js";
import { APIKEY_PROVIDERS } from "@/shared/constants/providers.js";
import { getDefaultModel } from "open-sse/config/providerModels.js";
import { PROVIDERS } from "open-sse/config/providers.js";
import { DefaultExecutor } from "open-sse/executors/default.js";
import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";

vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));

const mocks = vi.hoisted(() => ({
  getProviderConnectionById: vi.fn(),
  updateProviderConnection: vi.fn(),
  resolveConnectionProxyConfig: vi.fn(),
  testProxyUrl: vi.fn(),
}));

vi.mock("@/lib/localDb", () => ({
  getProviderConnectionById: mocks.getProviderConnectionById,
  updateProviderConnection: mocks.updateProviderConnection,
}));

vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: mocks.resolveConnectionProxyConfig,
}));

vi.mock("@/lib/network/proxyTest", () => ({
  testProxyUrl: mocks.testProxyUrl,
}));

const originalFetch = global.fetch;
const { testSingleConnection } = await import("../../src/app/api/providers/[id]/test/testUtils.js");

const provider = "martllm";
const model = "deepseek/deepseek-v4.1-flash";

describe("MartLLM chat", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
    mocks.resolveConnectionProxyConfig.mockResolvedValue({});
    mocks.testProxyUrl.mockResolvedValue({ ok: true });
    mocks.updateProviderConnection.mockResolvedValue(undefined);
    mocks.getProviderConnectionById.mockResolvedValue({
      id: "martllm-connection",
      provider,
      authType: "apikey",
      apiKey: "valid-key",
      providerSpecificData: {},
    });
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it("tests a saved connection against the registry models probe", async () => {
    global.fetch.mockResolvedValue(new Response(JSON.stringify({ data: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));

    const result = await testSingleConnection("martllm-connection");

    expect(result.valid).toBe(true);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    const [url, options] = global.fetch.mock.calls[0];
    expect(url).toBe("https://api.martllm.com/v1/models");
    expect(options.headers).toMatchObject({ Authorization: "Bearer valid-key" });
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith(
      "martllm-connection",
      expect.objectContaining({ testStatus: "active", lastError: null }),
    );
  });

  it("reports an invalid key from the saved-connection probe instead of unsupported", async () => {
    global.fetch.mockResolvedValue(new Response(null, { status: 401 }));

    const result = await testSingleConnection("martllm-connection");

    expect(result).toEqual(expect.objectContaining({ valid: false, error: "Invalid API key" }));
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith(
      "martllm-connection",
      expect.objectContaining({ testStatus: "error", lastError: "Invalid API key" }),
    );
  });

  it("offers one API key entry and validates with the model list", () => {
    expect(REGISTRY.flat().filter((entry) => entry.id === provider)).toHaveLength(1);
    expect(APIKEY_PROVIDERS[provider]).toMatchObject({ name: "MartLLM", alias: provider });
    expect(getDefaultModel(provider)).toBe(model);
    expect(PROVIDERS[provider].validateUrl).toBe("https://api.martllm.com/v1/models");
  });

  it("sends one bearer-authenticated request and passes through the chat response", async () => {
    const messages = [{ role: "user", content: "こんにちは 🌍" }];
    const reply = { choices: [{ message: { role: "assistant", content: "Hello!" } }] };
    proxyAwareFetch.mockResolvedValueOnce(Response.json(reply));

    const { response } = await new DefaultExecutor(provider).execute({
      model,
      body: { model, messages, stream: false },
      stream: false,
      credentials: { apiKey: "fixture" },
    });

    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    const [url, request] = proxyAwareFetch.mock.calls[0];
    expect(url).toBe("https://api.martllm.com/v1/chat/completions");
    expect(request.method).toBe("POST");
    expect(request.headers.Authorization).toBe("Bearer fixture");
    expect(JSON.parse(request.body)).toEqual({ model, messages, stream: false });
    expect(await response.json()).toEqual(reply);
  });

  it("passes an unauthorized response back without trying another endpoint", async () => {
    proxyAwareFetch.mockResolvedValueOnce(new Response(null, { status: 401 }));
    const { response } = await new DefaultExecutor(provider).execute({
      model,
      body: { model, messages: [{ role: "user", content: "test" }], stream: true },
      stream: true,
      credentials: { apiKey: "invalid" },
    });
    expect(response.status).toBe(401);
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(proxyAwareFetch.mock.calls[0][1].body).stream).toBe(true);
  });
});
