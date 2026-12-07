// @celsian/adapter-lambda -- one request through each event source AWS sends
//
// The events below follow the samples in the AWS docs (API Gateway REST API
// "proxy integration input", HTTP API payload format 2.0, and the ALB
// "Lambda functions as targets" request event), trimmed to the fields the
// adapter reads. Each describes the same request:
//
//   GET /search?q=a%20b%26c&tag=x&tag=y
//
// API Gateway decodes query values before handing them over; an ALB does not.
// The app must see the same `req.query` from all three.

import { createApp } from "@celsian/core";
import { describe, expect, it } from "vitest";
import { createLambdaHandler, type LambdaEvent } from "../src/index.js";

const apiGatewayV1: LambdaEvent = {
  resource: "/{proxy+}",
  path: "/search",
  httpMethod: "GET",
  headers: { Host: "abc123.execute-api.us-east-1.amazonaws.com", "X-Forwarded-Proto": "https" },
  multiValueHeaders: {
    Host: ["abc123.execute-api.us-east-1.amazonaws.com"],
    "X-Forwarded-Proto": ["https"],
  },
  queryStringParameters: { q: "a b&c", tag: "y" },
  multiValueQueryStringParameters: { q: ["a b&c"], tag: ["x", "y"] },
  pathParameters: { proxy: "search" },
  stageVariables: null,
  requestContext: {
    resourcePath: "/{proxy+}",
    httpMethod: "GET",
    path: "/prod/search",
    stage: "prod",
    identity: { sourceIp: "203.0.113.7" },
  },
  body: null,
  isBase64Encoded: false,
} as unknown as LambdaEvent;

const apiGatewayV2: LambdaEvent = {
  version: "2.0",
  routeKey: "$default",
  rawPath: "/search",
  rawQueryString: "q=a%20b%26c&tag=x&tag=y",
  headers: { host: "abc123.execute-api.us-east-1.amazonaws.com", "x-forwarded-proto": "https" },
  queryStringParameters: { q: "a b&c", tag: "x,y" },
  requestContext: {
    http: { method: "GET", path: "/search", protocol: "HTTP/1.1", sourceIp: "203.0.113.7", userAgent: "agent" },
    routeKey: "$default",
    stage: "$default",
  },
  isBase64Encoded: false,
} as unknown as LambdaEvent;

const albMultiValue: LambdaEvent = {
  requestContext: {
    elb: { targetGroupArn: "arn:aws:elasticloadbalancing:us-east-1:123456789012:targetgroup/lambda/49e9d65c45c6791a" },
  },
  httpMethod: "GET",
  path: "/search",
  multiValueQueryStringParameters: { q: ["a%20b%26c"], tag: ["x", "y"] },
  multiValueHeaders: {
    host: ["lambda-alb-123578498.us-east-1.elb.amazonaws.com"],
    "x-forwarded-for": ["203.0.113.7"],
    "x-forwarded-proto": ["http"],
  },
  body: "",
  isBase64Encoded: false,
} as unknown as LambdaEvent;

const albSingleValue: LambdaEvent = {
  requestContext: {
    elb: { targetGroupArn: "arn:aws:elasticloadbalancing:us-east-1:123456789012:targetgroup/lambda/49e9d65c45c6791a" },
  },
  httpMethod: "GET",
  path: "/search",
  queryStringParameters: { q: "a%20b%26c", tag: "y" },
  headers: { host: "lambda-alb-123578498.us-east-1.elb.amazonaws.com", "x-forwarded-proto": "http" },
  body: "",
  isBase64Encoded: false,
} as unknown as LambdaEvent;

function handler() {
  const app = createApp();
  app.get("/search", (req) => ({ q: req.query.q, tags: new URL(req.url).searchParams.getAll("tag") }));
  return createLambdaHandler(app);
}

async function bodyOf(event: LambdaEvent): Promise<unknown> {
  const result = await handler()(event);
  expect(result.statusCode).toBe(200);
  return JSON.parse(result.body ?? "");
}

describe("the same request from each event source", () => {
  it.each([
    ["API Gateway v1", apiGatewayV1],
    ["API Gateway v2", apiGatewayV2],
    ["ALB with multi-value parameters", albMultiValue],
  ])("%s gives the decoded query", async (_source, event) => {
    expect(await bodyOf(event)).toEqual({ q: "a b&c", tags: ["x", "y"] });
  });

  it("ALB with single-value parameters decodes the value once", async () => {
    expect(await bodyOf(albSingleValue)).toEqual({ q: "a b&c", tags: ["y"] });
  });

  it("an ALB value that is already plain stays as it is", async () => {
    const event = { ...albSingleValue, queryStringParameters: { q: "plain" } } as unknown as LambdaEvent;
    expect(await bodyOf(event)).toEqual({ q: "plain", tags: [] });
  });
});
