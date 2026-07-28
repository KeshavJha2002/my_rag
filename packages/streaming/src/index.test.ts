import { describe, expect, test } from "vitest";
import { encodeSseEvent } from "./index.js";

describe("encodeSseEvent", () => {
  test("encodes one JSON server-sent event", () => {
    expect(
      encodeSseEvent({
        event: "answer.completed",
        data: {
          answer: "hello",
        },
      })
    ).toBe('event: answer.completed\ndata: {"answer":"hello"}\n\n');
  });

  test("rejects event names with newlines", () => {
    expect(() =>
      encodeSseEvent({
        event: "error\nbad" as "error",
        data: {},
      })
    ).toThrow("newlines");
  });
});
