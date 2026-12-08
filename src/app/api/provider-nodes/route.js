import { NextResponse } from "next/server";
import { createProviderNode, getProviderNodes } from "@/models";
import { OPENAI_COMPATIBLE_PREFIX, ANTHROPIC_COMPATIBLE_PREFIX, CUSTOM_EMBEDDING_PREFIX } from "@/shared/constants/providers";
import { generateId } from "@/shared/utils";
import {
  validateAndNormalizeBaseUrl,
  validateProviderNodeApiType,
  validateProviderNodeType,
} from "@/lib/providerNodeValidation";

export const dynamic = "force-dynamic";

const DEFAULT_BASE_URLS = {
  "openai-compatible": "https://api.openai.com/v1",
  "anthropic-compatible": "https://api.anthropic.com/v1",
  "custom-embedding": "https://api.openai.com/v1",
};

// GET /api/provider-nodes - List all provider nodes
export async function GET() {
  try {
    const nodes = await getProviderNodes();
    return NextResponse.json({ nodes });
  } catch (error) {
    console.log("Error fetching provider nodes:", error);
    return NextResponse.json({ error: "Failed to fetch provider nodes" }, { status: 500 });
  }
}

// POST /api/provider-nodes - Create provider node
export async function POST(request) {
  try {
    let body;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
    }

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
    }

    const { name, prefix, apiType, baseUrl, type } = body;

    if (typeof name !== "string" || !name.trim()) {
      return NextResponse.json({ error: "Name is required" }, { status: 400 });
    }

    if (typeof prefix !== "string" || !prefix.trim()) {
      return NextResponse.json({ error: "Prefix is required" }, { status: 400 });
    }

    const typeResult = validateProviderNodeType(type);
    if (!typeResult.valid) {
      return NextResponse.json({ error: typeResult.error }, { status: 400 });
    }
    const nodeType = typeResult.type;

    const apiTypeResult = validateProviderNodeApiType(nodeType, apiType, { requiredForOpenAI: true });
    if (!apiTypeResult.valid) {
      return NextResponse.json({ error: apiTypeResult.error }, { status: 400 });
    }

    let resolvedBaseUrl = DEFAULT_BASE_URLS[nodeType];
    if (baseUrl !== undefined && baseUrl !== null) {
      const urlResult = validateAndNormalizeBaseUrl(baseUrl, { nodeType });
      if (!urlResult.valid) {
        return NextResponse.json({ error: urlResult.error }, { status: 400 });
      }
      resolvedBaseUrl = urlResult.baseUrl;
    }

    const idPrefix =
      nodeType === "openai-compatible"
        ? `${OPENAI_COMPATIBLE_PREFIX}${apiTypeResult.apiType}-`
        : nodeType === "custom-embedding"
          ? CUSTOM_EMBEDDING_PREFIX
          : ANTHROPIC_COMPATIBLE_PREFIX;

    const nodePayload = {
      id: `${idPrefix}${generateId()}`,
      type: nodeType,
      prefix: prefix.trim(),
      baseUrl: resolvedBaseUrl,
      name: name.trim(),
    };

    if (apiTypeResult.apiType !== undefined) {
      nodePayload.apiType = apiTypeResult.apiType;
    }

    const node = await createProviderNode(nodePayload);
    return NextResponse.json({ node }, { status: 201 });
  } catch (error) {
    console.log("Error creating provider node:", error);
    return NextResponse.json({ error: "Failed to create provider node" }, { status: 500 });
  }
}
