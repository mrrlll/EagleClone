import {
  invoke as nativeInvoke,
  type InvokeArgs,
  type InvokeOptions,
} from "@tauri-apps/api/core";
import type { AppError } from "./generated/AppError";
import type { ErrorCode } from "./generated/ErrorCode";
import type { Commands, CommandName } from "./generated/Commands";

const codes = new Set<ErrorCode>([
  "not_found",
  "permission_denied",
  "already_exists",
  "busy",
  "invalid_input",
  "unsupported",
  "resource_limit",
  "corrupt_data",
  "cancelled",
  "conflict",
  "source_replaced",
  "operation_failed",
]);

export class NativeError extends Error implements AppError {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  constructor(error: unknown) {
    const data =
      error && typeof error === "object" ? (error as Partial<AppError>) : null;
    const message =
      typeof data?.message === "string"
        ? data.message
        : typeof error === "string"
          ? error
          : "操作を完了できませんでした。";
    super(message);
    this.name = "NativeError";
    this.code =
      data?.code && codes.has(data.code) ? data.code : "operation_failed";
    this.retryable = data?.retryable === true;
  }
  override toString() {
    return this.message;
  }
}

/** Preserve Japanese messages for all existing alerts while retaining typed codes. */
type Arguments<C extends CommandName> = {} extends Commands[C]["args"]
  ? [args?: Commands[C]["args"], options?: InvokeOptions]
  : [args: Commands[C]["args"], options?: InvokeOptions];

export async function invoke<C extends CommandName>(
  command: C,
  ...[args, options]: Arguments<C>
): Promise<Commands[C]["result"]> {
  try {
    return await nativeInvoke<Commands[C]["result"]>(
      command,
      args as InvokeArgs | undefined,
      options,
    );
  } catch (error) {
    throw error instanceof NativeError ? error : new NativeError(error);
  }
}
