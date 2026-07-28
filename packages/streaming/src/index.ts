export type StreamEventName =
  | "retrieval.completed"
  | "context.completed"
  | "prompt.completed"
  | "answer.completed"
  | "error";

export type StreamEvent = {
  event: StreamEventName;
  data: unknown;
};

function assertEventName(event: string): void {
  if (event.includes("\n") || event.includes("\r")) {
    throw new Error("SSE event names must not contain newlines");
  }
}

export function encodeSseEvent(input: StreamEvent): string {
  assertEventName(input.event);

  return [
    `event: ${input.event}`,
    `data: ${JSON.stringify(input.data)}`,
    "",
    "",
  ].join("\n");
}
