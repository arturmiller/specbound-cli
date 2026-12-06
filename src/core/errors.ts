export class SpecboundError extends Error {
  readonly kind: "usage" | "config";
  readonly hint: string | undefined;

  constructor(kind: "usage" | "config", message: string, hint?: string) {
    super(message);
    this.name = "SpecboundError";
    this.kind = kind;
    this.hint = hint;
  }
}
