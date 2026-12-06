// OSRS Suggestify API — AWS Lambda handler.
// Deploy behind a Lambda Function URL (or API Gateway HTTP API). Reuses the
// exact same route table as the local node:http server via dispatchRequest.
//
// Required environment variables (set in Lambda config, never in code):
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
// Optional:
//   CORS_ORIGIN  — e.g. https://main.abc123.amplifyapp.com (default '*')

import { dispatchRequest } from './server.js';

// req objects must be async-iterable of body chunks (readBody() iterates them).
function requestShim(method, url, body, headers = {}, ip) {
  const chunks = body ? [Buffer.isBuffer(body) ? body : Buffer.from(String(body))] : [];
  return {
    method,
    url,
    headers,
    ip, // Function URL sourceIp — used by the per-IP rate limiter
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk;
    },
  };
}

// Supports both payload formats:
//  - Function URL / API Gateway HTTP API (payload format 2.0): event.requestContext.http
//  - REST API / older proxy events (payload format 1.0): event.httpMethod + event.path
export const handler = async (event) => {
  const method = event.requestContext?.http?.method ?? event.httpMethod ?? 'GET';

  let rawUrl;
  if (event.requestContext?.http) {
    // v2.0: rawPath + rawQueryString
    rawUrl = event.rawPath ?? '/';
    if (event.rawQueryString) rawUrl += `?${event.rawQueryString}`;
  } else {
    // v1.0: path + queryStringParameters
    rawUrl = event.path ?? '/';
    if (event.multiValueQueryStringParameters) {
      const qs = new URLSearchParams();
      for (const [k, vals] of Object.entries(event.multiValueQueryStringParameters)) {
        for (const v of vals ?? []) qs.append(k, v);
      }
      const s = qs.toString();
      if (s) rawUrl += `?${s}`;
    }
  }

  const rawBody = event.isBase64Encoded && event.body
    ? Buffer.from(event.body, 'base64')
    : event.body;

  const req = requestShim(
    method,
    rawUrl,
    rawBody,
    event.headers ?? {},
    event.requestContext?.http?.sourceIp ?? event.requestContext?.identity?.sourceIp,
  );
  const res = await dispatchRequest(req);

  return {
    statusCode: res.statusCode,
    headers: res.headers,
    body: typeof res.body === 'string' ? res.body : JSON.stringify(res.body ?? ''),
    isBase64Encoded: false,
  };
};
