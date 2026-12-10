/**
 * HydraFusion session pool + judge session tool.
 *
 * One process-wide pool bounds how many HydraFusion sub-sessions (panel
 * seats, auditors, cascade stages, judge tool spawns) run at once across
 * every concurrent client request. When the pool is full, work queues
 * FIFO and keeps its full timeout budget once admitted — it is never
 * rejected for capacity, so simultaneous requests keep progressing
 * instead of timing each other out.
 */
import {
  HYDRAFUSION_SESSION_CONCURRENCY_DEFAULT,
  HYDRAFUSION_TOOL_NAME,
} from "../config/hydrafusion.js";

export function createHydraSessionPool({ maxConcurrent } = {}) {
  const limit = Math.max(
    1,
    Math.floor(Number(maxConcurrent)) || HYDRAFUSION_SESSION_CONCURRENCY_DEFAULT,
  );
  let active = 0;
  const waiters = [];

  const pump = () => {
    while (active < limit && waiters.length > 0) {
      active += 1;
      waiters.shift()();
    }
  };

  return {
    limit,
    snapshot: () => ({ limit, active, queued: waiters.length }),
    async run(task) {
      if (active >= limit) {
        await new Promise((resolve) => waiters.push(resolve));
      } else {
        active += 1;
      }
      try {
        return await task();
      } finally {
        active = Math.max(0, active - 1);
        pump();
      }
    },
  };
}

let sharedPool = null;

/** Process-wide pool. `OR_HYDRA_SESSION_CONCURRENCY` overrides the default (1..64). */
export function getHydraSessionPool() {
  if (!sharedPool) {
    const raw = parseInt(process.env.OR_HYDRA_SESSION_CONCURRENCY || "", 10);
    const maxConcurrent =
      Number.isFinite(raw) && raw >= 1 && raw <= 64
        ? raw
        : HYDRAFUSION_SESSION_CONCURRENCY_DEFAULT;
    sharedPool = createHydraSessionPool({ maxConcurrent });
  }
  return sharedPool;
}

export function resetHydraSessionPool() {
  sharedPool = null;
}

/** Run every item through the pool; results stay in input order, failures stay per-item. */
export async function runHydraSessions(items, taskFn, { pool = getHydraSessionPool() } = {}) {
  const list = Array.isArray(items) ? items : [];
  return Promise.all(
    list.map((item, index) =>
      pool.run(() => taskFn(item, index)).then(
        (value) => ({ index, status: "fulfilled", value }),
        (reason) => ({ index, status: "rejected", reason }),
      ),
    ),
  );
}

const TOOL_PARAMETERS = Object.freeze({
  type: "object",
  properties: {
    action: {
      type: "string",
      enum: ["spawn"],
      description: "Spawn the listed sessions in parallel and return their results.",
    },
    sessions: {
      type: "array",
      description: "Independent model sessions to run in parallel right now.",
      items: {
        type: "object",
        properties: {
          model: {
            type: "string",
            description: "Optional pool seat (provider/model) for this session.",
          },
          prompt: { type: "string", description: "Task for that session model." },
        },
        required: ["prompt"],
      },
    },
  },
  required: ["sessions"],
});

const TOOL_DESCRIPTION =
  "Manage parallel model sessions inside this HydraFusion run. Spawn up to 16 independent sessions on pool seats; they run concurrently and every result is returned to you in one tool result. Use this to gather more evidence, draft alternative approaches, or verify parts of the answer in parallel before writing the final answer.";

/** Tool definition in the client's wire shape: "openai" | "responses" | "claude". */
export function hydraSessionsToolDefinition(kind) {
  if (kind === "claude") {
    return { name: HYDRAFUSION_TOOL_NAME, description: TOOL_DESCRIPTION, input_schema: TOOL_PARAMETERS };
  }
  if (kind === "responses") {
    return { type: "function", name: HYDRAFUSION_TOOL_NAME, description: TOOL_DESCRIPTION, parameters: TOOL_PARAMETERS };
  }
  return {
    type: "function",
    function: { name: HYDRAFUSION_TOOL_NAME, description: TOOL_DESCRIPTION, parameters: TOOL_PARAMETERS },
  };
}

/**
 * Extract hydra tool calls from a judge response JSON, in any wire shape.
 * Returns { calls: [{id, name, args}], assistantMessage } where
 * assistantMessage is the exact turn to append back before tool results.
 */
export function parseHydraToolCalls(json, kind) {
  if (!json || typeof json !== "object") return { calls: [], assistantMessage: null };

  if (kind === "responses") {
    const items = Array.isArray(json.output) ? json.output.filter((item) => item?.type === "function_call") : [];
    return {
      calls: items.map((item) => ({ id: item.call_id || item.id || "", name: item.name || "", args: item.arguments })),
      assistantMessage: items,
    };
  }

  if (kind === "claude") {
    const blocks = Array.isArray(json.content) ? json.content : [];
    const uses = blocks.filter((block) => block?.type === "tool_use");
    return {
      calls: uses.map((block) => ({ id: block.id || "", name: block.name || "", args: block.input })),
      assistantMessage: { role: "assistant", content: json.content },
    };
  }

  const message = json?.choices?.[0]?.message || null;
  const toolCalls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
  return {
    calls: toolCalls.map((call) => ({
      id: call?.id || "",
      name: call?.function?.name || call?.name || "",
      args: call?.function?.arguments ?? call?.arguments,
    })),
    assistantMessage: message,
  };
}

/** Tool arguments arrive as a JSON string (openai/responses) or an object (claude). */
export function parseHydraToolArgs(raw) {
  if (!raw) return null;
  if (typeof raw === "object") return raw;
  try {
    const parsed = JSON.parse(String(raw));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/** Append the judge's tool-call turn plus one result entry per call, in client wire shape. */
export function appendHydraToolTurns(body, kind, assistantMessage, entries) {
  const next = { ...body };

  if (kind === "responses") {
    next.input = [
      ...(Array.isArray(body.input) ? body.input : []),
      ...(Array.isArray(assistantMessage) ? assistantMessage : []),
      ...entries.map((entry) => ({
        type: "function_call_output",
        call_id: entry.id,
        output: JSON.stringify(entry.result),
      })),
    ];
    return next;
  }

  if (kind === "claude") {
    next.messages = [
      ...(Array.isArray(body.messages) ? body.messages : []),
      assistantMessage,
      {
        role: "user",
        content: entries.map((entry) => ({
          type: "tool_result",
          tool_use_id: entry.id,
          content: JSON.stringify(entry.result),
        })),
      },
    ];
    return next;
  }

  next.messages = [
    ...(Array.isArray(body.messages) ? body.messages : []),
    assistantMessage,
    ...entries.map((entry) => ({
      role: "tool",
      tool_call_id: entry.id,
      content: JSON.stringify(entry.result),
    })),
  ];
  return next;
}

export function clipHydraText(text, max) {
  const value = typeof text === "string" ? text : String(text ?? "");
  if (!max || value.length <= max) return value;
  return `${value.slice(0, max)}…[truncated ${value.length - max} chars]`;
}
