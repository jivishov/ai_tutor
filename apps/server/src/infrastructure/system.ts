import { randomUUID } from "node:crypto";
import type { Clock, IdGenerator } from "./ports.js";

export class SystemClock implements Clock {
  now(): Date { return new Date(); }
}

export class SystemIdGenerator implements IdGenerator {
  next(): string { return randomUUID(); }
}
