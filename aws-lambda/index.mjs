import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, PutCommand, ScanCommand } from "@aws-sdk/lib-dynamodb";

const TABLE_NAME = "DisasterMeshIncidents";

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

function json(statusCode, body) {
  // CORS headers are added by the Lambda Function URL CORS config.
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  };
}

function parseRoute(event) {
  const method = String(
    event?.requestContext?.http?.method ||
      event?.httpMethod ||
      event?.requestContext?.httpMethod ||
      "GET",
  ).toUpperCase();

  const raw =
    event?.rawPath ||
    event?.path ||
    event?.requestContext?.http?.path ||
    "/";
  const path = String(raw).split("?")[0].replace(/\/+$/, "") || "/";
  return { method, path };
}

function parseBody(event) {
  if (event?.body == null || event.body === "") return [];
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body, "base64").toString("utf8")
    : event.body;
  const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (Array.isArray(parsed)) return parsed;
  if (Array.isArray(parsed?.items)) return parsed.items;
  if (Array.isArray(parsed?.events)) return parsed.events;
  if (parsed && typeof parsed === "object") return [parsed];
  return [];
}

function itemId(record) {
  const id = record?.id ?? record?.eventId ?? record?.incidentId;
  return id == null ? "" : String(id);
}

export async function handler(event) {
  const { method, path } = parseRoute(event ?? {});

  if (method === "OPTIONS") {
    return { statusCode: 204, headers: CORS_HEADERS, body: "" };
  }

  try {
    if (method === "GET" && path.endsWith("/incidents")) {
      const result = await ddb.send(new ScanCommand({ TableName: TABLE_NAME }));
      return json(200, result.Items ?? []);
    }

    if (method === "POST" && path.endsWith("/sync")) {
      const records = parseBody(event);
      const syncedIds = [];

      for (const record of records) {
        const id = itemId(record);
        if (!id) continue;
        await ddb.send(
          new PutCommand({
            TableName: TABLE_NAME,
            Item: { ...record, id },
          }),
        );
        syncedIds.push(id);
      }

      return json(200, { syncedIds });
    }

    return json(404, { error: "Not found. Use GET /incidents or POST /sync." });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Internal error";
    return json(500, { error: message });
  }
}
