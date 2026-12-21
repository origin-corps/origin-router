import { NextResponse } from "next/server";
import { getProviderConnectionById } from "@/models";
import { redactProviderConnectionValue } from "@/lib/providerConnectionResponse";
import { toSafeProviderErrorDetails } from "@/lib/providerError";
import { testSingleConnection } from "./testUtils.js";

export async function POST(request, { params }) {
  try {
    const { id } = await params;
    const result = await testSingleConnection(id);
    if (result.error === "Connection not found") {
      return NextResponse.json({ error: "Connection not found" }, { status: 404 });
    }
    const connection = await getProviderConnectionById(id);
    return NextResponse.json({
      valid: result.valid,
      error: connection ? redactProviderConnectionValue(connection, result.error) : "Provider test failed",
      refreshed: result.refreshed || false,
    });
  } catch (error) {
    console.error("Error testing connection:", toSafeProviderErrorDetails(error));
    return NextResponse.json({ error: "Test failed" }, { status: 500 });
  }
}
