export default {
  id: "martllm",
  alias: "martllm",
  priority: 120,
  display: {
    name: "MartLLM",
    icon: "storefront",
    color: "#0F766E",
    textIcon: "ML",
    website: "https://martllm.com/?ref=agent:origin-router",
    notice: { apiKeyUrl: "https://martllm.com/signup?ref=agent:origin-router&next=/dashboard/keys" },
  },
  category: "apikey",
  authType: "apikey",
  transport: {
    baseUrl: "https://api.martllm.com/v1/chat/completions",
    validateUrl: "https://api.martllm.com/v1/models",
    auth: { combined: true, header: "Authorization", scheme: "bearer" },
  },
  // GET /v1/models also lists image, video, music and speech models; only a chat model is seeded here.
  models: [{ id: "deepseek/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash" }],
  serviceKinds: ["llm"],
};
