// @celsian/mcp -- validate_request's body reaches `celsian validate` as the client meant it

import { describe, expect, it } from "vitest";
import { bodyArgument } from "../src/server.js";

describe("bodyArgument", () => {
  it("passes a JSON document sent as a string through unchanged", () => {
    expect(bodyArgument('{"name":"Ada"}')).toBe('{"name":"Ada"}');
    expect(bodyArgument("[1,2]")).toBe("[1,2]");
  });

  it("encodes a value", () => {
    expect(bodyArgument({ name: "Ada" })).toBe('{"name":"Ada"}');
    expect(bodyArgument(42)).toBe("42");
  });

  it("encodes a string that is not JSON as a string value", () => {
    expect(bodyArgument("hello")).toBe('"hello"');
  });
});
