export interface Notice {
  level: "warning" | "info";
  message: string;
  path?: string;
  line?: number;
}
