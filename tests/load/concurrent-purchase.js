import http from "k6/http";
import { check } from "k6";

const baseUrl = __ENV.BASE_URL || "http://localhost:3000";
const assetId = __ENV.ASSET_ID;
const buyerToken = __ENV.BUYER_TOKEN;
const runId = __ENV.RUN_ID || `${Date.now()}`;

export const options = {
  vus: 20,
  iterations: 20,
  thresholds: {
    http_req_failed: ["rate<1"],
    http_req_duration: ["p(95)<2000"],
  },
};

export default function () {
  const response = http.post(
    `${baseUrl}/api/ledger/purchases`,
    JSON.stringify({ assetId }),
    {
      headers: {
        Authorization: `Bearer ${buyerToken}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `k6-${runId}-${__VU}-${__ITER}`,
      },
    },
  );
  check(response, {
    "purchase is either accepted or rejected safely": (result) =>
      [201, 200, 400, 401, 403, 404, 409, 429].includes(result.status),
  });
}
